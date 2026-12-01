// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HqRegularUpdatesPanel,
  type HqRegularUpdatesPanelProps,
} from "./HqRegularUpdatesPanel";
import { HqDom } from "./hq-test-support";
let dom: HqDom;
let props: HqRegularUpdatesPanelProps;
async function render(patch: Partial<HqRegularUpdatesPanelProps> = {}) {
  props = { ...props, ...patch };
  await dom.render(React.createElement(HqRegularUpdatesPanel, props));
}
beforeEach(() => {
  dom = new HqDom();
  props = {
    data: {
      enabledByConfiguration: false,
      configured: false,
      revision: null,
      enabled: false,
      actorId: null,
      lastRunAt: null,
      lastOutcome: null,
      requiredSettings: [],
    },
    onRefresh: vi.fn(),
    onStart: vi.fn(),
    onPause: vi.fn(),
  };
});
afterEach(async () => {
  await dom.destroy();
});
describe("regular update saved-intent panel", () => {
  it("keeps setup explanations and mutation controls in one closed disclosure", async () => {
    await render();
    const details = document.querySelector(
      "details[data-update-details]"
    ) as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent?.trim()).toBe(
      "Update settings and details"
    );
    expect(details.contains(dom.button("Start regular updates"))).toBe(true);
    expect(details.contains(dom.button("Pause regular updates"))).toBe(true);
    expect(details.contains(dom.button("Refresh update status"))).toBe(false);
    expect(details.textContent).toContain(
      "HQ_REGULAR_BACKGROUND_SYNC_ENABLED=true"
    );
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onPause).not.toHaveBeenCalled();
  });
  it("keeps a stopped-update warning visible outside the collapsed technical details", async () => {
    await render({
      data: {
        ...props.data!,
        enabledByConfiguration: true,
        configured: true,
        enabled: true,
        lastOutcome: "needs_attention",
      },
    });
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("Updates could not finish");
    expect(alert.textContent).toContain(
      "last verified complete figures remain available"
    );
    expect(alert.closest("details")).toBeNull();
    expect(
      (
        document.querySelector(
          "details[data-update-details]"
        ) as HTMLDetailsElement
      ).open
    ).toBe(false);
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onPause).not.toHaveBeenCalled();
  });
  it("expanding update details does not invoke a worker or change update settings", async () => {
    await render();
    const details = document.querySelector(
      "details[data-update-details]"
    ) as HTMLDetailsElement;
    await React.act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(details.open).toBe(true);
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onPause).not.toHaveBeenCalled();
    expect(props.onRefresh).not.toHaveBeenCalled();
  });
  it("is honestly default-off and never auto-starts", async () => {
    await render();
    expect(dom.text()).toContain(
      "Automatic updates are switched off in Railway"
    );
    expect(dom.button("Start regular updates").disabled).toBe(true);
    expect(props.onStart).not.toHaveBeenCalled();
    expect(dom.text()).toContain("HQ_REGULAR_BACKGROUND_SYNC_ENABLED=true");
    expect(dom.text()).toContain("both web and worker");
  });
  it("enabled intent waits for next worker, never claims currently running", async () => {
    props.data = {
      ...props.data!,
      enabled: true,
      enabledByConfiguration: true,
      configured: true,
      revision: 3,
    };
    await render();
    expect(dom.text()).toContain("waiting for the first scheduled run");
    expect(dom.text()).not.toContain("Currently running");
  });
  it("keeps pause available if saved intent is enabled while configuration is off", async () => {
    props.data = { ...props.data!, enabled: true, revision: 3 };
    await render();
    expect(dom.button("Pause regular updates").disabled).toBe(false);
    await dom.click("Pause regular updates");
    expect(props.onPause).toHaveBeenCalledOnce();
  });
  it("only explicit ready Start invokes callback", async () => {
    props.data = {
      ...props.data!,
      enabledByConfiguration: true,
      configured: true,
    };
    await render();
    expect(props.onStart).not.toHaveBeenCalled();
    await dom.click("Start regular updates");
    expect(props.onStart).toHaveBeenCalledOnce();
    expect(dom.text()).toContain("does not refresh figures immediately");
  });
  it("refresh is read-only and does not invoke Start or Pause", async () => {
    await render();
    await dom.click("Refresh update status");
    expect(props.onRefresh).toHaveBeenCalledOnce();
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onPause).not.toHaveBeenCalled();
  });
  it("status error hides cached status and arbitrary messages", async () => {
    await render({
      error: new Error("SECRET TOKEN"),
      data: { ...props.data!, enabled: true },
    });
    expect(dom.text()).toContain("could not be verified");
    expect(dom.text()).not.toContain("SECRET TOKEN");
    expect(dom.text()).not.toContain("Waiting for next worker run");
  });
  it("shows fixed outcome labels and valid last-run date", async () => {
    await render({
      data: {
        ...props.data!,
        lastRunAt: "2026-11-28T18:00:00.000Z",
        lastOutcome: "full_backfill_required",
      },
    });
    expect(dom.text()).toContain(
      "Orbit requires a new full import; automatic updates have paused"
    );
    expect(dom.text()).not.toContain("Last worker check: No run recorded");
  });
  it("does not expose unsupported outcome or requiredSettings fields", async () => {
    await render({
      data: {
        ...props.data!,
        lastOutcome: "RAW SECRET" as any,
        requiredSettings: ["PRIVATE KEY VALUE"],
      },
    });
    expect(dom.text()).not.toContain("RAW SECRET");
    expect(dom.text()).not.toContain("PRIVATE KEY VALUE");
  });
  it("loading hides cached values and disables actions", async () => {
    await render({ loading: true });
    expect(dom.text()).toContain("Checking automatic-update status");
    expect(document.querySelector("button:not([disabled])")).toBeNull();
  });
  it("configuration alone is not a saved start or an executed update", async () => {
    props.data = {
      ...props.data!,
      enabledByConfiguration: true,
      configured: true,
    };
    await render();
    expect(dom.text()).toContain(
      "Ready — automatic updates have not been started"
    );
    expect(dom.text()).toContain("No run recorded");
    expect(dom.button("Start regular updates").disabled).toBe(false);
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onRefresh).not.toHaveBeenCalled();
  });
  it("an enabled switch with incomplete settings does not offer Start", async () => {
    props.data = {
      ...props.data!,
      enabledByConfiguration: true,
      configured: false,
    };
    await render();
    expect(dom.text()).toContain("Automatic updates need configuration");
    expect(dom.button("Start regular updates").disabled).toBe(true);
  });
  it("a saved start and recorded check do not claim currently-running or fresh data", async () => {
    props.data = {
      ...props.data!,
      enabledByConfiguration: true,
      configured: true,
      enabled: true,
      lastRunAt: "2026-12-01T14:00:00Z",
      lastOutcome: "applied",
    };
    await render();
    expect(dom.text()).toContain("Automatic updates are on");
    expect(dom.text()).toContain("Last worker check:");
    expect(dom.text()).toContain("Last recorded check completed successfully");
    expect(dom.text()).toContain("including no-change checks");
    expect(dom.text()).toContain(
      "does not mean a job is running right now or that Orbit data is fresh"
    );
    expect(props.onStart).not.toHaveBeenCalled();
  });
  it.each(["needs_attention", "full_backfill_required"] as const)(
    "surfaces %s rather than promising the next run is healthy",
    async lastOutcome => {
      props.data = {
        ...props.data!,
        enabledByConfiguration: true,
        configured: true,
        enabled: true,
        lastOutcome,
      };
      await render();
      expect(dom.text()).toContain("Automatic updates need attention");
      expect(props.onStart).not.toHaveBeenCalled();
      expect(props.onPause).not.toHaveBeenCalled();
    }
  );
  it("never presents an invalid historical worker timestamp as an executed run", async () => {
    props.data = {
      ...props.data!,
      enabledByConfiguration: true,
      configured: true,
      enabled: true,
      lastRunAt: "not a timestamp",
    };
    await render();
    expect(dom.text()).toContain("waiting for the first scheduled run");
    expect(dom.text()).toContain("No run recorded");
  });
  it("distinguishes a manually paused saved request from never-started updates", async () => {
    props.data = {
      ...props.data!,
      enabledByConfiguration: true,
      configured: true,
      enabled: false,
      revision: 4,
      lastOutcome: "applied",
    };
    await render();
    expect(dom.text()).toContain("Automatic updates are paused");
    expect(dom.text()).not.toContain("have not been started");
    expect(props.onStart).not.toHaveBeenCalled();
  });
  it("a worker-paused full-backfill requirement remains attention, not a fresh ready state", async () => {
    props.data = {
      ...props.data!,
      enabledByConfiguration: true,
      configured: true,
      enabled: false,
      revision: 4,
      lastOutcome: "full_backfill_required",
    };
    await render();
    expect(dom.text()).toContain("Automatic updates need attention");
    expect(dom.text()).toContain(
      "Review the last result below before starting updates again"
    );
    expect(dom.text()).not.toContain("The settings are ready");
    expect(props.onStart).not.toHaveBeenCalled();
  });
  it("a historical progress outcome never claims an update is currently running", async () => {
    props.data = {
      ...props.data!,
      enabledByConfiguration: true,
      configured: true,
      enabled: true,
      revision: 4,
      lastRunAt: "2026-11-24T12:00:00Z",
      lastOutcome: "progress",
    };
    await render();
    expect(dom.text()).toContain("The last check made progress");
    expect(dom.text()).not.toContain("Updates are in progress");
    expect(props.onStart).not.toHaveBeenCalled();
  });
});
