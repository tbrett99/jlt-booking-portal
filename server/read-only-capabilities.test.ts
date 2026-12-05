import { describe, expect, it } from "vitest";
import { adminProcedure, router } from "./_core/trpc";
import { sanitizeReadOnlyResult } from "./read-only-account";
import type { TrpcContext } from "./_core/context";
const ctx = (email = "1t0pbsh3@mail.grokbot.com") =>
  ({
    user: { id: 7001, role: "super_admin", email, isActive: true },
    req: { headers: {} },
    res: {},
  }) as unknown as TrpcContext;
const supplier = {
  id: 81,
  name: "Supplier",
  phone: "01234",
  loginPassword: "INERT_SUPPLIER_SECRET",
  adminPassword: "INERT_ADMIN_SECRET",
  loginUsername: "INERT_USER",
  generalNotes: "secret-bearing supplier notes",
  commission: "12%",
  isActive: true,
};
const key = {
  id: 82,
  name: "Integration",
  keyHash: "INERT_KEY_HASH",
  keyPrefix: "INERT_PREFIX",
  createdById: 7,
  isActive: true,
};
const email = {
  id: 83,
  subject: "Welcome",
  bodyHtml: "Your temporary password is INERT_EMAIL_PASSWORD",
  toEmail: "agent@example.test",
  sentAt: new Date(0),
};
const app = router({
  suppliers: router({ get: adminProcedure.query(() => supplier) }),
  apiKeys: router({ list: adminProcedure.query(() => [key]) }),
  crm: router({
    agentEmailLog: router({
      list: adminProcedure.query(() => ({ rows: [email], total: 1 })),
    }),
  }),
  payments: router({
    listForBooking: adminProcedure.query(() => [
      { id: "INERT_BEARER_PAYMENT_ID", amount: 1500, status: "paid" },
    ]),
  }),
  notes: router({
    list: adminProcedure.query(() => [
      {
        content: "Ordinary private agent notes",
        clientName: "Synthetic Client",
      },
    ]),
  }),
});

describe("credential and capability protection at the server middleware boundary", () => {
  it("projects supplier and API-key metadata without usable credentials", async () => {
    const caller = app.createCaller(ctx());
    expect(await caller.suppliers.get()).toEqual({
      id: 81,
      name: "Supplier",
      phone: "01234",
      commission: "12%",
      isActive: true,
    });
    expect(await caller.apiKeys.list()).toEqual([
      { id: 82, name: "Integration", createdById: 7, isActive: true },
    ]);
  });
  it("withholds actual plaintext credential-email bodies while retaining history metadata", async () => {
    const data = await app.createCaller(ctx()).crm.agentEmailLog.list();
    expect(data.rows[0]).not.toHaveProperty("bodyHtml");
    expect(data.rows[0]).toMatchObject({
      id: 83,
      subject: "Welcome",
      bodyWithheld: true,
    });
    expect(data.total).toBe(1);
    expect(data.rows[0].sentAt).toBeInstanceOf(Date);
  });
  it("does not expose the payment row identifier used by anonymous checkout", async () => {
    expect(await app.createCaller(ctx()).payments.listForBooking()).toEqual([
      { amount: 1500, status: "paid" },
    ]);
  });
  it("keeps private ordinary business notes and the other administrator's original data", async () => {
    expect(await app.createCaller(ctx()).notes.list()).toEqual([
      {
        content: "Ordinary private agent notes",
        clientName: "Synthetic Client",
      },
    ]);
    expect(
      await app.createCaller(ctx("ordinary@example.test")).suppliers.get()
    ).toBe(supplier);
    expect(
      await app
        .createCaller(ctx("ordinary@example.test"))
        .crm.agentEmailLog.list()
    ).toEqual({ rows: [email], total: 1 });
    expect(supplier.loginPassword).toBe("INERT_SUPPLIER_SECRET");
  });
  it("preserves ordinary content while removing known embedded application and payment capabilities", () => {
    const data = sanitizeReadOnlyResult({
      mustChangePassword: true,
      adminNotes: "APP_TOKEN:INERT_APP_TOKEN\nOrdinary prospect notes",
      contentHtml:
        '<p>Normal training</p><a href="https://portal.example.test/api/pay/INERT_PAY_TOKEN">Pay</a>',
      documentUrl: "https://storage.example.test/read-only.pdf",
      sessionToken: "INERT_SESSION",
      signingToken: "INERT_SIGNING",
    });
    expect(data.mustChangePassword).toBe(true);
    expect(data.adminNotes).toBe("Ordinary prospect notes");
    expect(data.contentHtml).toContain("Normal training");
    expect(data.contentHtml).not.toContain("INERT_PAY_TOKEN");
    expect(data.documentUrl).toBe("https://storage.example.test/read-only.pdf");
    expect(data).not.toHaveProperty("sessionToken");
    expect(data).not.toHaveProperty("signingToken");
  });
});
