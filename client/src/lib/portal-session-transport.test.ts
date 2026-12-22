import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTRPCClient,
  createTRPCUntypedClient,
  httpBatchLink,
  TRPCClientError,
  type TRPCLink,
} from "@trpc/client";
import { observable } from "@trpc/server/observable";
import superjson from "superjson";
import type { AppRouter } from "../../../server/routers";
import { hqReadIsolationLink } from "./hq-read-transport";
import { paymentReadIsolationLink } from "./payment-read-transport";
import {
  isIndependentPortalSessionOperation,
  portalSessionIsolationLink,
} from "./portal-session-transport";

const URL_BASE = "http://session.test/api/trpc";
const value = (data: unknown) => ({
  result: { data: superjson.serialize(data) },
});
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "x-session-test": "retained",
    },
  });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}
function pathOf(input: RequestInfo | URL) {
  return new URL(String(input)).pathname.split("/api/trpc/")[1];
}
function clientWith(fetcher?: typeof fetch) {
  // Same composition as main.tsx; the supplied general batch remains intact.
  const fallback = paymentReadIsolationLink(
    hqReadIsolationLink(
      httpBatchLink<AppRouter>({
        url: URL_BASE,
        transformer: superjson,
        fetch: fetcher,
      }),
      { url: URL_BASE, fetch: fetcher }
    ),
    { url: URL_BASE, fetch: fetcher }
  );
  const link = portalSessionIsolationLink(fallback, {
    url: URL_BASE,
    fetch: fetcher,
  });
  return {
    client: createTRPCClient<AppRouter>({ links: [link] }),
    untyped: createTRPCUntypedClient<AppRouter>({ links: [link] }),
  };
}
function echoFetch(output?: unknown) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = new URL(String(input));
    const rows = pathOf(input)
      .split(",")
      .map(path => value(output ?? { path }));
    return json(url.searchParams.has("batch") ? rows : rows[0]);
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected network in session transport test");
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("exact session operation allowlist", () => {
  it.each([
    ["query", "portalSession.status", true],
    ["mutation", "portalSession.activity", true],
    ["mutation", "portalSession.status", false],
    ["query", "portalSession.activity", false],
    ["subscription", "portalSession.status", false],
    ["subscription", "portalSession.activity", false],
    ["query", "portalSession.statusExtra", false],
    ["query", "portalSession.status.refresh", false],
    ["query", "portalSession.status,auth.me", false],
    ["mutation", "portalSession.activityExtra", false],
    ["mutation", "portalSession.activity.refresh", false],
    ["query", "portalSession.futureRead", false],
    ["mutation", "portalSession.futureWrite", false],
    ["query", "auth.me", false],
    ["query", "managementHq.status", false],
    ["mutation", "membershipPayments.refreshFromProvider", false],
    ["mutation", "auth.loginWithPassword", false],
    ["mutation", "auth.logout", false],
    ["mutation", "users.stopImpersonating", false],
  ])("routes only %s %s independently", (type, path, expected) => {
    expect(isIndependentPortalSessionOperation({ type, path })).toBe(expected);
  });

  it("passes nonallowlisted operation input/context/signal unchanged to the supplied fallback", async () => {
    const seen: any[] = [];
    const fallback: TRPCLink<AppRouter> =
      () =>
      ({ op }) =>
        observable(observer => {
          seen.push(op);
          observer.next({ result: { data: { ok: true } } });
          observer.complete();
        });
    const fetcher = vi.fn();
    const client = createTRPCUntypedClient<AppRouter>({
      links: [
        portalSessionIsolationLink(fallback, { url: URL_BASE, fetch: fetcher }),
      ],
    });
    const input = { synthetic: true, nested: { keep: true } };
    const context = { marker: "unchanged" };
    const signal = new AbortController().signal;
    for (const path of [
      "auth.me",
      "portalSession.activity",
      "portalSession.futureRead",
    ])
      await client.query(path, input, { context, signal });
    for (const path of [
      "portalSession.status",
      "portalSession.futureWrite",
      "auth.logout",
      "auth.loginWithPassword",
      "mfa.verifyLogin",
      "users.stopImpersonating",
      "membershipPayments.refreshFromProvider",
      "membershipPayments.saveFollowup",
    ])
      await client.mutation(path, input, { context, signal });
    const sub = client.subscription("portalSession.status", input, {
      context,
      signal,
    });
    sub.unsubscribe();
    expect(fetcher).not.toHaveBeenCalled();
    expect(seen).toHaveLength(12);
    for (const op of seen) {
      expect(op.input).toBe(input);
      expect(op.context).toBe(context);
      expect(op.signal).toBe(signal);
    }
  });
});

