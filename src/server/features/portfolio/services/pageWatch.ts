import { env } from "cloudflare:workers";
import { z } from "zod";
import { GscConnectionRepository } from "@/server/features/gsc/repositories/GscConnectionRepository";
import { GscService } from "@/server/features/gsc/services/GscService";
import {
  GSC_LAG_DAYS,
  KEEP_DAYS,
  WINDOW_DAYS,
  inspectPageHtml,
  isPageWatchActive,
  pageWatchDay,
  today,
  trafficAlerts,
  trafficWindows,
  watchSchema,
  type PageWatch,
  type Totals,
} from "@/server/features/portfolio/services/pageWatchRules";
import { ProjectService } from "@/server/features/projects/services/ProjectService";
import { publicFetch } from "@/server/lib/public-fetch";
import { readBoundedText } from "@/server/lib/scrape";

const MAX_WATCHES = 300;
const FETCH_TIMEOUT_MS = 10_000;

async function checkLivePage(watch: PageWatch): Promise<string[]> {
  try {
    const response = await publicFetch(watch.url, {
      headers: { "user-agent": "OpenSEO-Watch/1.0", accept: "text/html,*/*" },
      // A watched page that started redirecting is itself worth reporting.
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return [`answered HTTP ${response.status}`];
    }
    const html = await readBoundedText(response);
    if (html === null) return ["page too large to read"];
    return inspectPageHtml(html, watch.expectedTitle);
  } catch (error) {
    return [
      `could not be fetched: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }
}

async function checkTraffic(
  watch: PageWatch,
  asOf: string,
): Promise<Pick<PageWatch, "traffic" | "trafficNote">> {
  const windows = trafficWindows(watch.shippedAt, asOf);
  if (!windows)
    return {
      traffic: null,
      trafficNote: `Search Console needs ${WINDOW_DAYS} full days after the change, plus about ${GSC_LAG_DAYS} days to report them.`,
    };
  try {
    const { rows } = await GscService.getPerformance({
      projectId: watch.projectId,
      startDate: windows.baselineStart,
      endDate: windows.endDate,
      dimensions: ["date"],
      filters: [
        { dimension: "page", operator: "equals", expression: watch.url },
      ],
      rowLimit: 100,
    });
    const sum = (from: string, to: string): Totals => {
      const inRange = rows.filter((row) => {
        const date = row.keys?.[0] ?? "";
        return date >= from && date <= to;
      });
      return {
        clicks: inRange.reduce((n, row) => n + row.clicks, 0),
        impressions: inRange.reduce((n, row) => n + row.impressions, 0),
      };
    };
    const baseline = sum(windows.baselineStart, windows.baselineEnd);
    const current = sum(windows.startDate, windows.endDate);
    return {
      traffic: {
        startDate: windows.startDate,
        endDate: windows.endDate,
        baseline,
        current,
        alerts: trafficAlerts(baseline, current),
      },
      trafficNote: null,
    };
  } catch (error) {
    // Keep the last comparison: a failed read is not a drop to zero.
    return {
      traffic: watch.traffic,
      trafficNote: `Search Console could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function check(watch: PageWatch, asOf: string): Promise<PageWatch> {
  const [liveIssues, traffic] = await Promise.all([
    checkLivePage(watch),
    checkTraffic(watch, asOf),
  ]);
  return {
    ...watch,
    ...traffic,
    liveIssues,
    checkedAt: new Date().toISOString(),
  };
}

const storeKey = (organizationId: string) => `page-watches:${organizationId}`;

async function list(organizationId: string): Promise<PageWatch[]> {
  const stored = await env.KV.get(storeKey(organizationId), "json");
  const parsed = z.array(watchSchema).safeParse(stored);
  return parsed.success ? parsed.data : [];
}

const save = (organizationId: string, watches: PageWatch[]) =>
  env.KV.put(storeKey(organizationId), JSON.stringify(watches));

/**
 * Start watching pages that just changed. Each page's live tags are checked
 * right away, which also confirms the change is deployed. A page already
 * under watch for the project starts over. URLs off the project's website are
 * skipped.
 */
async function start(input: {
  organizationId: string;
  projectId: string;
  pages: { url: string; expectedTitle?: string }[];
  note: string;
  shippedAt?: string;
}): Promise<{ watches: PageWatch[]; skipped: string[] }> {
  const project = await ProjectService.getProjectForOrganization(
    input.organizationId,
    input.projectId,
  );
  const domain = project?.domain;
  const asOf = today();
  const skipped: string[] = [];
  const created: PageWatch[] = [];
  for (const page of input.pages) {
    const host = URL.canParse(page.url) ? new URL(page.url).hostname : "";
    if (!domain || (host !== domain && !host.endsWith(`.${domain}`))) {
      skipped.push(page.url);
      continue;
    }
    created.push({
      id: crypto.randomUUID(),
      projectId: input.projectId,
      url: page.url,
      note: input.note,
      expectedTitle: page.expectedTitle ?? null,
      shippedAt: input.shippedAt ?? asOf,
      checkedAt: null,
      liveIssues: null,
      traffic: null,
      trafficNote: null,
    });
  }
  const checked = await Promise.all(created.map((watch) => check(watch, asOf)));
  if (checked.length > 0) {
    const replaced = new Set(checked.map((watch) => watch.url));
    const kept = (await list(input.organizationId)).filter(
      (watch) =>
        watch.projectId !== input.projectId || !replaced.has(watch.url),
    );
    await save(
      input.organizationId,
      [...checked, ...kept].slice(0, MAX_WATCHES),
    );
  }
  return { watches: checked, skipped };
}

async function remove(organizationId: string, id: string) {
  const watches = await list(organizationId);
  await save(
    organizationId,
    watches.filter((watch) => watch.id !== id),
  );
}

// A Worker opens at most 6 outbound connections at once; each check uses two.
const CHECK_CONCURRENCY = 3;

/** The daily run: re-check every watch still inside its window, and forget
 *  the ones that finished long ago. Returns the organization's watches. */
async function runDailyChecks(organizationId: string): Promise<PageWatch[]> {
  const asOf = today();
  const watches = (await list(organizationId)).filter(
    (watch) => pageWatchDay(watch, asOf) <= KEEP_DAYS,
  );
  if (watches.length === 0) return watches;
  let next = 0;
  const worker = async () => {
    while (next < watches.length) {
      const index = next++;
      if (isPageWatchActive(watches[index], asOf))
        watches[index] = await check(watches[index], asOf);
    }
  };
  await Promise.all(Array.from({ length: CHECK_CONCURRENCY }, worker));
  await save(organizationId, watches);
  return watches;
}

/** One organization failing must not stop the others, or the digest. */
async function runAllDailyChecks() {
  for (const organizationId of await GscConnectionRepository.listOrganizationIds()) {
    try {
      await runDailyChecks(organizationId);
    } catch (error) {
      console.error("Page watch: daily check failed", organizationId, error);
    }
  }
}

export const PageWatchService = { list, start, remove, runAllDailyChecks };
