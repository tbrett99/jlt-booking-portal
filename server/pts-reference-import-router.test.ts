import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const effect = vi.hoisted(() => ({
  getDb: vi.fn(async () => {
    throw new Error("Offline database acquisition blocked");
  }),
  getRawDbPool: vi.fn(async () => {
    throw new Error("Offline reference-write connection blocked");
  }),
}));
vi.mock("./db", () => effect);
import { router } from "./_core/trpc";
import { ptsReferenceImportProcedures } from "./pts-reference-import-router";
import { readOnlyMutationPaths } from "./read-only-query-paths";

const app = router({ bookings: router(ptsReferenceImportProcedures) });
const csvContent = "Payment Reference,PTS Reference\r\nJLT-0001,2T00001\r\n";
const actor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
};
const caller = (user: any = actor, extra: any = {}) =>
  app.createCaller({ user, req: { headers: {} }, res: {}, ...extra } as any)
    .bookings;
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());
const noDatabase = () => {
  expect(effect.getDb).not.toHaveBeenCalled();
  expect(effect.getRawDbPool).not.toHaveBeenCalled();
};
describe("real PTS reference import protected tRPC procedures", () => {
  it.each([
    null,
    { ...actor, role: "agent" },
    { ...actor, role: "instructor" },
    { ...actor, role: "business_staff" },
  ])(
    "denies non-admin context before reference data or writes (%s)",
    async user => {
      await expect(
        caller(user).preparePtsReferencesImport({ csvContent })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller(user).importPtsReferences({
          csvContent,
          expectedPreviewHash: "a".repeat(64),
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      noDatabase();
    }
  );
  it("denies the reviewed read-only bot even with a Super Admin role", async () => {
    const bot = {
      ...actor,
      email: "1t0pbsh3@mail.grokbot.com",
      readOnly: true,
    };
    await expect(
      caller(bot).preparePtsReferencesImport({ csvContent })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(bot).importPtsReferences({
        csvContent,
        expectedPreviewHash: "a".repeat(64),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    noDatabase();
    expect(
      readOnlyMutationPaths.has("bookings.preparePtsReferencesImport")
    ).toBe(false);
    expect(readOnlyMutationPaths.has("bookings.importPtsReferences")).toBe(
      false
    );
  });
  it("fails closed when authentication is temporarily unavailable", async () => {
    await expect(
      caller(actor, {
        authenticationUnavailable: true,
      }).preparePtsReferencesImport({ csvContent })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    noDatabase();
  });
  it.each([
    { csvContent, actorId: 999 },
    { csvContent, bookingId: 1 },
    { csvContent: "" },
    { csvContent: "x".repeat(2 * 1024 * 1024 + 1) },
  ])(
    "rejects invalid or authority-smuggling prepare input before source access",
    async input => {
      await expect(
        caller().preparePtsReferencesImport(input as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      noDatabase();
    }
  );
  it.each([
    { csvContent },
    { csvContent, expectedPreviewHash: "not-a-fingerprint" },
    { csvContent, expectedPreviewHash: "a".repeat(64), actorId: 999 },
    {
      csvContent,
      expectedPreviewHash: "a".repeat(64),
      currentStage: "Added to PTS",
    },
  ])(
    "rejects incomplete or extra apply fields before obtaining a write connection",
    async input => {
      await expect(
        caller().importPtsReferences(input as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      noDatabase();
    }
  );
  it.each(["admin", "super_admin"])(
    "passes the %s role to the real service without faking success if source acquisition fails",
    async role => {
      await expect(
        caller({ ...actor, role }).preparePtsReferencesImport({ csvContent })
      ).rejects.toThrow();
      expect(effect.getDb).toHaveBeenCalled();
      expect(effect.getRawDbPool).not.toHaveBeenCalled();
    }
  );
});
