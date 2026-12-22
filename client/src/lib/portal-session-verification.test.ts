import { afterEach, describe, expect, it, vi } from "vitest";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../../../server/routers";
import { hqReadIsolationLink } from "./hq-read-transport";
import {
  isTemporaryPortalSessionVerificationError,
  retryPortalSessionVerification,
} from "./portal-session-verification";

const rpc = (code: string) =>
  Object.assign(new Error("PRIVATE"), { data: { code } });
afterEach(() => vi.useRealTimers());

describe("session verification only bounded retry", () => {
  it.each(["INTERNAL_SERVER_ERROR", "TIMEOUT", "SERVICE_UNAVAILABLE"])(
    "recognizes temporary %s",
    code => {
      expect(isTemporaryPortalSessionVerificationError(rpc(code))).toBe(true);
    }
  );
  it.each([429, 500, 502, 503, 504])(
    "recognizes non-JSON temporary HTTP %s in either transport shape",
    status => {
      for (const response of [
        { meta: { response: { status } } },
        { response: { status } },
      ]) {
        expect(
          isTemporaryPortalSessionVerificationError(
            Object.assign(new Error("PRIVATE non-JSON"), response)
          )
        ).toBe(true);
        expect(
          isTemporaryPortalSessionVerificationError(
            Object.assign(rpc("UNAUTHORIZED"), response)
          )
        ).toBe(false);
        expect(
          isTemporaryPortalSessionVerificationError(
            Object.assign(
              new Error("This reporting read was cancelled."),
              response
            )
          )
        ).toBe(false);
      }
    }
  );
  it.each(["This reporting read took too long. Please retry."])(
    "recognizes only the exact known sanitized isolated auth-read failure: %s",
    message => {
      expect(
        isTemporaryPortalSessionVerificationError(new Error(message))
      ).toBe(true);
      expect(
        isTemporaryPortalSessionVerificationError(
          Object.assign(new Error(message), { cause: rpc("FORBIDDEN") })
        )
      ).toBe(false);
      expect(
        isTemporaryPortalSessionVerificationError(
          new Error(`PRIVATE ${message}`)
        )
      ).toBe(false);
    }
  );
  it.each([
    new Error("Reporting is temporarily unavailable. Please retry."),
    rpc("UNAUTHORIZED"),
    rpc("FORBIDDEN"),
    rpc("TOO_MANY_REQUESTS"),
    rpc("BAD_REQUEST"),
    new Error("PRIVATE-unknown"),
    Object.assign(new Error("Failed to fetch"), { name: "AbortError" }),
    Object.assign(new Error("cancelled"), {
      data: { code: "INTERNAL_SERVER_ERROR" },
    }),
    Object.assign(new Error("The operation was aborted."), {
      data: { code: "INTERNAL_SERVER_ERROR" },
    }),
    Object.assign(new Error("Request cancelled by caller"), {
      data: { code: "TIMEOUT" },
    }),
    Object.assign(new Error("PRIVATE"), {
      constructor: { name: "CancelledError" },
      data: { code: "INTERNAL_SERVER_ERROR" },
    }),
    Object.assign(rpc("INTERNAL_SERVER_ERROR"), {
      meta: { response: { status: 403 } },
    }),
    Object.assign(rpc("TIMEOUT"), { cause: rpc("UNAUTHORIZED") }),
    Object.assign(new Error("Failed to fetch"), {
      cause: { name: "CanceledError" },
    }),
  ])(
    "never retries denial, cancellation, origin 403 or unknown errors: %#",
    error => {
      expect(isTemporaryPortalSessionVerificationError(error)).toBe(false);
    }
  );
  it.each([401, 403, 503])(
    "never retries the real isolated auth.me non-JSON HTTP %s when its status was sanitized away",
    async status => {
      const url = "https://session.test/api/trpc";
      const fetcher = vi.fn(
        async () =>
          new Response("PRIVATE gateway response", {
            status,
            headers: { "content-type": "text/plain" },
          })
      );
      const client = createTRPCClient<AppRouter>({
        links: [
          hqReadIsolationLink(
            httpBatchLink<AppRouter>({ url, transformer: superjson }),
            { url, fetch: fetcher }
          ),
        ],
      });
      const operation = vi.fn(() => client.auth.me.query());
      const error = await retryPortalSessionVerification(
        operation,
        () => true,
        () => true
      ).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(TRPCClientError);
      expect(error).toMatchObject({
        message: "Reporting is temporarily unavailable. Please retry.",
      });
      expect(isTemporaryPortalSessionVerificationError(error)).toBe(false);
      expect(operation).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledOnce();
    }
  );
  it.each([
    new TypeError("Failed to fetch"),
    new TypeError("fetch failed"),
    new Error("Network error"),
    Object.assign(new Error("PRIVATE"), { cause: { code: "ECONNRESET" } }),
  ])("recognizes temporary network transport errors: %#", error => {
    expect(isTemporaryPortalSessionVerificationError(error)).toBe(true);
  });
  it("uses 750ms and 1000ms delays, then throws after exactly three attempts", async () => {
    vi.useFakeTimers();
    const error = rpc("INTERNAL_SERVER_ERROR");
    const operation = vi.fn().mockRejectedValue(error);
    const pending = retryPortalSessionVerification(
      operation,
      () => true,
      () => true
    );
    const outcome = expect(pending).rejects.toBe(error);
    await vi.advanceTimersByTimeAsync(749);
    expect(operation).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(operation).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await outcome;
    expect(operation).toHaveBeenCalledTimes(3);
  });
  it.each(["owner", "deadline"])(
    "stops before retry when %s is no longer current",
    async kind => {
      vi.useFakeTimers();
      let current = true;
      const operation = vi.fn().mockRejectedValue(rpc("TIMEOUT"));
      const pending = retryPortalSessionVerification(
        operation,
        () => (kind === "owner" ? current : true),
        () => (kind === "deadline" ? current : true)
      );
      await vi.advanceTimersByTimeAsync(1);
      current = false;
      await vi.advanceTimersByTimeAsync(749);
      expect(await pending).toBeUndefined();
      expect(operation).toHaveBeenCalledOnce();
    }
  );
  it("never repeats a definitive denial", async () => {
    const error = rpc("UNAUTHORIZED");
    const operation = vi.fn().mockRejectedValue(error);
    await expect(
      retryPortalSessionVerification(
        operation,
        () => true,
        () => true
      )
    ).rejects.toBe(error);
    expect(operation).toHaveBeenCalledOnce();
  });
});
