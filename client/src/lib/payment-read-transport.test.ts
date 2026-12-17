import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTRPCClient,
  createTRPCUntypedClient,
  httpBatchLink,
  TRPCClientError,
  type TRPCLink,
} from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { QueryClient } from "@tanstack/react-query";
import superjson from "superjson";
import type { AppRouter } from "../../../server/routers";
import { hqReadIsolationLink } from "./hq-read-transport";
import {
  isIndependentPaymentRead,
  paymentReadIsolationLink,
  type PaymentReadTransportOptions,
} from "./payment-read-transport";

const URL_BASE = "http://payment.test/api/trpc";
const READ_PATHS = [
  "membershipPayments.overview",
  "membershipPayments.listIssues",
  "membershipPayments.accountDetail",
  "membershipPayments.followupQueue",
  "membershipPayments.followupDetail",
  "membershipPayments.followupSummaries",
  "membershipPayments.followupOwners",
  "membershipPayments.followupDigestStatus",
  "membershipPayments.enforcementStatus",
  "membershipPayments.catchupReview",
];
const value = (data: unknown) => ({
  result: { data: superjson.serialize(data) },
});
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "x-payment-test": "retained",
    },
  });
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function pathOf(input: RequestInfo | URL) {
  return new URL(String(input)).pathname.split("/api/trpc/")[1];
}
function clientWith(
  fetcher: typeof fetch,
  options: Partial<PaymentReadTransportOptions> = {}
) {
  const link = paymentReadIsolationLink(
    hqReadIsolationLink(
      httpBatchLink<AppRouter>({
        url: URL_BASE,
        transformer: superjson,
        fetch: fetcher,
      }),
      { url: URL_BASE, fetch: fetcher }
    ),
    { url: URL_BASE, fetch: fetcher, ...options }
  );
  return {
    client: createTRPCClient<AppRouter>({ links: [link] }),
    untyped: createTRPCUntypedClient<AppRouter>({ links: [link] }),
  };
}
function echoFetch() {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = new URL(String(input));
    const paths = pathOf(input).split(",");
    const rows = paths.map(path => value({ path }));
    return json(url.searchParams.has("batch") ? rows : rows[0]);
  });
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("exact stored-payment read allowlist", () => {
  it.each(READ_PATHS)("isolates query %s but no other operation type", path => {
    expect(isIndependentPaymentRead({ type: "query", path })).toBe(true);
    expect(isIndependentPaymentRead({ type: "mutation", path })).toBe(false);
    expect(isIndependentPaymentRead({ type: "subscription", path })).toBe(
      false
    );
  });

  it.each([
    "membershipPayments.overviewExtra",
    "membershipPayments.followupQueue.refresh",
    "membershipPayments.followupQueue,auth.me",
    "membershipPayments.followupSummariesExtra",
    "membershipPayments.followupSummaries.refresh",
    "membershipPayments.enforcementStatusExtra",
    "membershipPayments.enforcementStatus.refresh",
    "membershipPayments.catchupReviewExtra",
    "membershipPayments.catchupReview,auth.me",
    "membershipPayments.refreshFromProvider",
    "membershipPayments.saveFollowup",
    "membershipPayments.setFollowupDigest",
    "membershipPayments.setAutomation",
    "membershipPayments.runScheduledDigest",
    "membershipPayments.futureRead",
    "auth.me",
    "managementHq.report",
    "system.health",
  ])("does not isolate similarly named or non-allowlisted query %s", path => {
    expect(isIndependentPaymentRead({ type: "query", path })).toBe(false);
  });

  it("passes every non-allowlisted operation object unchanged to its fallback", async () => {
    const seen: unknown[] = [];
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
        paymentReadIsolationLink(fallback, { url: URL_BASE, fetch: fetcher }),
      ],
    });
    const input = { privateField: "synthetic-input", nested: { keep: true } };
    const context = { marker: "unchanged" };
    const signal = new AbortController().signal;
    const paths = ["membershipPayments.futureRead", "system.health"];
    for (const path of paths)
      await client.query(path, input, { context, signal });
    for (const path of [
      ...READ_PATHS,
      "membershipPayments.refreshFromProvider",
      "membershipPayments.setFollowupDigest",
      "membershipPayments.setAutomation",
      "membershipPayments.saveFollowup",
    ])
      await client.mutation(path, input, { context, signal });
    const sub = client.subscription("membershipPayments.followupQueue", input, {
      context,
      signal,
    });
    sub.unsubscribe();
    expect(fetcher).not.toHaveBeenCalled();
    expect(seen).toHaveLength(READ_PATHS.length + 7);
    for (const op of seen) {
      expect(op).toMatchObject({ input, context, signal });
      expect((op as { input: unknown }).input).toBe(input);
      expect((op as { context: unknown }).context).toBe(context);
      expect((op as { signal: unknown }).signal).toBe(signal);
    }
  });
});

