import type { HqTimeoutDiagnostic } from "./management-hq-timeout-diagnostic";

const fields: (keyof HqTimeoutDiagnostic)[] = [
  "version",
  "origin",
  "endpoint",
  "requestPhase",
  "elapsedMs",
  "requestElapsedMs",
  "sourceMethodsStarted",
  "pagesBefore",
  "pagesAfter",
];
const count = (value: unknown, maximum: number) =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= maximum;
const nullableCount = (value: unknown, maximum: number) =>
  value === null || count(value, maximum);

/** Fixed enums and bounded scalar counters only. No URL, key, cursor, record,
 * error message or arbitrary object serialization can reach the worker log. */
export function formatHqTimeoutDiagnostic(value: unknown): string | null {
  try {
    if (value === null || typeof value !== "object") return null;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== fields.length ||
      keys.some(key => !fields.includes(key as keyof HqTimeoutDiagnostic))
    )
      return null;
    const row: Record<string, unknown> = {};
    for (const key of fields) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) return null;
      row[key] = descriptor.value;
    }
    if (
      row.version !== 1 ||
      !["provider_request", "pre_get_budget", "unclassified"].includes(
        row.origin as string
      ) ||
      ![
        null,
        "status",
        "capabilities",
        "bookings",
        "business-mappings",
        "catalogue",
        "changes",
      ].includes(row.endpoint as string | null) ||
      ![null, "headers", "body"].includes(row.requestPhase as string | null) ||
      !count(row.elapsedMs, 2_147_483_647) ||
      !nullableCount(row.requestElapsedMs, 2_147_483_647) ||
      !count(row.sourceMethodsStarted, 25) ||
      !nullableCount(row.pagesBefore, 1000) ||
      !nullableCount(row.pagesAfter, 1000)
    )
      return null;
    if (
      row.origin !== "provider_request" &&
      (row.requestPhase !== null || row.requestElapsedMs !== null)
    )
      return null;
    if (
      row.origin === "provider_request" &&
      (row.endpoint === null ||
        row.requestPhase === null ||
        row.requestElapsedMs === null)
    )
      return null;
    if (row.origin === "pre_get_budget" && row.endpoint === null) return null;
    return `[HQ timeout diagnostic] v1; origin: ${row.origin}; endpoint: ${row.endpoint ?? "unknown"}; phase: ${row.requestPhase ?? "not_applicable"}; elapsed_ms: ${row.elapsedMs}; request_ms: ${row.requestElapsedMs ?? "unknown"}; methods_started: ${row.sourceMethodsStarted}; pages_before: ${row.pagesBefore ?? "unknown"}; pages_after: ${row.pagesAfter ?? "unknown"}.`;
  } catch {
    return null;
  }
}
