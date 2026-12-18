import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowRight, Rocket, Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";

export const CAMPAIGN_LAUNCH_START = Date.parse("2026-12-18T14:45:00.000Z");
export const CAMPAIGN_LAUNCH_END = Date.parse("2026-12-25T14:45:00.000Z");
export function isCampaignLaunchVisible(now: number) {
  return (
    Number.isFinite(now) &&
    now >= CAMPAIGN_LAUNCH_START &&
    now < CAMPAIGN_LAUNCH_END
  );
}

export function CampaignPromotion({
  placement = "actions",
}: {
  placement?: "dashboard" | "actions";
}) {
  const [now, setNow] = useState(() => Date.now());
  const dashboard = placement === "dashboard";
  useEffect(() => {
    if (!dashboard) return;
    let timer: number | undefined;
    const updateAtBoundary = () => {
      const current = Date.now();
      setNow(current);
      const boundary =
        current < CAMPAIGN_LAUNCH_START
          ? CAMPAIGN_LAUNCH_START
          : CAMPAIGN_LAUNCH_END;
      if (current >= boundary) return;
      // One next-boundary wake-up, not polling or a background service.
      timer = window.setTimeout(
        updateAtBoundary,
        Math.min(boundary - current, 2_147_483_647)
      );
    };
    updateAtBoundary();
    return () => window.clearTimeout(timer);
  }, [dashboard]);
  if (dashboard && !isCampaignLaunchVisible(now)) return null;

  return (
    <section
      aria-label={
        dashboard ? "Academy campaign launch" : "Explore Academy campaigns"
      }
      data-testid="campaign-promotion"
      data-promotion-until={dashboard ? "2026-12-25T14:45:00.000Z" : undefined}
      className="flex min-w-0 flex-col gap-5 overflow-hidden rounded-2xl border p-5 shadow-sm sm:p-6 lg:flex-row lg:items-center lg:justify-between"
      style={{
        background: dashboard
          ? "linear-gradient(120deg, #174F4B, #287D75)"
          : "linear-gradient(120deg, #DCF2EE, #F2FAF8)",
        borderColor: dashboard ? "#287D75" : "#9FD2CA",
        color: dashboard ? "#FFFFFF" : "#24343D",
      }}
    >
      <div className="flex min-w-0 items-start gap-4">
        <div
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl"
          style={{ background: dashboard ? "#FFFFFF1F" : "#FFFFFF99" }}
        >
          <Rocket size={26} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <p
            className="inline-flex rounded-full px-2.5 py-1 text-xs font-bold uppercase tracking-wide"
            style={{
              background: dashboard ? "#FFE8DE" : "#FFFFFF",
              color: "#174F4B",
            }}
          >
            {dashboard ? "New · Academy campaigns" : "Grow your business"}
          </p>
          <h2 className="mt-2 break-words text-xl font-bold tracking-tight sm:text-2xl">
            {dashboard
              ? "Academy campaigns are here"
              : "Turn your goals into action"}
          </h2>
          <p
            className="mt-2 max-w-2xl text-sm leading-6"
            style={{ color: dashboard ? "#E9F7F3" : "#405D58" }}
          >
            Choose a campaign, opt in and take practical steps to grow your
            business. Earn campaign Momentum points and see your progress on the
            leaderboard.
          </p>
          <p
            className="mt-2 flex items-center gap-2 text-xs font-semibold"
            style={{ color: dashboard ? "#E9F7F3" : "#405D58" }}
          >
            <Trophy size={15} aria-hidden="true" /> Choose your challenge. Join
            when you're ready.
          </p>
        </div>
      </div>
      <Button
        asChild
        size="lg"
        className={`min-h-12 h-auto w-full max-w-full shrink-0 whitespace-normal break-words px-5 py-3 font-bold lg:w-auto ${dashboard ? "bg-white text-[#174F4B] hover:bg-[#EDF8F5]" : "bg-[#25736F] text-white hover:bg-[#1D5C59]"}`}
      >
        <Link href="/academy/campaigns">
          {dashboard ? "Explore campaigns" : "View campaigns & opt in"}
          <ArrowRight size={18} aria-hidden="true" />
        </Link>
      </Button>
    </section>
  );
}
