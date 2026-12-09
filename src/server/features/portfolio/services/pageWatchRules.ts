import { z } from "zod";

// A page change is watched for 14 days after it ships. Each day its live tags
// are checked, and once 7 full days of Search Console data exist after the
// ship date, those days are compared with the 7 days before it.
const WATCH_DAYS = 14;
export const WINDOW_DAYS = 7;
// Search Console data trails by about three days.
export const GSC_LAG_DAYS = 3;
const DROP_THRESHOLD = 0.25;
// Below these a percentage change is noise.
const MIN_BASELINE_CLICKS = 10;
const MIN_BASELINE_IMPRESSIONS = 100;
// Finished watches stay listed this long after the ship date.
export const KEEP_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const totalsSchema = z.object({ clicks: z.number(), impressions: z.number() });
export const watchSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  url: z.string(),
  note: z.string(),
  expectedTitle: z.string().nullable(),
  shippedAt: dateSchema,
  checkedAt: z.string().nullable(),
  /** Problems with the live page; empty when it is fine, null before the
   *  first check. */
  liveIssues: z.array(z.string()).nullable(),
  traffic: z
    .object({
      startDate: dateSchema,
      endDate: dateSchema,
      baseline: totalsSchema,
      current: totalsSchema,
      alerts: z.array(z.string()),
    })
    .nullable(),
  /** Why there is no traffic comparison yet. */
  trafficNote: z.string().nullable(),
});
export type PageWatch = z.infer<typeof watchSchema>;

/** broken: the live page lost a tag or stopped answering. dropped: clicks or
 *  impressions fell against the week before the change. */
type PageWatchStatus = "broken" | "dropped" | "waiting" | "ok";

const addDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
export const today = () => new Date().toISOString().slice(0, 10);

export function pageWatchStatus(watch: PageWatch): PageWatchStatus {
  if (watch.liveIssues && watch.liveIssues.length > 0) return "broken";
  if (watch.traffic && watch.traffic.alerts.length > 0) return "dropped";
  return watch.traffic ? "ok" : "waiting";
}

/** Day 1 is the day after the change shipped. */
export const pageWatchDay = (watch: PageWatch, asOf = today()) =>
  Math.round((Date.parse(asOf) - Date.parse(watch.shippedAt)) / DAY_MS);

export const isPageWatchActive = (watch: PageWatch, asOf = today()) =>
  pageWatchDay(watch, asOf) <= WATCH_DAYS + GSC_LAG_DAYS;

/**
 * The 7 days before the change and the latest 7 full days after it, or null
 * while Search Console has not reported 7 days since the ship date.
 */
export function trafficWindows(shippedAt: string, asOf: string) {
  const reported = addDays(asOf, -GSC_LAG_DAYS);
  const lastWatched = addDays(shippedAt, WATCH_DAYS);
  const endDate = reported < lastWatched ? reported : lastWatched;
  const startDate = addDays(endDate, -(WINDOW_DAYS - 1));
  if (startDate <= shippedAt) return null;
  return {
    baselineStart: addDays(shippedAt, -WINDOW_DAYS),
    baselineEnd: addDays(shippedAt, -1),
    startDate,
    endDate,
  };
}

export type Totals = z.infer<typeof totalsSchema>;

export function trafficAlerts(baseline: Totals, current: Totals): string[] {
  const alerts: string[] = [];
  const check = (label: string, before: number, after: number, min: number) => {
    if (before < min || after > before * (1 - DROP_THRESHOLD)) return;
    const percent = Math.round(((after - before) / before) * 100);
    alerts.push(`${label} ${percent}% (${before} to ${after})`);
  };
  check("clicks", baseline.clicks, current.clicks, MIN_BASELINE_CLICKS);
  check(
    "impressions",
    baseline.impressions,
    current.impressions,
    MIN_BASELINE_IMPRESSIONS,
  );
  return alerts;
}

const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i")
    .exec(tag)
    ?.slice(2)
    .find((value) => value !== undefined)
    ?.trim() ?? "";

/** What is wrong with a page's SEO tags; empty when nothing is. */
export function inspectPageHtml(
  html: string,
  expectedTitle: string | null,
): string[] {
  const issues: string[] = [];
  const head = html.replace(/<svg[\s\S]*?<\/svg>/gi, "");
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i
    .exec(head)?.[1]
    .replace(/\s+/g, " ")
    .trim();
  if (!title) issues.push("missing <title>");
  else if (
    expectedTitle &&
    !title.toLowerCase().includes(expectedTitle.toLowerCase())
  )
    issues.push(`title does not contain "${expectedTitle}"`);

  const metas = head.match(/<meta\b[^>]*>/gi) ?? [];
  const meta = (name: string) =>
    metas.find((tag) => attribute(tag, "name").toLowerCase() === name);
  const description = meta("description");
  if (!description || !attribute(description, "content"))
    issues.push("missing meta description");
  const robots = meta("robots");
  if (robots && /noindex/i.test(attribute(robots, "content")))
    issues.push("page is set to noindex");

  const canonical = (head.match(/<link\b[^>]*>/gi) ?? []).find((tag) =>
    attribute(tag, "rel").toLowerCase().split(/\s+/).includes("canonical"),
  );
  if (!canonical || !attribute(canonical, "href"))
    issues.push("missing canonical link");

  const jsonLd =
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let invalid = 0;
  for (const block of html.matchAll(jsonLd)) {
    try {
      JSON.parse(block[1]);
    } catch {
      invalid++;
    }
  }
  if (invalid > 0) issues.push(`invalid JSON-LD (${invalid} block)`);
  return issues;
}

/** A watch with the fields the app and the MCP tools show. */
export function describePageWatch(watch: PageWatch, asOf = today()) {
  return {
    ...watch,
    status: pageWatchStatus(watch),
    day: Math.min(pageWatchDay(watch, asOf), WATCH_DAYS),
    watchDays: WATCH_DAYS,
    active: isPageWatchActive(watch, asOf),
  };
}