describe("real tRPC 11 payment transport", () => {
  it.each(["fetch", "body"])(
    "keeps financial reads independent of stalled inline summaries at %s, with one bounded GET",
    async stage => {
      vi.useFakeTimers();
      const held = deferred<Response>();
      let body: ReadableStreamDefaultController<Uint8Array> | undefined;
      const fetcher = vi.fn(async (input: RequestInfo | URL) => {
        if (pathOf(input) === "membershipPayments.followupSummaries")
          return stage === "fetch"
            ? held.promise
            : new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    body = controller;
                  },
                }),
                { headers: { "content-type": "application/json" } }
              );
        return json(value({ path: pathOf(input) }));
      });
      const { client } = clientWith(fetcher, { timeoutMs: 30_000 });
      const summaries = client.membershipPayments.followupSummaries
        .query({ userIds: [101, 202] })
        .catch(error => error);
      await expect(
        client.membershipPayments.listIssues.query({ filter: "dd" })
      ).resolves.toEqual({ path: "membershipPayments.listIssues" });
      await expect(
        client.membershipPayments.overview.query({})
      ).resolves.toEqual({ path: "membershipPayments.overview" });
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await summaries).message).toContain("took too long");
      const calls = fetcher.mock.calls.filter(
        ([input]) => pathOf(input) === "membershipPayments.followupSummaries"
      );
      expect(calls).toHaveLength(1);
      const url = new URL(String(calls[0][0]));
      expect(url.searchParams.has("batch")).toBe(false);
      expect(
        superjson.deserialize(JSON.parse(url.searchParams.get("input")!))
      ).toEqual({ userIds: [101, 202] });
      expect(fetcher).toHaveBeenCalledTimes(3);
      if (stage === "fetch") held.resolve(json(value({ items: [] })));
      else body?.close();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it("resolves all six other stored reads, auth and unrelated reads while the queue hangs", async () => {
    const held = deferred<Response>();
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (pathOf(input) === "membershipPayments.followupQueue")
          return held.promise;
        const paths = pathOf(input).split(",");
        const rows = paths.map(path => value({ path }));
        return json(
          new URL(String(input)).searchParams.has("batch") ? rows : rows[0]
        );
      }
    );
    const { client } = clientWith(fetcher, { timeoutMs: 1_000 });
    const queue = client.membershipPayments.followupQueue.query({});
    const others = Promise.all([
      client.membershipPayments.overview.query({}),
      client.membershipPayments.listIssues.query({}),
      client.membershipPayments.accountDetail.query({ userId: 7 }),
      client.membershipPayments.followupDetail.query({ userId: 7 }),
      client.membershipPayments.followupSummaries.query({ userIds: [7] }),
      client.membershipPayments.followupOwners.query(),
      client.membershipPayments.followupDigestStatus.query(),
      client.membershipPayments.enforcementStatus.query(),
      client.membershipPayments.catchupReview.query(),
      client.auth.me.query(),
      client.system.health.query({ timestamp: 1 }),
    ]);
    const winner = await Promise.race([
      others.then(() => "independent"),
      pause(100).then(() => "blocked"),
    ]);
    held.resolve(json(value({ path: "membershipPayments.followupQueue" })));
    await Promise.all([queue, others]);
    expect(winner).toBe("independent");
    for (const path of READ_PATHS) {
      const calls = fetcher.mock.calls.filter(
        ([input]) => pathOf(input) === path
      );
      expect(calls).toHaveLength(1);
      expect(String(calls[0][0])).not.toContain("batch=1");
    }
    expect(fetcher).toHaveBeenCalledTimes(READ_PATHS.length + 2);
  });

  it.each([
    "membershipPayments.enforcementStatus",
    "membershipPayments.catchupReview",
  ])(
    "keeps no-input query %s independent of a stalled unrelated batch",
    async path => {
      vi.useFakeTimers();
      const held = deferred<Response>();
      const fetcher = vi.fn(
        async (input: RequestInfo | URL, _init?: RequestInit) =>
          pathOf(input) === "membershipPayments.futureRead"
            ? held.promise
            : json(value({ path }))
      );
      const { untyped } = clientWith(fetcher);
      const unrelated = untyped.query("membershipPayments.futureRead");
      await vi.advanceTimersByTimeAsync(0);
      await expect(untyped.query(path)).resolves.toEqual({ path });
      expect(fetcher).toHaveBeenCalledTimes(2);
      const isolated = fetcher.mock.calls.filter(
        ([input]) => pathOf(input) === path
      );
      expect(isolated).toHaveLength(1);
      const [input, init] = isolated[0];
      const url = new URL(String(input));
      expect(url.searchParams.has("batch")).toBe(false);
      expect(
        superjson.deserialize(JSON.parse(url.searchParams.get("input")!))
      ).toBeUndefined();
      expect(init?.method).toBe("GET");
      expect(init?.body).toBeUndefined();
      expect(init?.credentials).toBe("include");
      expect(String(fetcher.mock.calls[0][0])).toContain("batch=1");
      held.resolve(json([value({ path: "membershipPayments.futureRead" })]));
      await expect(unrelated).resolves.toEqual({
        path: "membershipPayments.futureRead",
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it("preserves GET input, configured headers, credentials, superjson and response metadata", async () => {
    const input = {
      search: "synthetic-only",
      nested: { date: new Date("2026-12-04T12:00:00Z") },
      page: 2,
    };
    const output = {
      readAt: new Date("2026-12-04T13:00:00Z"),
      optional: undefined,
      amount: BigInt(123),
    };
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        json(value(output))
    );
    const headers = vi.fn(({ op }) => ({
      "x-test-csrf": "synthetic-token",
      "x-route": op.path,
    }));
    const { untyped } = clientWith(fetcher, { headers });
    await expect(
      untyped.query("membershipPayments.listIssues", input)
    ).resolves.toEqual(output);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0];
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe("/api/trpc/membershipPayments.listIssues");
    expect(parsed.searchParams.has("batch")).toBe(false);
    expect(
      superjson.deserialize(JSON.parse(parsed.searchParams.get("input")!))
    ).toEqual(input);
    expect(init?.method).toBe("GET");
    expect(init?.body).toBeUndefined();
    expect(init?.credentials).toBe("include");
    expect(new Headers(init?.headers).get("x-test-csrf")).toBe(
      "synthetic-token"
    );
    expect(new Headers(init?.headers).get("x-route")).toBe(
      "membershipPayments.listIssues"
    );
    expect(headers).toHaveBeenCalledOnce();
    expect(headers.mock.calls[0][0].op.input).toBe(input);
  });

  it("preserves server authorization errors as typed errors with their status and response headers", async () => {
    const fetcher = vi.fn(async () =>
      json(
        {
          error: superjson.serialize({
            message: "Access denied",
            code: -32003,
            data: { code: "FORBIDDEN", httpStatus: 403 },
          }),
        },
        403
      )
    );
    const error = await clientWith(fetcher)
      .client.membershipPayments.overview.query({})
      .catch(error => error);
    expect(error).toBeInstanceOf(TRPCClientError);
    expect(error.message).toBe("Access denied");
    expect(error.data).toEqual({ code: "FORBIDDEN", httpStatus: 403 });
    expect(error.meta.response.status).toBe(403);
    expect(error.meta.response.headers.get("x-payment-test")).toBe("retained");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("retains real batching for unrelated reads and mutations and retains independent HQ reads", async () => {
    const fetcher = echoFetch();
    const { client, untyped } = clientWith(fetcher);
    await Promise.all([
      untyped.query("system.health", { timestamp: 1 }),
      untyped.query("membershipPayments.futureRead", {}),
    ]);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0][0])).toContain("batch=1");
    expect(pathOf(fetcher.mock.calls[0][0])).toBe(
      "system.health,membershipPayments.futureRead"
    );
    await client.membershipPayments.refreshFromProvider.mutate({});
    const mutation = fetcher.mock.calls[1];
    expect(String(mutation[0])).toContain("batch=1");
    expect(mutation[1]?.method).toBe("POST");
    expect(JSON.parse(String(mutation[1]?.body))).toEqual({
      "0": superjson.serialize({}),
    });
    await client.auth.me.query();
    await client.managementHq.status.query();
    expect(String(fetcher.mock.calls[2][0])).not.toContain("batch=1");
    expect(String(fetcher.mock.calls[3][0])).not.toContain("batch=1");
    expect(fetcher.mock.calls[2][1]?.credentials).toBe("include");
    expect(fetcher.mock.calls[3][1]?.credentials).toBe("include");
  });
});

