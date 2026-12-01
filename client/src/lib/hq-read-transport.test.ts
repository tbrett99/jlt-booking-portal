import { describe, expect, it, vi } from "vitest";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../../../server/routers";
import { hqReadIsolationLink, isIndependentHqRead } from "./hq-read-transport";

const value = (x: unknown) => ({ result: { data: superjson.serialize(x) } });
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function setup(timeoutMs = 300) {
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const calls: string[][] = [];
  const fetcher = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const paths = url.pathname.split("/api/trpc/")[1].split(",");
      calls.push(paths);
      const rows = await Promise.all(
        paths.map(async path => {
          if (path === "managementHq.report") await held;
          return value({ path });
        })
      );
      return new Response(
        JSON.stringify(url.searchParams.get("batch") === "1" ? rows : rows[0]),
        { headers: { "content-type": "application/json" } }
      );
    }
  );
  const fallback = httpBatchLink<AppRouter>({
    url: "http://hq.test/api/trpc",
    transformer: superjson,
    fetch: fetcher,
  });
  const client = createTRPCClient<AppRouter>({
    links: [
      hqReadIsolationLink(fallback, {
        url: "http://hq.test/api/trpc",
        fetch: fetcher,
        timeoutMs,
      }),
    ],
  });
  return { client, calls, release, fetcher };
}

describe("independent bounded HQ read transport", () => {
  it("settles current auth while a report in the same render is held", async () => {
    const t = setup();
    const report = t.client.managementHq.report.query({ year: 2026 });
    const auth = t.client.auth.me.query();
    const winner = await Promise.race([
      auth.then(() => "auth"),
      pause(50).then(() => "blocked"),
    ]);
    t.release();
    await Promise.all([report, auth]);
    expect(winner).toBe("auth");
    expect(t.calls.every(paths => paths.length === 1)).toBe(true);
  });
  it("settles an independent Portal summary while another HQ report is held", async () => {
    const t = setup();
    const report = t.client.managementHq.report.query({ year: 2026 });
    const section = t.client.managementHq.portalOverview.query({
      year: 2026,
      section: "membership",
    });
    const winner = await Promise.race([
      section.then(() => "section"),
      pause(50).then(() => "blocked"),
    ]);
    t.release();
    await Promise.all([report, section]);
    expect(winner).toBe("section");
  });
  it("leaves a HQ mutation on its existing batch transport", async () => {
    const t = setup();
    await t.client.managementHq.startRegularUpdates.mutate({});
    expect(t.calls).toEqual([["managementHq.startRegularUpdates"]]);
    const init = t.fetcher.mock.calls[0][1]!;
    expect(init.method).toBe("POST");
    expect(String(t.fetcher.mock.calls[0][0])).toContain("batch=1");
  });
  it("keeps unrelated read operations on the supplied fallback link", async () => {
    const t = setup();
    await t.client.system.health.query({ timestamp: 1 });
    expect(String(t.fetcher.mock.calls[0][0])).toContain("batch=1");
  });
  it("includes session credentials on an isolated auth read", async () => {
    const t = setup();
    await t.client.auth.me.query();
    expect(t.fetcher.mock.calls[0][1]?.credentials).toBe("include");
    expect(String(t.fetcher.mock.calls[0][0])).not.toContain("batch=1");
  });
  it("retains superjson serialization on independent reads", async () => {
    const t = setup();
    const result = await t.client.auth.me.query();
    expect(result).toEqual({ path: "auth.me" });
  });
  it("bounds a hung read without retries or a fallback request", async () => {
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Promise<Response>(() => {})
    );
    const client = createTRPCClient<AppRouter>({
      links: [
        hqReadIsolationLink(
          httpBatchLink({
            url: "http://hq.test/api/trpc",
            transformer: superjson,
            fetch: fetcher,
          }),
          { url: "http://hq.test/api/trpc", fetch: fetcher, timeoutMs: 15 }
        ),
      ],
    });
    const result = await Promise.race([
      client.auth.me.query().then(
        () => "success",
        error => error.message
      ),
      pause(100).then(() => "unbounded"),
    ]);
    expect(result).not.toBe("unbounded");
    expect(result).not.toBe("success");
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
  it("sanitizes a non-JSON gateway response on the nonbatch route", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("PRIVATE GATEWAY DETAILS", {
          status: 502,
          headers: { "content-type": "text/plain" },
        })
    );
    const client = createTRPCClient<AppRouter>({
      links: [
        hqReadIsolationLink(
          httpBatchLink({
            url: "http://hq.test/api/trpc",
            transformer: superjson,
            fetch: fetcher,
          }),
          { url: "http://hq.test/api/trpc", fetch: fetcher, timeoutMs: 100 }
        ),
      ],
    });
    await expect(client.auth.me.query()).rejects.toThrow(
      "temporarily unavailable"
    );
  });
  it.each([
    ["query", "auth.me", true],
    ["query", "managementHq.status", true],
    ["query", "managementHq.portalOverview", true],
    ["query", "managementHq.report", true],
    ["mutation", "managementHq.startRegularUpdates", false],
    ["mutation", "auth.logout", false],
    ["query", "bookings.list", false],
    ["subscription", "managementHq.status", false],
  ])("routes only %s %s independently", (type, path, expected) => {
    expect(isIndependentHqRead({ type, path })).toBe(expected);
  });
});

describe("isolated read failure boundaries", () => {
  function clientWith(fetcher: typeof fetch, timeoutMs = 30) {
    return createTRPCClient<AppRouter>({
      links: [
        hqReadIsolationLink(
          httpBatchLink({
            url: "http://hq.test/api/trpc",
            transformer: superjson,
            fetch: fetcher,
          }),
          { url: "http://hq.test/api/trpc", fetch: fetcher, timeoutMs }
        ),
      ],
    });
  }
  it("retains the deadline after headers arrive when the body never finishes", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(new ReadableStream(), {
          headers: { "content-type": "application/json" },
        })
    );
    const result = await Promise.race([
      clientWith(fetcher, 10)
        .auth.me.query()
        .then(
          () => "success",
          () => "bounded"
        ),
      pause(100).then(() => "unbounded"),
    ]);
    expect(result).toBe("bounded");
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("preserves a real server authority denial rather than treating it as available", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: superjson.serialize({
              message: "Access denied",
              code: -32003,
              data: { code: "FORBIDDEN", httpStatus: 403 },
            }),
          }),
          { status: 403, headers: { "content-type": "application/json" } }
        )
    );
    await expect(
      clientWith(fetcher).managementHq.status.query()
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  });
  it("forwards caller cancellation to the underlying read without retry", async () => {
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Promise<Response>(() => {})
    );
    const controller = new AbortController();
    const result = clientWith(fetcher, 200).auth.me.query(undefined, {
      signal: controller.signal,
    });
    await pause(5);
    controller.abort();
    await expect(result).rejects.toBeDefined();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});
