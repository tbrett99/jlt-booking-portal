import { afterEach, describe, expect, it, vi } from "vitest";
import { createSubscription, listSubscriptionsForCustomer } from "./gocardless";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe("join provider external I/O", () => {
  it("uses optional stable Idempotency-Key and real GoCardless monthly interval without changing manual call shape", async () => {
    vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "offline-fixture-not-a-real-token");
    const requests: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      requests.push(init); return new Response(JSON.stringify({ subscriptions: { id: "SB-TEST" } }), { status: 201 });
    });
    const input = { mandateId: "MD-BACS", amountPence: 8700, name: "JLT Monthly Membership", startDate: "2027-01-01", dayOfMonth: 1 };
    await createSubscription({ ...input, idempotencyKey: "jlt-join-dd-v1-123-MD-BACS" });
    await createSubscription(input);
    expect(requests[0].headers).toMatchObject({ "Idempotency-Key": "jlt-join-dd-v1-123-MD-BACS" });
    expect(requests[1].headers).not.toHaveProperty("Idempotency-Key");
    expect(JSON.parse(requests[0].body as string)).toEqual({ subscriptions: { amount: 8700, currency: "GBP", name: input.name, interval_unit: "monthly", interval: 1, start_date: "2027-01-01", day_of_month: 1, links: { mandate: "MD-BACS" } } });
    expect(JSON.parse(requests[1].body as string)).toEqual(JSON.parse(requests[0].body as string));
  });
  it("exhausts customer pages without filtering away old/paused/conflicting subscription states", async () => {
    vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "offline-fixture-not-a-real-token");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url); const page = urls.length;
      return new Response(JSON.stringify({ subscriptions: [{ id: `SB-${page}`, status: page === 1 ? "paused" : "active" }], meta: { cursors: { after: page === 1 ? "CURSOR-2" : null } } }), { status: 200 });
    });
    expect((await listSubscriptionsForCustomer("CU-JOIN")).map(s => s.status)).toEqual(["paused", "active"]);
    expect(urls[0]).toContain("customer=CU-JOIN"); expect(urls[1]).toContain("after=CURSOR-2");
  });
  it("partial inventory or repeated cursor rejects, never returns empty safe-to-create result", async () => {
    vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "offline-fixture-not-a-real-token");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ subscriptions: [] }), { status: 200 }));
    await expect(listSubscriptionsForCustomer("CU-JOIN")).rejects.toThrow("incomplete");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ subscriptions: [], meta: { cursors: { after: "REPEAT" } } }), { status: 200 }));
    await expect(listSubscriptionsForCustomer("CU-JOIN")).rejects.toThrow("repeated");
  });
});
