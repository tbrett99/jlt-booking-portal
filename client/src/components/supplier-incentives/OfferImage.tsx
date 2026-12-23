import { useLayoutEffect, useRef, useState } from "react";
import { Gift, Hotel, Tags } from "lucide-react";
import {
  isSupplierIncentiveVisible,
  OFFER_TYPE_LABELS,
  supplierIncentiveLondonDate,
  type SupplierIncentive,
} from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { useOfferActor } from "./useOwnedQuery";

const MAX_PREVIEW_BYTES = 512 * 1024;
const MAX_PREVIEW_BASE64 = Math.ceil(MAX_PREVIEW_BYTES / 3) * 4;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

type PreviewJob = {
  owns: () => boolean;
  run: () => Promise<void>;
  started: boolean;
  cancelled: boolean;
};
// Only outstanding work is shared, never image bytes, URLs or query results.
const waiting: PreviewJob[] = [];
let running = 0;
function drain() {
  while (running < 2 && waiting.length) {
    const job = waiting.shift()!;
    if (job.cancelled || !job.owns()) continue;
    job.started = true;
    running++;
    void job
      .run()
      .catch(() => undefined)
      .finally(() => {
        running--;
        drain();
      });
  }
}
function enqueue(owns: PreviewJob["owns"], run: PreviewJob["run"]) {
  const job: PreviewJob = { owns, run, started: false, cancelled: false };
  waiting.push(job);
  drain();
  return job;
}
function cancel(job: PreviewJob | undefined) {
  if (!job) return;
  job.cancelled = true;
  const index = waiting.indexOf(job);
  if (index !== -1) waiting.splice(index, 1);
}

function previewBlob(result: { mimeType: string; base64: string }): Blob {
  if (
    result.mimeType !== "image/webp" ||
    typeof result.base64 !== "string" ||
    !result.base64.length ||
    result.base64.length > MAX_PREVIEW_BASE64 ||
    result.base64.length % 4 !== 0 ||
    /[^A-Za-z0-9+/=]/.test(result.base64)
  )
    throw new Error("Invalid preview");
  const decoded = atob(result.base64);
  if (
    decoded.length < 12 ||
    decoded.length > MAX_PREVIEW_BYTES ||
    btoa(decoded) !== result.base64 ||
    decoded.slice(0, 4) !== "RIFF" ||
    decoded.slice(8, 12) !== "WEBP"
  )
    throw new Error("Invalid preview");
  return new Blob([Uint8Array.from(decoded, char => char.charCodeAt(0))], {
    type: "image/webp",
  });
}

type PreviewState = {
  owner: string;
  status: "loading" | "ready" | "error";
  url?: string;
};

