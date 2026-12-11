import { describe, expect, it } from "vitest";
import {
  PRECHECK_FRESH_MS,
  PRECHECK_LABELS,
  PRECHECK_MAX_BATCH,
  PRECHECK_MAX_READ,
  PRECHECK_STATUSES,
  PrecheckError,
  precheckBatchSchema,
  precheckReadSchema,
  precheckWriteSchema,
  precheckDisplay,
  precheckMatchesFilter,
  validatePrecheckTime,
  type PrecheckRecord,
  type PrecheckView,
  type PrecheckWrite,
} from "./commission-precheck";

const now = new Date("2026-12-11T12:00:00.000Z");
const token = "a".repeat(64);
const input = (patch: Record<string, unknown> = {}) => ({
  booking_id: 17,
  precheck_status: "ready",
  precheck_note: "PTS checked; advisory only.",
  precheck_pts_summary: "PTS balance reviewed",
  precheck_checked_at: now.toISOString(),
  precheck_pts_observed_at: now.toISOString(),
  source_token: token,
  expected_revision: 0,
  ...patch,
});
const record = (patch: Partial<PrecheckRecord> = {}): PrecheckRecord => ({
  bookingId: 17,
  revision: 1,
  status: "ready",
  note: "PTS checked",
  ptsSummary: "Current PTS",
  checkedAt: now.toISOString(),
  ptsObservedAt: now.toISOString(),
  receivedAt: now.toISOString(),
  checkedBy: "Synthetic staff",
  actorKind: "staff",
  sourceFingerprint: token,
  ...patch,
});
const at = (offset: number) => new Date(now.getTime() + offset).toISOString();

