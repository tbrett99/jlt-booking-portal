import { describe, expect, it } from "vitest";
import { initialSuperAdminView } from "./super-admin-view";

describe("existing super-admin workload deep link", () => {
  it.each([
    ["?view=workload", "workload"],
    ["?other=1&view=workload", "workload"],
    ["?view=%77orkload", "workload"],
    ["", "week"],
    ["?view=", "week"],
    ["?view=week", "week"],
    ["?view=payouts", "week"],
    ["?view=WORKLOAD", "week"],
    ["?view=workload&view=week", "week"],
    ["?view=workload&view=workload", "week"],
    ["?view=%", "week"],
    ["?view=<script>", "week"],
    ["?returnTo=https://example.invalid/workload", "week"],
  ] as const)(
    "maps %s to %s without changing the URL or granting access",
    (search, expected) => {
      expect(initialSuperAdminView(search)).toBe(expected);
    }
  );
});
