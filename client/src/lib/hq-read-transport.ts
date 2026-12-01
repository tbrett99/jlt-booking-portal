import { httpLink, splitLink, type TRPCLink } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../../../server/routers";

export interface HqReadTransportOptions {
  url: string;
  fetch?: typeof globalThis.fetch;
  /** Test seam; production uses fixed limits based only on the read path. */
  timeoutMs?: number;
}
export function isIndependentHqRead(op: {
  type: string;
  path: string;
}): boolean {
  return (
    op.type === "query" &&
    (op.path === "auth.me" || op.path.startsWith("managementHq."))
  );
}
/** Independent reads must settle independently: a slow financial or Academy
 * report must not hold the current-account check or other overview sections.
 * Mutations retain their existing transport and actual-settlement ownership.
 */
export function hqReadIsolationLink(
  fallback: TRPCLink<AppRouter>,
  options: HqReadTransportOptions
): TRPCLink<AppRouter> {
  const fetcher =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return splitLink({
    condition: isIndependentHqRead,
    true: httpLink({
      url: options.url,
      transformer: superjson,
      async fetch(input, init) {
        const path = String(input).split("?")[0].split("/").pop();
        const timeout =
          options.timeoutMs ??
          (path === "auth.me"
            ? 15_000
            : path === "managementHq.report"
              ? 120_000
              : 45_000);
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let abort: (() => void) | undefined;
        const stopped = new Promise<never>((_resolve, reject) => {
          abort = () => {
            controller.abort();
            reject(new Error("This reporting read was cancelled."));
          };
          if (init?.signal?.aborted) abort();
          else init?.signal?.addEventListener("abort", abort, { once: true });
          timer = setTimeout(() => {
            controller.abort();
            reject(
              new Error("This reporting read took too long. Please retry.")
            );
          }, timeout);
        });
        try {
          return await Promise.race([
            stopped,
            (async () => {
              if (controller.signal.aborted)
                throw new Error("This reporting read was cancelled.");
              const response = await fetcher(input, {
                ...(init ?? {}),
                credentials: "include",
                signal: controller.signal,
              });
              // Keep the deadline through body consumption, not just response headers.
              const body = await response.arrayBuffer();
              if (
                !(response.headers.get("content-type") ?? "").includes(
                  "application/json"
                )
              ) {
                throw new Error(
                  "Reporting is temporarily unavailable. Please retry."
                );
              }
              return new Response(body, {
                status: response.status,
                statusText: response.statusText,
                headers: response.headers,
              });
            })(),
          ]);
        } finally {
          clearTimeout(timer);
          if (abort) init?.signal?.removeEventListener("abort", abort);
        }
      },
    }),
    false: fallback,
  });
}
