import { createHash } from "node:crypto";
import {
  incomeHistoryFloor,
  londonMidnight,
} from "../shared/gocardless-income-report";
import {
  buildPaidOutIncomeReport,
  type IncomeEvent,
  type IncomePayment,
} from "./gocardless-income-policy";

type Range = { from: Date; to: Date };
type Payment = {
  paymentId: string;
  /** Gross minor units, never a defaulted zero. */
  amount: number | null;
  currency: string | null;
  occurredAt: string;
};
type Result = {
  payments: Payment[];
  unavailableRanges: (Range & { reason: "history_unavailable" })[];
};
type Options = {
  guard: () => Promise<void>;
  now?: () => Date;
  /** Server-owned total budget; may reduce but never extend the 12s maximum. */
  budgetMs?: number;
  /** Server-owned offline fixture seam; never reads provider credentials. */
  get?: <T>(path: string) => Promise<T>;
};
const TOTAL_MS = 12_000;
const REQUEST_MS = 8_000;
const MAX_EVENTS = 20_000;
const CACHE_MS = 5 * 60_000;
const CACHE_ENTRIES = 24;
const bindingKeys = [
  "GOCARDLESS_ACCESS_TOKEN",
  "GOCARDLESS_ENVIRONMENT",
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "DB_HOST",
  "TEST_DATABASE_URL",
] as const;
// Only owned, sanitized monetary evidence survives a request. No identities,
// credentials, database URIs, raw responses, or in-flight promises are cached.
const cache = new Map<string, { expires: number; payments: Payment[] }>();
// Historical payout equality is needed across monthly reads. Retain only a
// fingerprint in private object-bound evidence, never a provider reference or
// an extra DTO field. Missing/conflicting policy evidence stays null.
const payoutFingerprints = new WeakMap<Payment, string | null>();
export const hqGoCardlessPayoutFingerprint = (payment: Payment) =>
  payoutFingerprints.get(payment) ?? null;
const clonePayments = (payments: Payment[]) =>
  payments.map(row => {
    const copy = { ...row };
    payoutFingerprints.set(copy, hqGoCardlessPayoutFingerprint(row));
    return copy;
  });
function fail(reason: string): never {
  throw new Error(reason);
}
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value);

function eventTime(value: unknown): number {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)
  )
    fail("invalid_payout_evidence");
  const time = Date.parse(value);
  const [seconds, fraction = ""] = value.slice(0, -1).split(".");
  if (
    !Number.isFinite(time) ||
    new Date(time).toISOString() !==
      `${seconds}.${fraction.padEnd(3, "0").slice(0, 3)}Z`
  )
    fail("invalid_payout_evidence");
  return time;
}

function validatePayment(value: unknown): asserts value is IncomePayment {
  if (!object(value) || !identifier(value.id)) fail("invalid_payout_evidence");
  if (value.links !== undefined && value.links !== null) {
    if (!object(value.links)) fail("invalid_payout_evidence");
    for (const key of ["payout", "mandate", "subscription"])
      if (
        value.links[key] != null &&
        (key === "payout"
          ? typeof value.links[key] !== "string"
          : !identifier(value.links[key]))
      )
        fail("invalid_payout_evidence");
  }
  if (value.description != null && typeof value.description !== "string")
    fail("invalid_payout_evidence");
  if (value.metadata != null && !object(value.metadata))
    fail("invalid_payout_evidence");
  // Bad/missing monetary fields are intentionally left to the policy, which
  // withholds them. Do not coerce strings/null into a monetary zero.
}

function mergeRanges(ranges: readonly Range[]): Range[] {
  const sorted = ranges
    .map(({ from, to }) => {
      if (
        !(from instanceof Date) ||
        !(to instanceof Date) ||
        !Number.isFinite(from.getTime()) ||
        !Number.isFinite(to.getTime()) ||
        from >= to
      )
        fail("invalid_payout_evidence");
      return { from: new Date(from), to: new Date(to) };
    })
    .sort((a, b) => a.from.getTime() - b.from.getTime());
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.from <= last.to) {
      if (range.to > last.to) last.to = range.to;
    } else merged.push(range);
  }
  return merged;
}

/** Read complete provider paid-out evidence only. No local gc_payment_events,
 * enrichment, reconciliation, writes, or retry paths are involved. */
