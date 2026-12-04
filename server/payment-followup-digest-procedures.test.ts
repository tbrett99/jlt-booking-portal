import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ status: vi.fn(), configure: vi.fn() }));
vi.mock("./payment-followup-digest", () => ({
  DIGEST_ERRORS: {
    run: "The digest check could not be completed. Contact Max Kelly.",
  },
  paymentFollowupDigestService: mocks,
}));
import { router } from "./_core/trpc";
import { paymentFollowupDigestProcedures } from "./payment-followup-digest-procedures";
const api = router(paymentFollowupDigestProcedures);
const caller = (
  role: string | null,
  cookie = "app_session_id=decoded%20session%2Fvalue; other=not-forwarded"
) =>
  api.createCaller({
    user: role ? { id: 47, role } : null,
    req: { headers: { cookie } },
    res: {},
  } as any);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.status.mockResolvedValue({ enabled: false });
  mocks.configure.mockResolvedValue({ enabled: true });
});
describe("actual digest RPC procedures", () => {
  it.each([null, "agent"])(
    "rejects %s before service status/configuration",
    async role => {
      await expect(caller(role).followupDigestStatus()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        caller(role).setFollowupDigest({ enabled: true })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.configure).not.toHaveBeenCalled();
      expect(mocks.status).not.toHaveBeenCalled();
    }
  );
  it("admin reads invoke status only and do not enable/send", async () => {
    await caller("admin").followupDigestStatus();
    expect(mocks.status).toHaveBeenCalledWith(47);
    expect(mocks.configure).not.toHaveBeenCalled();
  });
  it("user mutation forwards only decoded named cookie to fresh-auth service", async () => {
    await caller("super_admin").setFollowupDigest({ enabled: true });
    expect(mocks.configure).toHaveBeenCalledWith(
      47,
      true,
      "decoded session/value"
    );
  });
  it("rejects nonboolean configuration input", async () => {
    await expect(
      caller("super_admin").setFollowupDigest({ enabled: "true" } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.configure).not.toHaveBeenCalled();
  });
  it("does not expose raw provider or SQL errors", async () => {
    mocks.configure.mockRejectedValue(new Error("PRIVATE FORGE TOKEN SQL"));
    await expect(
      caller("super_admin").setFollowupDigest({ enabled: true })
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "The digest check could not be completed. Contact Max Kelly.",
    });
  });
});