export function OfferImage({
  offer,
  variant = "card",
}: {
  offer: SupplierIncentive;
  variant?: "card" | "detail";
}) {
  const actor = useOfferActor();
  const utils = trpc.useUtils();
  const frame = useRef<HTMLDivElement>(null);
  const image = offer.attachments?.find(file => IMAGE_TYPES.has(file.mimeType));
  const allowed =
    actor.ready &&
    !!image &&
    (actor.fullAdmin ||
      isSupplierIncentiveVisible(offer, supplierIncentiveLondonDate()));
  // Include the entire saved projection, not just its ID: metadata removal,
  // supplier rebinding, changed dates and same-ID replacements all invalidate it.
  const owner = JSON.stringify([actor.key, offer]);
  const live = useRef({ owner, allowed });
  live.current = { owner, allowed };
  const activeUrl = useRef<{ owner: string; url: string } | undefined>(
    undefined
  );
  const [state, setState] = useState<PreviewState>();
  const client = useRef(utils.client);
  client.current = utils.client;

  const revoke = (mine: string) => {
    if (activeUrl.current?.owner !== mine) return;
    URL.revokeObjectURL(activeUrl.current.url);
    activeUrl.current = undefined;
  };

  useLayoutEffect(() => {
    if (
      !allowed ||
      !image ||
      !frame.current ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const mine = owner;
    let disposed = false;
    let near = false;
    let attempted = false;
    let job: PreviewJob | undefined;
    const controller = new AbortController();
    const owns = () =>
      !disposed &&
      live.current.owner === mine &&
      live.current.allowed &&
      (actor.fullAdmin ||
        isSupplierIncentiveVisible(offer, supplierIncentiveLondonDate()));
    const observer = new IntersectionObserver(
      entries => {
        if (!owns()) return;
        near = entries.some(
          entry => entry.target === frame.current && entry.isIntersecting
        );
        if (!near) {
          if (job && !job.started) {
            cancel(job);
            job = undefined;
          }
          return;
        }
        if (attempted || job) return;
        job = enqueue(
          () => owns() && near,
          async () => {
            attempted = true;
            setState({ owner: mine, status: "loading" });
            try {
              const result =
                await client.current.supplierIncentives.attachment.query(
                  {
                    offerId: offer.id,
                    attachmentId: image.id,
                    preview: true,
                  },
                  { signal: controller.signal }
                );
              if (!owns()) return;
              const blob = previewBlob(result);
              if (!owns()) return;
              const url = URL.createObjectURL(blob);
              if (!owns()) {
                URL.revokeObjectURL(url);
                return;
              }
              activeUrl.current = { owner: mine, url };
              setState({ owner: mine, status: "ready", url });
            } catch {
              if (owns()) {
                revoke(mine);
                setState({ owner: mine, status: "error" });
              }
            }
          }
        );
      },
      { rootMargin: "240px 0px", threshold: 0 }
    );
    observer.observe(frame.current);
    return () => {
      disposed = true;
      observer.disconnect();
      cancel(job);
      controller.abort();
      revoke(mine);
    };
  }, [owner, allowed]);

  // This guard runs during render, before effect cleanup, so a previous actor's
  // URL cannot appear even for a frame during lock or authority/offer changes.
  const current =
    allowed &&
    state?.owner === owner &&
    (state.status !== "ready" || activeUrl.current?.url === state.url)
      ? state
      : undefined;
  const Icon =
    offer.offerType === "agent_rate"
      ? Hotel
      : offer.offerType === "customer_promotion"
        ? Tags
        : Gift;
  return (
    <div
      ref={frame}
      className={`relative isolate flex w-full min-w-0 shrink-0 items-center justify-center overflow-hidden border-b border-teal-100 bg-teal-50 ${variant === "detail" ? "h-80 sm:h-[26rem]" : "h-52 sm:h-56"}`}
      aria-busy={current?.status === "loading"}
    >
      {current?.status === "ready" && current.url ? (
        <img
          className="relative z-10 h-full w-full object-contain"
          src={current.url}
          alt={`${offer.title} — ${image!.fileName}`}
          loading="lazy"
          decoding="async"
          onError={() => {
            if (
              live.current.owner !== current.owner ||
              activeUrl.current?.url !== current.url
            )
              return;
            revoke(current.owner);
            setState({ owner: current.owner, status: "error" });
          }}
        />
      ) : (
        <div className="relative flex h-full w-full items-center justify-center bg-gradient-to-br from-teal-50 via-teal-50 to-white">
          <div
            aria-hidden="true"
            className="absolute -left-10 -top-16 h-52 w-52 rounded-full border border-teal-200/60"
          />
          <div
            aria-hidden="true"
            className="absolute -bottom-20 -right-8 h-60 w-60 rounded-full border-[28px] border-teal-100/60"
          />
          <div className="relative flex flex-col items-center gap-3 px-6 text-teal-900">
            <span
              className={`flex h-16 w-16 items-center justify-center rounded-2xl shadow-sm ${offer.offerType === "incentive" ? "bg-amber-50 text-amber-800" : "bg-white/90 text-teal-700"}`}
            >
              <Icon className="h-7 w-7" strokeWidth={1.5} aria-hidden="true" />
            </span>
            <span className="text-xs font-medium uppercase tracking-[0.16em]">
              {OFFER_TYPE_LABELS[offer.offerType]}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