describe("strict advisory precheck contract", () => {
  it.each(PRECHECK_STATUSES)(
    "accepts the approved %s state without adding finance fields",
    status => {
      const value = precheckWriteSchema.parse(
        input({ precheck_status: status })
      );
      expect(value.precheck_status).toBe(status);
      expect(PRECHECK_LABELS[status]).toBeTruthy();
      expect(value).not.toHaveProperty("expectedCommission");
    }
  );
  it("trims both plain text notes and accepts exactly 240 characters", () => {
    const value = precheckWriteSchema.parse(
      input({
        precheck_note: `  ${"n".repeat(240)}  `,
        precheck_pts_summary: "  PTS reviewed  ",
      })
    );
    expect(value.precheck_note).toHaveLength(240);
    expect(value.precheck_pts_summary).toBe("PTS reviewed");
  });
  it.each(["precheck_note", "precheck_pts_summary"])(
    "rejects oversized or multiline %s",
    field => {
      for (const value of [
        "n".repeat(241),
        "first\nsecond",
        "first\rsecond",
        "first\tsecond",
        "a\u0000b",
        "a\u007fb",
      ]) {
        expect(
          precheckWriteSchema.safeParse(input({ [field]: value })).success
        ).toBe(false);
      }
    }
  );
  it.each(["source_token", "expected_revision", "precheck_checked_at"])(
    "requires %s on every write",
    field => {
      const value: Record<string, unknown> = input();
      delete value[field];
      expect(precheckWriteSchema.safeParse(value).success).toBe(false);
    }
  );
  it("rejects unknown fields, forged authors, and arbitrary commission mutations", () => {
    for (const field of [
      "checkedBy",
      "actorId",
      "author",
      "expectedCommission",
      "claimStatus",
      "paymentStatus",
      "bookingIds",
    ]) {
      expect(
        precheckWriteSchema.safeParse(input({ [field]: "forged" })).success,
        field
      ).toBe(false);
    }
  });
  it("requires safe positive numeric booking IDs, bounded revisions, and lowercase SHA-256 tokens", () => {
    for (const booking_id of [0, -1, 1.5, "17", Number.MAX_SAFE_INTEGER + 1])
      expect(precheckWriteSchema.safeParse(input({ booking_id })).success).toBe(
        false
      );
    for (const expected_revision of [-1, 0.5, "0", 2_000_000_001])
      expect(
        precheckWriteSchema.safeParse(input({ expected_revision })).success
      ).toBe(false);
    for (const source_token of [
      "A".repeat(64),
      "a".repeat(63),
      "g".repeat(64),
      "a".repeat(65),
    ])
      expect(
        precheckWriteSchema.safeParse(input({ source_token })).success
      ).toBe(false);
  });
  it("requires real UTC dates rather than local times, offsets, or impossible calendar dates", () => {
    for (const precheck_checked_at of [
      "2026-12-11T12:00:00",
      "2026-12-11T12:00:00+01:00",
      "2026-02-30T12:00:00Z",
      "not-a-date",
    ]) {
      expect(
        precheckWriteSchema.safeParse(input({ precheck_checked_at })).success
      ).toBe(false);
    }
  });
  it("permits an omitted or null optional PTS summary and observation in non-Ready schema input", () => {
    const value: Record<string, unknown> = input({ precheck_status: "hold" });
    delete value.precheck_pts_summary;
    delete value.precheck_pts_observed_at;
    expect(precheckWriteSchema.safeParse(value).success).toBe(true);
    expect(
      precheckWriteSchema.safeParse(
        input({
          precheck_status: "hold",
          precheck_pts_summary: null,
          precheck_pts_observed_at: null,
        })
      ).success
    ).toBe(true);
  });
  it("allows exactly 100 unique results but rejects empty, 101, duplicate, and unknown batch fields", () => {
    const results = Array.from({ length: PRECHECK_MAX_BATCH }, (_, i) =>
      input({ booking_id: i + 1 })
    );
    expect(precheckBatchSchema.safeParse({ results }).success).toBe(true);
    for (const batch of [
      { results: [] },
      { results: [...results, input({ booking_id: 101 })] },
      { results: [input(), input()] },
      { results: [input()], apiKey: "forged" },
    ]) {
      expect(precheckBatchSchema.safeParse(batch).success).toBe(false);
    }
  });
  it("allows exactly 2000 unique metadata IDs and rejects empty, duplicate, unsafe, and unknown reads", () => {
    const bookingIds = Array.from(
      { length: PRECHECK_MAX_READ },
      (_, i) => i + 1
    );
    expect(precheckReadSchema.safeParse({ bookingIds }).success).toBe(true);
    for (const value of [
      { bookingIds: [] },
      { bookingIds: [...bookingIds, 2001] },
      { bookingIds: [17, 17] },
      { bookingIds: [0] },
      { bookingIds: [Number.MAX_SAFE_INTEGER + 1] },
      { bookingIds: [17], includeFinance: true },
    ]) {
      expect(precheckReadSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe("UTC observation and 24-hour freshness validation", () => {
  it("accepts a current Ready observation and the exact 24-hour freshness boundary", () => {
    expect(() =>
      validatePrecheckTime(precheckWriteSchema.parse(input()), now)
    ).not.toThrow();
    expect(() =>
      validatePrecheckTime(
        precheckWriteSchema.parse(
          input({
            precheck_checked_at: at(-PRECHECK_FRESH_MS),
            precheck_pts_observed_at: at(-PRECHECK_FRESH_MS),
          })
        ),
        now
      )
    ).not.toThrow();
  });
  it.each([null, undefined])(
    "requires a PTS observed time for Ready (%s)",
    precheck_pts_observed_at => {
      expect(() =>
        validatePrecheckTime(
          precheckWriteSchema.parse(input({ precheck_pts_observed_at })),
          now
        )
      ).toThrowError(new PrecheckError("INPUT_INVALID"));
    }
  );
  it.each(["hold", "top_up_required", "unchecked"])(
    "does not pretend %s requires a Ready observation",
    precheck_status => {
      expect(() =>
        validatePrecheckTime(
          precheckWriteSchema.parse(
            input({ precheck_status, precheck_pts_observed_at: null })
          ),
          now
        )
      ).not.toThrow();
    }
  );
  it("rejects old checks, old observations, observations after checks, and future checks beyond skew tolerance", () => {
    for (const patch of [
      {
        precheck_checked_at: at(-PRECHECK_FRESH_MS - 1),
        precheck_pts_observed_at: at(-PRECHECK_FRESH_MS - 1),
      },
      { precheck_pts_observed_at: at(-PRECHECK_FRESH_MS - 1) },
      { precheck_pts_observed_at: at(1) },
      {
        precheck_checked_at: at(60_001),
        precheck_pts_observed_at: now.toISOString(),
      },
    ])
      expect(() =>
        validatePrecheckTime(precheckWriteSchema.parse(input(patch)), now)
      ).toThrowError(new PrecheckError("INPUT_INVALID"));
  });
  it("accepts the documented one-minute skew boundary but never an invalid service clock", () => {
    expect(() =>
      validatePrecheckTime(
        precheckWriteSchema.parse(input({ precheck_checked_at: at(60_000) })),
        now
      )
    ).not.toThrow();
    expect(() =>
      validatePrecheckTime(precheckWriteSchema.parse(input()), new Date(NaN))
    ).toThrowError(new PrecheckError("INPUT_INVALID"));
  });
});

describe("advisory display and stale-to-Unchecked filtering", () => {
  it("treats absent and explicitly reset records as Unchecked, even with an old source token", () => {
    expect(precheckDisplay(null, token, now)).toEqual({
      displayStatus: "unchecked",
      staleReason: null,
    });
    expect(
      precheckDisplay(
        record({
          status: "unchecked",
          sourceFingerprint: "b".repeat(64),
          checkedAt: at(-PRECHECK_FRESH_MS - 1),
        }),
        token,
        now
      )
    ).toEqual({ displayStatus: "unchecked", staleReason: null });
  });
  it.each(["ready", "hold", "top_up_required"] as const)(
    "preserves a fresh %s advisory label",
    status => {
      expect(precheckDisplay(record({ status }), token, now)).toEqual({
        displayStatus: status,
        staleReason: null,
      });
    }
  );
  it("marks changed source data stale before reporting time freshness", () => {
    expect(
      precheckDisplay(
        record({ checkedAt: at(-PRECHECK_FRESH_MS - 1) }),
        "b".repeat(64),
        now
      )
    ).toEqual({
      displayStatus: "stale",
      staleReason: "File data changed — recheck required.",
    });
  });
  it("marks invalid, future, expired, or inconsistent stored times stale", () => {
    for (const patch of [
      { checkedAt: "bad" },
      { checkedAt: at(60_001) },
      {
        checkedAt: at(-PRECHECK_FRESH_MS - 1),
        ptsObservedAt: at(-PRECHECK_FRESH_MS - 1),
      },
      { ptsObservedAt: "bad" },
      { ptsObservedAt: at(1) },
      { ptsObservedAt: at(-PRECHECK_FRESH_MS - 1) },
    ])
      expect(precheckDisplay(record(patch), token, now).displayStatus).toBe(
        "stale"
      );
  });
  it("marks Ready without current PTS observation stale and keeps the 24-hour boundary fresh", () => {
    expect(
      precheckDisplay(record({ ptsObservedAt: null }), token, now)
    ).toEqual({
      displayStatus: "stale",
      staleReason: "Current PTS observation is missing.",
    });
    expect(
      precheckDisplay(
        record({
          checkedAt: at(-PRECHECK_FRESH_MS),
          ptsObservedAt: at(-PRECHECK_FRESH_MS),
        }),
        token,
        now
      ).displayStatus
    ).toBe("ready");
  });
  it("includes stale and missing data only in All/Unchecked, not Ready", () => {
    for (const row of [
      undefined,
      { displayStatus: "stale" } as PrecheckView,
      { displayStatus: "unchecked" } as PrecheckView,
    ]) {
      expect(precheckMatchesFilter(row, "all")).toBe(true);
      expect(precheckMatchesFilter(row, "unchecked")).toBe(true);
      expect(precheckMatchesFilter(row, "ready")).toBe(false);
    }
    expect(
      precheckMatchesFilter(
        { displayStatus: "ready" } as PrecheckView,
        "unchecked"
      )
    ).toBe(false);
    expect(
      precheckMatchesFilter(
        { displayStatus: "top_up_required" } as PrecheckView,
        "top_up_required"
      )
    ).toBe(true);
  });
  it("exposes safe typed error codes without internal details", () => {
    const error = new PrecheckError("SOURCE_CHANGED");
    expect(error.name).toBe("PrecheckError");
    expect(error.message).toBe("SOURCE_CHANGED");
    expect(error.code).toBe("SOURCE_CHANGED");
  });
});

// Keep the inferred public write type exercised without inventing financial fields.
const typedFixture: PrecheckWrite = precheckWriteSchema.parse(input());
void typedFixture;
