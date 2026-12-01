import { describe, expect, it } from "vitest";
import { withHqLiveReportMetadata } from "./management-hq-live-report";
import type { HqImplementedState } from "./management-hq-ingestion";
import type { HqReport } from "../shared/management-hq-report";
const now = Date.parse("2026-12-01T12:00:00Z");
function fixture() {
  return {
    report: {
      limitations: [],
      sourceMode: "sample",
      stateVersion: 999,
      lastSuccessfulCheckAt: "unchecked",
      lastPublishedAt: "unchecked",
    } as unknown as HqReport,
    state: {
      version: 177,
      metadata: {
        generationId: 10,
        sourceObservationWindow: {
          from: "2026-12-01T11:54:00Z",
          to: "2026-12-01T11:55:00Z",
        },
        publishedAt: "2026-12-01T11:58:00Z",
        sourceAgeSeconds: 180,
        freshnessTargetSeconds: 900,
        stale: false,
      },
    } as HqImplementedState,
    config: { configured: true, readEnabled: true, freshnessSeconds: 900 },
  };
}
describe("strong saved-publication report metadata", () => {
  it("derives conservative age only from the same saved metadata and does not mint certification", () => {
    const f = fixture();
    expect(
      withHqLiveReportMetadata(f.report, f.state, f.config, now)
    ).toMatchObject({
      sourceMode: "live",
      stateVersion: 177,
      sourceAgeSeconds: 300,
      stale: false,
      freshnessTargetSeconds: 900,
      lastSuccessfulCheckAt: null,
      lastPublishedAt: null,
    });
    expect(
      withHqLiveReportMetadata(f.report, f.state, f.config, now)
    ).not.toHaveProperty("publicationConsistency");
  });
  it("ages at response time and cannot replace saved age with a newer observation clock", () => {
    const f = fixture();
    f.state.metadata.sourceAgeSeconds = 1000;
    expect(
      withHqLiveReportMetadata(f.report, f.state, f.config, now)
    ).toMatchObject({ sourceAgeSeconds: 1120, stale: true });
    expect(
      withHqLiveReportMetadata(f.report, f.state, f.config, now + 60000)
        .sourceAgeSeconds
    ).toBe(1180);
  });
  it("uses the stricter Portal/source target and retains source stale", () => {
    const f = fixture();
    f.config.freshnessSeconds = 60;
    expect(
      withHqLiveReportMetadata(f.report, f.state, f.config, now)
    ).toMatchObject({ stale: true, freshnessTargetSeconds: 60 });
    f.config.freshnessSeconds = 1800;
    f.state.metadata.stale = true;
    expect(
      withHqLiveReportMetadata(f.report, f.state, f.config, now)
    ).toMatchObject({ stale: true, freshnessTargetSeconds: 900 });
  });
  it.each(["configured", "readEnabled"] as const)(
    "requires %s, not unchecked status",
    field => {
      const f = fixture();
      f.config[field] = false;
      expect(() =>
        withHqLiveReportMetadata(f.report, f.state, f.config, now)
      ).toThrow("HQ_REPORT_UNAVAILABLE");
    }
  );
  it.each([NaN, Infinity])("rejects an invalid response clock %s", clock => {
    const f = fixture();
    expect(() =>
      withHqLiveReportMetadata(f.report, f.state, f.config, clock)
    ).toThrow("HQ_REPORT_UNAVAILABLE");
  });
  it("does not manufacture age zero from malformed source times", () => {
    const f = fixture();
    f.state.metadata.sourceObservationWindow.to = "invalid";
    expect(() =>
      withHqLiveReportMetadata(f.report, f.state, f.config, now)
    ).toThrow("HQ_REPORT_UNAVAILABLE");
  });
});