describe("real tRPC session transport", () => {
  it.each(["fetch", "body"])(
    "finishes status and activity while unrelated query and mutation batches are held at %s",
    async stage => {
      const held = deferred<void>();
      const streams: {
        controller: ReadableStreamDefaultController<Uint8Array>;
        data: unknown;
      }[] = [];
      const fetcher = vi.fn(
        async (input: RequestInfo | URL, _init?: RequestInit) => {
          const url = new URL(String(input));
          const rows = pathOf(input)
            .split(",")
            .map(path => value({ path }));
          const data = url.searchParams.has("batch") ? rows : rows[0];
          if (url.searchParams.has("batch")) {
            if (stage === "fetch") await held.promise;
            else
              return new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    streams.push({ controller, data });
                  },
                }),
                { headers: { "content-type": "application/json" } }
              );
          }
          return json(data);
        }
      );
      const { client, untyped } = clientWith(fetcher);
      const settled = vi.fn();
      const unrelated = [
        untyped.query("system.health", { timestamp: 1 }).then(settled),
        untyped.query("portalSession.futureRead", {}).then(settled),
        untyped
          .mutation("membershipPayments.refreshFromProvider", {})
          .then(settled),
        untyped.mutation("auth.logout").then(settled),
      ];
      // Start both original batches; neither has settled or been cancelled.
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).toHaveBeenCalledTimes(2);
      try {
        await expect(client.portalSession.status.query()).resolves.toEqual({
          path: "portalSession.status",
        });
        await expect(client.portalSession.activity.mutate()).resolves.toEqual({
          path: "portalSession.activity",
        });
        expect(settled).not.toHaveBeenCalled();
        expect(fetcher).toHaveBeenCalledTimes(4);
        for (const [input, init] of fetcher.mock.calls.slice(2)) {
          expect(new URL(String(input)).searchParams.has("batch")).toBe(false);
          expect(init?.credentials).toBe("include");
        }
        for (const [, init] of fetcher.mock.calls.slice(0, 2))
          expect(init?.signal?.aborted).toBe(false);
      } finally {
        held.resolve();
        for (const { controller, data } of streams) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify(data)));
          controller.close();
        }
        await Promise.all(unrelated);
      }
      expect(settled).toHaveBeenCalledTimes(4);
      expect(fetcher).toHaveBeenCalledTimes(4);
    }
  );

  it("keeps status and activity independent of each other", async () => {
    const held = deferred<Response>();
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) =>
        pathOf(input) === "portalSession.activity"
          ? held.promise
          : json(value({ ok: true }))
    );
    const { client } = clientWith(fetcher);
    const settled = vi.fn();
    const activity = client.portalSession.activity.mutate().then(settled);
    try {
      await expect(client.portalSession.status.query()).resolves.toEqual({
        ok: true,
      });
      expect(settled).not.toHaveBeenCalled();
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      held.resolve(json(value({ ok: true })));
      await activity;
    }
  });

  it.each(["query", "mutation"])(
    "preserves %s input/output superjson, credentials and method",
    async type => {
      const input = {
        date: new Date("2026-12-22T10:00:00Z"),
        missing: undefined,
        amount: BigInt(7),
      };
      const output = {
        serverNow: new Date("2026-12-22T11:00:00Z"),
        missing: undefined,
        amount: BigInt(8),
      };
      const fetcher = echoFetch(output);
      const { untyped } = clientWith(fetcher);
      const path =
        type === "query" ? "portalSession.status" : "portalSession.activity";
      const result =
        type === "query"
          ? untyped.query(path, input)
          : untyped.mutation(path, input);
      await expect(result).resolves.toEqual(output);
      expect(fetcher).toHaveBeenCalledOnce();
      const [request, init] = fetcher.mock.calls[0];
      const url = new URL(String(request));
      expect(url.pathname).toBe(`/api/trpc/${path}`);
      expect(url.searchParams.has("batch")).toBe(false);
      expect(init?.credentials).toBe("include");
      expect(init?.method).toBe(type === "query" ? "GET" : "POST");
      const payload =
        type === "query" ? url.searchParams.get("input")! : String(init?.body);
      expect(superjson.deserialize(JSON.parse(payload))).toEqual(input);
      if (type === "query") expect(init?.body).toBeUndefined();
      else
        expect(new Headers(init?.headers).get("content-type")).toBe(
          "application/json"
        );
    }
  );

  it("uses global fetch with credentials when no test fetch is configured", async () => {
    const fetcher = echoFetch();
    vi.stubGlobal("fetch", fetcher);
    await clientWith().client.portalSession.status.query();
    await clientWith().client.portalSession.activity.mutate();
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [, init] of fetcher.mock.calls)
      expect(init?.credentials).toBe("include");
  });

  it("preserves existing query/write batching and HQ/payment read isolation", async () => {
    const fetcher = echoFetch();
    const { client, untyped } = clientWith(fetcher);
    const queryPaths = [
      "system.health",
      "portalSession.futureRead",
      "portalSession.activity",
      "portalSession.statusExtra",
    ];
    const queries = queryPaths.map(path =>
      untyped.query(path, { marker: path })
    );
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(queries);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(pathOf(fetcher.mock.calls[0][0])).toBe(queryPaths.join(","));
    expect(String(fetcher.mock.calls[0][0])).toContain("batch=1");
    const mutationPaths = [
      "portalSession.status",
      "portalSession.futureWrite",
      "portalSession.activityExtra",
      "auth.loginWithPassword",
      "auth.logout",
      "mfa.verifyLogin",
      "users.stopImpersonating",
      "managementHq.startRegularUpdates",
      "membershipPayments.refreshFromProvider",
      "membershipPayments.saveFollowup",
      "membershipPayments.setAutomation",
    ];
    const writes = mutationPaths.map(path =>
      untyped.mutation(path, { marker: path })
    );
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(writes);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [request, init] = fetcher.mock.calls[1];
    expect(pathOf(request)).toBe(mutationPaths.join(","));
    expect(String(request)).toContain("batch=1");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual(
      Object.fromEntries(
        mutationPaths.map((path, i) => [
          String(i),
          superjson.serialize({ marker: path }),
        ])
      )
    );
    await client.auth.me.query();
    await client.managementHq.status.query();
    await client.membershipPayments.enforcementStatus.query();
    expect(fetcher).toHaveBeenCalledTimes(5);
    for (const [request, init] of fetcher.mock.calls.slice(2)) {
      expect(String(request)).not.toContain("batch=1");
      expect(init?.credentials).toBe("include");
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("session transport authority, cancellation and unchanged lifetime", () => {
  it.each([
    ["query", "UNAUTHORIZED", 401, -32001],
    ["mutation", "UNAUTHORIZED", 401, -32001],
    ["query", "FORBIDDEN", 403, -32003],
    ["mutation", "FORBIDDEN", 403, -32003],
  ] as const)(
    "preserves %s server %s denial without retry or fallback",
    async (type, code, httpStatus, numericCode) => {
      const fetcher = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          json(
            {
              error: superjson.serialize({
                message: "Access denied",
                code: numericCode,
                data: { code, httpStatus },
              }),
            },
            httpStatus
          )
      );
      const { client } = clientWith(fetcher);
      const result =
        type === "query"
          ? client.portalSession.status.query()
          : client.portalSession.activity.mutate();
      const error = await result.catch(error => error);
      expect(error).toBeInstanceOf(TRPCClientError);
      expect(error.message).toBe("Access denied");
      expect(error.data).toEqual({ code, httpStatus });
      expect(error.meta.response.status).toBe(httpStatus);
      expect(error.meta.response.headers.get("x-session-test")).toBe(
        "retained"
      );
      await vi.advanceTimersByTimeAsync(120_001);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(String(fetcher.mock.calls[0][0])).not.toContain("batch=1");
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each(["query", "mutation"])(
    "forwards caller %s cancellation with no retry or fallback",
    async type => {
      const started = deferred<void>();
      const fetcher = vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            const abort = () =>
              reject(
                new DOMException("The operation was aborted", "AbortError")
              );
            if (signal?.aborted) abort();
            else signal?.addEventListener("abort", abort, { once: true });
            started.resolve();
          })
      );
      const { client } = clientWith(fetcher);
      const controller = new AbortController();
      const result = (
        type === "query"
          ? client.portalSession.status.query(undefined, {
              signal: controller.signal,
            })
          : client.portalSession.activity.mutate(undefined, {
              signal: controller.signal,
            })
      ).catch(error => error);
      await started.promise;
      controller.abort();
      expect(await result).toBeInstanceOf(TRPCClientError);
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(120_001);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(String(fetcher.mock.calls[0][0])).not.toContain("batch=1");
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each(["query", "mutation"])(
    "does not fetch an already cancelled %s",
    async type => {
      const fetcher = echoFetch();
      const { client } = clientWith(fetcher);
      const controller = new AbortController();
      controller.abort();
      const result =
        type === "query"
          ? client.portalSession.status.query(undefined, {
              signal: controller.signal,
            })
          : client.portalSession.activity.mutate(undefined, {
              signal: controller.signal,
            });
      await expect(result).rejects.toBeInstanceOf(TRPCClientError);
      expect(fetcher).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each(["query", "mutation"])(
    "does not add a timeout or automatic cancellation to a held %s",
    async type => {
      const held = deferred<Response>();
      const fetcher = vi.fn(
        (_input: RequestInfo | URL, _init?: RequestInit) => held.promise
      );
      const { client } = clientWith(fetcher);
      const settled = vi.fn();
      const result = (
        type === "query"
          ? client.portalSession.status.query()
          : client.portalSession.activity.mutate()
      ).then(settled);
      await vi.advanceTimersByTimeAsync(120_001);
      try {
        expect(settled).not.toHaveBeenCalled();
        expect(fetcher).toHaveBeenCalledOnce();
        expect(fetcher.mock.calls[0][1]?.signal?.aborted).not.toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        held.resolve(json(value({ ok: true })));
        await result;
      }
      expect(settled).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledOnce();
    }
  );

  it.each(["query", "mutation"])(
    "surfaces %s network failure once without retry or fallback",
    async type => {
      const fetcher = vi.fn(
        async (
          _input: RequestInfo | URL,
          _init?: RequestInit
        ): Promise<Response> => {
          throw new Error("Synthetic network failure");
        }
      );
      const { client } = clientWith(fetcher);
      const result =
        type === "query"
          ? client.portalSession.status.query()
          : client.portalSession.activity.mutate();
      await expect(result).rejects.toBeInstanceOf(TRPCClientError);
      await vi.advanceTimersByTimeAsync(120_001);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(String(fetcher.mock.calls[0][0])).not.toContain("batch=1");
      expect(vi.getTimerCount()).toBe(0);
    }
  );
});
