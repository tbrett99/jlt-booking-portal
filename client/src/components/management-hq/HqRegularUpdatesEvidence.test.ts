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
async function render() {
  await dom.render(React.createElement(HqRegularUpdatesPanel, props));
}
beforeEach(() => {
  dom = new HqDom();
  props = {
    data: {
      enabledByConfiguration: true,
      configured: true,
      enabled: true,
      revision: 4,
      actorId: 47,
      lastRunAt: "2026-12-01T16:00:00.000Z",
      lastOutcome: "applied",
      currentBindingMatches: true,
      lastCheck: {
        bindingEvidence: "historical_unverified",
        recency: "recent",
        intervalSeconds: 300,
      },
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
describe("regular update evidence presentation", () => {
  it("separates a successful recent historical check from source freshness and binding proof", async () => {
    await render();
    expect(dom.text()).toContain("recent completed check recorded");
    expect(dom.text()).toContain("Last recorded check completed successfully");
    expect(dom.text()).toContain("including no-change checks");
    expect(dom.text()).toContain("Historical record only");
    expect(dom.text()).toContain(
      "not proven to have used the current settings"
    );
    expect(dom.text()).toContain("does not prove that Orbit data is current");
    expect(dom.text()).not.toContain("Latest reporting changes saved");
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onRefresh).not.toHaveBeenCalled();
  });
  it("distinguishes first scheduled run from configuration and saved intent", async () => {
    props.data!.lastRunAt = null;
    props.data!.lastOutcome = null;
    props.data!.lastCheck!.recency = "none";
    await render();
    expect(dom.text()).toContain("waiting for the first scheduled run");
    expect(dom.text()).not.toContain("recent completed check recorded");
    expect(dom.button("Start regular updates").disabled).toBe(true);
    expect(dom.button("Pause regular updates").disabled).toBe(false);
  });
  it("warns about overdue recorded evidence without claiming worker stopped or source stale", async () => {
    props.data!.lastCheck!.recency = "overdue";
    await render();
    expect(dom.text()).toContain("last recorded check is overdue");
    expect(dom.text()).toContain("older than the configured interval");
    expect(dom.text()).toContain("The worker may be waiting or retrying");
    expect(dom.text()).toContain("not a worker heartbeat");
    expect(dom.text()).not.toContain("worker has stopped");
    expect(dom.text()).not.toContain("Orbit data is stale");
  });
  it.each(["unverified", undefined] as const)(
    "keeps %s legacy or rebound check evidence unproven",
    async recency => {
      if (recency === undefined) {
        delete props.data!.lastCheck;
        delete props.data!.currentBindingMatches;
      } else props.data!.lastCheck!.recency = recency;
      await render();
      expect(dom.text()).toContain("last check is unproven");
      expect(dom.text()).toContain(
        "recent completed check for the current request has not been verified"
      );
      expect(dom.text()).not.toContain("recent completed check recorded");
    }
  );
  it("settings mismatch wins over retained success and preserves Pause recovery semantics", async () => {
    props.data!.currentBindingMatches = false;
    await render();
    expect(dom.text()).toContain("Automatic-update settings have changed");
    expect(dom.text()).toContain(
      "Pause regular updates, then explicitly Start"
    );
    expect(dom.text()).toContain(
      "Historical results below do not verify these settings"
    );
    expect(dom.text()).not.toContain("Automatic updates are on — recent");
    expect(dom.button("Start regular updates").disabled).toBe(true);
    expect(dom.button("Pause regular updates").disabled).toBe(false);
    await dom.click("Pause regular updates");
    expect(props.onPause).toHaveBeenCalledOnce();
  });
  it("a paused mismatch offers explicit ready Start, not a second Pause requirement", async () => {
    props.data!.currentBindingMatches = false;
    props.data!.enabled = false;
    await render();
    expect(dom.text()).toContain("When settings are ready, explicitly Start");
    expect(dom.text()).not.toContain("Pause regular updates, then");
    expect(dom.button("Start regular updates").disabled).toBe(false);
    expect(dom.button("Pause regular updates").disabled).toBe(true);
    expect(props.onStart).not.toHaveBeenCalled();
  });
  it("paused status remains distinct even with recent historical evidence", async () => {
    props.data!.enabled = false;
    await render();
    expect(dom.text()).toContain("Automatic updates are paused");
    expect(dom.text()).not.toContain("Automatic updates are on");
  });
  it.each(["needs_attention", "full_backfill_required"] as const)(
    "%s retains last verified figures with an alert rather than a success heading",
    async outcome => {
      props.data!.lastOutcome = outcome;
      await render();
      expect(dom.text()).toContain("Automatic updates need attention");
      expect(dom.text()).toContain(
        "last verified complete figures remain available"
      );
      expect(dom.text()).toContain("this failed update does not replace them");
      expect(dom.text()).not.toContain("recent completed check recorded");
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "last verified"
      );
    }
  );
  it("progress may be a retry, not a successful update or a running job", async () => {
    props.data!.lastOutcome = "progress";
    await render();
    expect(dom.text()).toContain("made progress or deferred for retry");
    expect(dom.text()).not.toContain("completed successfully");
    expect(dom.text()).not.toContain("Currently running");
  });
  it("unverified status hides cached successful evidence and all mutation buttons", async () => {
    props.error = new Error("private error");
    await render();
    expect(dom.text()).toContain("could not be verified");
    expect(dom.text()).not.toContain("completed successfully");
    expect(dom.text()).not.toContain("private error");
    expect(
      Array.from(document.querySelectorAll("button")).map(
        button => button.textContent
      )
    ).toEqual(["Refresh update status"]);
  });
  it("refresh and busy guards stay read-only and never start scheduled work", async () => {
    await render();
    await dom.click("Refresh update status");
    expect(props.onRefresh).toHaveBeenCalledOnce();
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onPause).not.toHaveBeenCalled();
    props.busy = true;
    await render();
    expect(dom.button("Refresh update status").disabled).toBe(true);
    expect(dom.button("Start regular updates").disabled).toBe(true);
    expect(dom.button("Pause regular updates").disabled).toBe(true);
  });
});
