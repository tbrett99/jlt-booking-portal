import {
  httpLink,
  splitLink,
  type HTTPLinkOptions,
  type TRPCLink,
} from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../../../server/routers";

export interface PaymentReadTransportOptions {
  url: string;
  fetch?: typeof globalThis.fetch;
  headers?: HTTPLinkOptions<AppRouter["_def"]["_config"]["$types"]>["headers"];
  /** Test seam; every production payment read has the same finite deadline. */
  timeoutMs?: number;
}

const PAYMENT_READ_PATHS = new Set([
  "membershipPayments.overview",
  "membershipPayments.listIssues",
  "membershipPayments.accountDetail",
  "membershipPayments.enforcementStatus",
  "membershipPayments.catchupReview",
  "membershipPayments.followupQueue",
  "membershipPayments.followupDetail",
  "membershipPayments.followupSummaries",
  "membershipPayments.followupOwners",
  "membershipPayments.followupDigestStatus",
]);

export function isIndependentPaymentRead(op: {
  type: string;
  path: string;
}): boolean {
  return op.type === "query" && PAYMENT_READ_PATHS.has(op.path);
}

const UNAVAILABLE =
  "Payment records are temporarily unavailable. Please retry.";
const CANCELLED = "This payment records read was cancelled.";
const TIMED_OUT = "This payment records read took too long. Please retry.";

/** Stored payment reads must settle independently of an expensive follow-up queue.
 * Only the explicit query allowlist is bounded; writes, provider refreshes and
 * scheduled work retain the supplied transport and actual-settlement ownership.
 * This transport never retries or falls back after a read has started.
 */
export function paymentReadIsolationLink(
  fallback: TRPCLink<AppRouter>,
  options: PaymentReadTransportOptions
): TRPCLink<AppRouter> {
  const fetcher =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return splitLink({
    condition: isIndependentPaymentRead,
    true: httpLink({
      url: options.url,
      transformer: superjson,
      headers: options.headers,
      async fetch(input, init) {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let abort: (() => void) | undefined;
        const stopped = new Promise<never>((_resolve, reject) => {
          abort = () => {
            reject(new Error(CANCELLED));
            controller.abort();
          };
          if (init?.signal?.aborted) abort();
          else {
            init?.signal?.addEventListener("abort", abort, { once: true });
            timer = setTimeout(() => {
              reject(new Error(TIMED_OUT));
              controller.abort();
            }, options.timeoutMs ?? 30_000);
          }
        });
        try {
          return await Promise.race([
            stopped,
            (async () => {
              try {
                if (controller.signal.aborted) throw new Error(CANCELLED);
                const response = await fetcher(input, {
                  ...(init ?? {}),
                  credentials: "include",
                  signal: controller.signal,
                });
                // A non-cooperative fetch may resolve after timeout/cancellation.
                // Do not consume its body or let that late result replace the error.
                if (controller.signal.aborted) {
                  void response.body?.cancel().catch(() => {});
                  throw new Error(CANCELLED);
                }
                // Keep the deadline through the entire response body, not headers only.
                const body = await response.arrayBuffer();
                if (
                  !(response.headers.get("content-type") ?? "").includes(
                    "application/json"
                  )
                ) {
                  throw new Error(UNAVAILABLE);
                }
                // Never expose a gateway body through a JSON parser's error message.
                // tRPC still owns its protocol, superjson and server error decoding.
                JSON.parse(new TextDecoder().decode(body));
                return new Response(body, {
                  status: response.status,
                  statusText: response.statusText,
                  headers: response.headers,
                });
              } catch {
                // Raw network/parser errors can contain request URLs, input or PII.
                // The stopped branch owns timeout/cancellation; all other transport
                // failures become a safe tRPC client error via httpLink.
                throw new Error(UNAVAILABLE);
              }
            })(),
          ]);
        } finally {
          clearTimeout(timer);
          if (abort) init?.signal?.removeEventListener("abort", abort);
        }
      },
    }),
    false: fallback,
  });
}