export async function readHqGoCardlessPayments(
  ranges: readonly { from: Date; to: Date }[],
  options: Options
): Promise<Result> {
  const started = performance.now();
  const validBudget =
    options.budgetMs === undefined ||
    (typeof options.budgetMs === "number" &&
      Number.isFinite(options.budgetMs) &&
      options.budgetMs > 0);
  const deadline =
    started +
    (validBudget ? Math.min(TOTAL_MS, options.budgetMs ?? TOTAL_MS) : TOTAL_MS);
  const production = !options.get;
  const binding = production ? bindingKeys.map(key => process.env[key]) : [];
  const token = binding[0];
  const environment =
    (binding[1] ?? "live").toLowerCase() === "live" ? "live" : "sandbox";
  const base =
    environment === "live"
      ? "https://api.gocardless.com"
      : "https://api-sandbox.gocardless.com";
  let denial: { error: unknown } | undefined;
  let requestFailure: { error: unknown } | undefined;
  const assertNotDenied = () => {
    if (denial) throw denial.error;
  };
  const check = async () => {
    assertNotDenied();
    try {
      await bounded(
        () => options.guard(),
        Math.max(0, deadline - performance.now())
      );
      assertNotDenied();
      if (
        production &&
        (!token?.trim() ||
          bindingKeys.some((key, index) => process.env[key] !== binding[index]))
      )
        fail("provider_not_configured");
      timeLeft();
    } catch (error) {
      // A transient restoration must never resurrect already-denied work.
      denial ??= { error };
      throw denial.error;
    }
  };
  const timeLeft = () => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) fail("provider_timeout");
    return remaining;
  };
  const bounded = async <T>(
    run: () => Promise<T>,
    milliseconds: number
  ): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(run),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("provider_timeout")),
            milliseconds
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  let eventCount = 0;
  const paymentIds = new Set<string>();
  const get = async <T>(path: string): Promise<T> => {
    try {
      await check();
      if (requestFailure) throw requestFailure.error;
      const milliseconds = Math.floor(Math.min(REQUEST_MS, timeLeft()));
      // The adapter may only use these existing read endpoints. Redirects are
      // forbidden as well, so a bearer token cannot escape the fixed origin.
      const eventPath = path.startsWith("/events?");
      if (!eventPath && !/^\/payments\/[A-Za-z0-9_-]+$/.test(path))
        fail("invalid_payout_evidence");
      let from = 0,
        to = 0;
      if (eventPath) {
        const query = new URLSearchParams(path.slice("/events?".length));
        if (
          query.get("resource_type") !== "payments" ||
          query.get("action") !== "paid_out" ||
          query.get("include") !== "payment" ||
          query.get("limit") !== "500" ||
          Array.from(query.keys()).some(
            key =>
              ![
                "resource_type",
                "action",
                "include",
                "limit",
                "created_at[gte]",
                "created_at[lt]",
                "after",
              ].includes(key)
          )
        )
          fail("invalid_payout_evidence");
        from = Date.parse(query.get("created_at[gte]") ?? "");
        to = Date.parse(query.get("created_at[lt]") ?? "");
        if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to)
          fail("invalid_payout_evidence");
      }
      let value: unknown;
      try {
        value = await bounded(async () => {
          if (denial) throw denial.error;
          if (requestFailure) throw requestFailure.error;
          if (
            production &&
            bindingKeys.some(
              (key, index) => process.env[key] !== binding[index]
            )
          ) {
            denial = { error: new Error("provider_not_configured") };
            throw denial.error;
          }
          timeLeft();
          if (options.get) return options.get<unknown>(path);
          const response = await fetch(base + path, {
            method: "GET",
            redirect: "error",
            headers: {
              Authorization: `Bearer ${token}`,
              "GoCardless-Version": "2015-07-06",
              Accept: "application/json",
            },
            signal: AbortSignal.timeout(milliseconds),
          });
          if (!response.ok) fail("provider_unavailable");
          try {
            return await response.json();
          } catch (error) {
            if (
              error instanceof Error &&
              ["TimeoutError", "AbortError"].includes(error.name)
            )
              throw error;
            fail("invalid_payout_evidence");
          }
        }, milliseconds);
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (
          [
            "provider_timeout",
            "provider_unavailable",
            "invalid_payout_evidence",
          ].includes(message)
        )
          throw error;
        if (
          error instanceof Error &&
          ["TimeoutError", "AbortError"].includes(error.name)
        )
          fail("provider_timeout");
        fail("provider_unavailable");
      }
      timeLeft();
      if (!object(value)) fail("invalid_payout_evidence");
      if (eventPath) {
        if (
          !Array.isArray(value.events) ||
          value.events.length > 500 ||
          !object(value.meta) ||
          !object(value.meta.cursors) ||
          !(
            value.meta.cursors.after === null ||
            (typeof value.meta.cursors.after === "string" &&
              !!value.meta.cursors.after.trim())
          )
        )
          fail("invalid_payout_evidence");
        eventCount += value.events.length;
        if (eventCount > MAX_EVENTS) fail("too_many_events");
        for (const event of value.events) {
          if (
            !object(event) ||
            !identifier(event.id) ||
            event.resource_type !== "payments" ||
            event.action !== "paid_out" ||
            !object(event.links) ||
            !identifier(event.links.payment) ||
            (event.links.payout != null &&
              typeof event.links.payout !== "string") ||
            eventTime(event.created_at) < from ||
            eventTime(event.created_at) >= to
          )
            fail("invalid_payout_evidence");
        }
        if (value.linked != null && !object(value.linked))
          fail("invalid_payout_evidence");
        const linked = object(value.linked) ? value.linked.payments : undefined;
        if (linked !== undefined && !Array.isArray(linked))
          fail("invalid_payout_evidence");
        for (const payment of linked ?? []) {
          validatePayment(payment);
          paymentIds.add(payment.id);
        }
      } else {
        validatePayment(value.payments);
        if (value.payments.id !== path.slice("/payments/".length))
          fail("invalid_payout_evidence");
        paymentIds.add(value.payments.id);
      }
      if (paymentIds.size > MAX_EVENTS) fail("too_many_events");
      return value as T;
    } catch (error) {
      requestFailure ??= { error };
      throw error;
    } finally {
      // Includes HTTP/parse/timeout failures and swallowed detail-read errors.
      await check();
    }
  };

  try {
    await check();
    if (!validBudget) fail("invalid_payout_evidence");
    const now = new Date(options.now?.() ?? new Date());
    if (!Number.isFinite(now.getTime())) fail("invalid_payout_evidence");
    const floor = londonMidnight(incomeHistoryFloor(now));
    const normalized = mergeRanges(ranges);
    const unavailableRanges: Result["unavailableRanges"] = [];
    const available: Range[] = [];
    for (const range of normalized) {
      if (range.from < floor)
        unavailableRanges.push({
          from: new Date(range.from),
          to: new Date(Math.min(range.to.getTime(), floor.getTime())),
          reason: "history_unavailable",
        });
      if (range.to > floor)
        available.push({
          from: new Date(Math.max(range.from.getTime(), floor.getTime())),
          to: new Date(range.to),
        });
    }
    const key = production
      ? createHash("sha256")
          .update(JSON.stringify([binding, ranges, floor]))
          .digest("hex")
      : undefined;
    const elapsedNow = performance.now();
    for (const [entryKey, item] of Array.from(cache))
      if (item.expires <= elapsedNow) cache.delete(entryKey);
    const saved = key ? cache.get(key) : undefined;
    if (saved) {
      await check();
      timeLeft();
      return { payments: clonePayments(saved.payments), unavailableRanges };
    }
    const events: IncomeEvent[] = [],
      payments: IncomePayment[] = [];
    if (available.length) {
      const { readPaidOutEvents } = await bounded(
        () => import("./gocardless-income-service"),
        timeLeft()
      );
      for (const range of available) {
        await check();
        timeLeft();
        let evidence: Awaited<ReturnType<typeof readPaidOutEvents>>;
        try {
          evidence = await readPaidOutEvents(range.from, range.to, get);
        } catch (error) {
          if (requestFailure) throw requestFailure.error;
          // Adapter conflict, identity, cursor and completeness errors carry
          // no raw details across this boundary.
          fail("invalid_payout_evidence");
        }
        if (requestFailure) throw requestFailure.error;
        events.push(...evidence.events);
        payments.push(...evidence.payments);
      }
    }
    let sanitized: Payment[] = [];
    if (available.length) {
      try {
        const report = buildPaidOutIncomeReport({
          rangeStart: available[0].from.toISOString().slice(0, 10),
          rangeEnd: available[available.length - 1].to
            .toISOString()
            .slice(0, 10),
          from: available[0].from,
          to: available[available.length - 1].to,
          now,
          environment,
          events,
          payments,
          identities: {
            subscriptions: [],
            mandates: [],
            users: [],
            sources: [],
            feePaymentIds: [],
          },
        });
        sanitized = report.rows.map(row => {
          const payment: Payment = {
            paymentId: row.paymentId,
            amount: row.amountMinor,
            currency:
              typeof row.currency === "string" &&
              /^[A-Z]{3}$/.test(row.currency)
                ? row.currency
                : null,
            occurredAt: row.paidOutAt,
          };
          payoutFingerprints.set(
            payment,
            row.payoutId
              ? createHash("sha256").update(row.payoutId).digest("hex")
              : null
          );
          return payment;
        });
      } catch {
        fail("invalid_payout_evidence");
      }
    }
    if (sanitized.length > MAX_EVENTS) fail("too_many_events");
    await check();
    timeLeft();
    if (key) {
      if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(key, {
        expires: performance.now() + CACHE_MS,
        payments: clonePayments(sanitized),
      });
    }
    return { payments: clonePayments(sanitized), unavailableRanges };
  } catch (error) {
    await check(); // Authority/configuration denial outranks sanitized provider failure.
    if (requestFailure) throw requestFailure.error;
    if (
      error instanceof Error &&
      [
        "provider_not_configured",
        "provider_timeout",
        "provider_unavailable",
        "too_many_events",
        "invalid_payout_evidence",
      ].includes(error.message)
    )
      throw error;
    fail("provider_unavailable");
  }
}