describe("bounded payment fetch and response-body lifetime", () => {
  it("uses the production 30-second deadline and lets the existing retry:false query reach error", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Promise<Response>(() => {})
    );
    const { client } = clientWith(fetcher);
    const queryClient = new QueryClient();
    const key = ["payment-timeout"];
    const result = queryClient
      .fetchQuery({
        queryKey: key,
        queryFn: () => client.membershipPayments.overview.query({}),
        retry: false,
        gcTime: Infinity,
      })
      .catch(error => error);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(queryClient.getQueryState(key)?.status).toBe("pending");
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe("fetching");
    await vi.advanceTimersByTimeAsync(1);
    const error = await result;
    expect(error).toBeInstanceOf(TRPCClientError);
    expect(error.message).toBe(
      "This payment records read took too long. Please retry."
    );
    expect(queryClient.getQueryState(key)?.status).toBe("error");
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe("idle");
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    queryClient.clear();
  });

  it("retains the deadline after headers when the response body stalls", async () => {
    vi.useFakeTimers();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
            },
          }),
          { headers: { "content-type": "application/json" } }
        )
    );
    const { client } = clientWith(fetcher, { timeoutMs: 50 });
    const settled = vi.fn();
    const result = client.membershipPayments.followupQueue
      .query({})
      .then(settled, error => {
        settled(error);
        return error;
      });
    await vi.advanceTimersByTimeAsync(50);
    expect((await result).message).toContain("took too long");
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    // A fake/non-cooperative body can finish late; it must not change settlement.
    stream.enqueue(
      new TextEncoder().encode(JSON.stringify(value({ late: true })))
    );
    stream.close();
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["late success", "late rejection"])(
    "ignores %s after a fetch timeout, with one request and no retry",
    async late => {
      vi.useFakeTimers();
      const held = deferred<Response>();
      const cancelBody = vi.fn();
      const fetcher = vi.fn(
        (_input: RequestInfo | URL, _init?: RequestInit) => held.promise
      );
      const { client } = clientWith(fetcher, { timeoutMs: 20 });
      const signal = new AbortController().signal;
      const remove = vi.spyOn(signal, "removeEventListener");
      const settled = vi.fn();
      const result = client.membershipPayments.overview
        .query({}, { signal })
        .then(settled, error => {
          settled(error);
          return error;
        });
      await vi.advanceTimersByTimeAsync(20);
      expect((await result).message).toContain("took too long");
      if (late === "late success")
        held.resolve(new Response(new ReadableStream({ cancel: cancelBody })));
      else held.reject(new Error("PRIVATE synthetic network detail"));
      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledOnce();
      expect(remove).toHaveBeenCalledOnce();
      if (late === "late success") expect(cancelBody).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each(["fetch", "body"])(
    "forwards caller abort during %s and removes timer/listener without retry",
    async stage => {
      vi.useFakeTimers();
      const held = deferred<Response>();
      let body!: ReadableStreamDefaultController<Uint8Array>;
      const fetcher = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
        stage === "fetch"
          ? held.promise
          : Promise.resolve(
              new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    body = controller;
                  },
                }),
                { headers: { "content-type": "application/json" } }
              )
            )
      );
      const { client } = clientWith(fetcher, { timeoutMs: 1_000 });
      const controller = new AbortController();
      const add = vi.spyOn(controller.signal, "addEventListener");
      const remove = vi.spyOn(controller.signal, "removeEventListener");
      const result = client.membershipPayments.followupQueue
        .query({}, { signal: controller.signal })
        .catch(error => error);
      await vi.advanceTimersByTimeAsync(0);
      controller.abort("PRIVATE caller abort reason");
      const error = await result;
      expect(error).toBeInstanceOf(TRPCClientError);
      expect(error.message).toBe("This payment records read was cancelled.");
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(add).toHaveBeenCalledWith("abort", expect.any(Function), {
        once: true,
      });
      expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0][1]);
      expect(vi.getTimerCount()).toBe(0);
      if (stage === "fetch") held.resolve(json(value({ late: true })));
      else body.close();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it("does not fetch for an already aborted caller", async () => {
    vi.useFakeTimers();
    const fetcher = echoFetch();
    const controller = new AbortController();
    controller.abort();
    await expect(
      clientWith(fetcher).client.membershipPayments.overview.query(
        {},
        { signal: controller.signal }
      )
    ).rejects.toBeInstanceOf(TRPCClientError);
    expect(fetcher).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["success", "network failure", "non-json", "malformed-json"])(
    "cleans up listeners and timers on %s, never exposing transport details",
    async mode => {
      vi.useFakeTimers();
      const PRIVATE =
        "PRIVATE https://payment.test/?input=synthetic@example.test";
      const fetcher = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) => {
          if (mode === "network failure") throw new Error(PRIVATE);
          if (mode === "non-json")
            return new Response(PRIVATE, {
              status: 502,
              headers: { "content-type": "text/plain" },
            });
          if (mode === "malformed-json")
            return new Response(PRIVATE, {
              headers: { "content-type": "application/json" },
            });
          return json(value({ ok: true }));
        }
      );
      const controller = new AbortController();
      const add = vi.spyOn(controller.signal, "addEventListener");
      const remove = vi.spyOn(controller.signal, "removeEventListener");
      const result = await clientWith(fetcher)
        .client.membershipPayments.overview.query(
          {},
          { signal: controller.signal }
        )
        .catch(error => error);
      expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0][1]);
      expect(vi.getTimerCount()).toBe(0);
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
      if (mode !== "success") {
        expect(result).toBeInstanceOf(TRPCClientError);
        expect(result.message).toBe(
          "Payment records are temporarily unavailable. Please retry."
        );
        expect(result.cause.message).toBe(result.message);
        expect(JSON.stringify(result)).not.toContain(PRIVATE);
      }
      controller.abort();
      await vi.advanceTimersByTimeAsync(30_001);
      expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
      expect(fetcher).toHaveBeenCalledOnce();
    }
  );

  it("does not deadline, cancel or retry mutations and other reads even if they outlast the payment deadline", async () => {
    vi.useFakeTimers();
    const held = deferred<void>();
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        await held.promise;
        return json(
          pathOf(input)
            .split(",")
            .map(path => value({ path }))
        );
      }
    );
    const { untyped } = clientWith(fetcher, { timeoutMs: 20 });
    const controller = new AbortController();
    const paths = [
      "membershipPayments.refreshFromProvider",
      "membershipPayments.setFollowupDigest",
      "membershipPayments.setAutomation",
      "membershipPayments.saveFollowup",
    ];
    const settled = vi.fn();
    const mutations = paths.map(path =>
      untyped
        .mutation(path, { synthetic: true }, { signal: controller.signal })
        .then(settled)
    );
    const other = untyped
      .query(
        "membershipPayments.futureRead",
        { synthetic: true },
        { signal: controller.signal }
      )
      .then(settled);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(settled).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(2); // Existing query and mutation batches.
    for (const [url, init] of fetcher.mock.calls) {
      expect(String(url)).toContain("batch=1");
      expect(init?.signal?.aborted).toBe(false);
    }
    expect(vi.getTimerCount()).toBe(0);
    held.resolve();
    await Promise.all([...mutations, other]);
    expect(settled).toHaveBeenCalledTimes(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
