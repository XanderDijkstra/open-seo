import { describe, expect, it } from "vitest";
import {
  inspectPageHtml,
  trafficAlerts,
  trafficWindows,
} from "@/server/features/portfolio/services/pageWatchRules";

describe("trafficWindows", () => {
  it("waits until Search Console has reported 7 full days after the change", () => {
    // Shipped on the 1st: days 2 to 8 are reported on the 11th.
    expect(trafficWindows("2026-12-01", "2026-12-10")).toBeNull();
    expect(trafficWindows("2026-12-01", "2026-12-11")).toEqual({
      baselineStart: "2026-11-24",
      baselineEnd: "2026-11-30",
      startDate: "2026-12-02",
      endDate: "2026-12-08",
    });
  });

  it("stops moving the window after day 14", () => {
    expect(trafficWindows("2026-12-01", "2027-01-20")).toMatchObject({
      startDate: "2026-12-09",
      endDate: "2026-12-15",
    });
  });
});

describe("trafficAlerts", () => {
  it("flags a drop of a quarter or more", () => {
    expect(
      trafficAlerts(
        { clicks: 40, impressions: 1000 },
        { clicks: 30, impressions: 900 },
      ),
    ).toEqual(["clicks -25% (40 to 30)"]);
  });

  it("flags a confirmed fall to zero", () => {
    expect(
      trafficAlerts(
        { clicks: 12, impressions: 300 },
        { clicks: 0, impressions: 0 },
      ),
    ).toHaveLength(2);
  });

  it("ignores pages with too little traffic to judge", () => {
    expect(
      trafficAlerts(
        { clicks: 4, impressions: 60 },
        { clicks: 0, impressions: 10 },
      ),
    ).toEqual([]);
  });
});

const page = (head: string) => `<html><head>${head}</head><body></body></html>`;

describe("inspectPageHtml", () => {
  const good =
    '<title>Lønn for sykepleier 2026</title><meta name="description" content="Se lønn."><link rel="canonical" href="https://example.no/a/">';

  it("passes a page with its tags in place", () => {
    expect(inspectPageHtml(page(good), "sykepleier")).toEqual([]);
  });

  it("reports what a deploy lost", () => {
    expect(
      inspectPageHtml(
        page(
          '<title>Old title</title><meta content="noindex, follow" name="robots"><script type="application/ld+json">{"@type":</script>',
        ),
        "sykepleier",
      ),
    ).toEqual([
      'title does not contain "sykepleier"',
      "missing meta description",
      "page is set to noindex",
      "missing canonical link",
      "invalid JSON-LD (1 block)",
    ]);
  });
});
