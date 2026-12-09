import { z } from "zod";
import { PageWatchService } from "@/server/features/portfolio/services/pageWatch";
import {
  describePageWatch,
  type PageWatch,
} from "@/server/features/portfolio/services/pageWatchRules";
import { buildProjectMeta } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import {
  looseObjectOutputSchema,
  optionalMetaOutputSchema,
} from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import { projectIdSchema } from "@/server/mcp/schemas";

function watchLine(watch: PageWatch) {
  const view = describePageWatch(watch);
  const live =
    view.liveIssues === null
      ? "not checked yet"
      : view.liveIssues.length > 0
        ? view.liveIssues.join("; ")
        : "tags fine";
  const traffic = view.traffic
    ? `clicks ${view.traffic.baseline.clicks} to ${view.traffic.current.clicks}, impressions ${view.traffic.baseline.impressions} to ${view.traffic.current.impressions} (${view.traffic.startDate} to ${view.traffic.endDate} against the 7 days before the change)${view.traffic.alerts.length > 0 ? `; DROPPED: ${view.traffic.alerts.join(", ")}` : ""}`
    : (view.trafficNote ?? "no comparison yet");
  return `${view.status.toUpperCase()} ${view.url} (shipped ${view.shippedAt}, day ${view.day} of ${view.watchDays}${view.active ? "" : ", finished"}): ${view.note}. Live page: ${live}. Search Console: ${traffic}`;
}

const outputSchema = z.looseObject({
  watches: z.array(looseObjectOutputSchema),
  ...optionalMetaOutputSchema,
});

const watchInputSchema = {
  projectId: projectIdSchema,
  pages: z
    .array(
      z.strictObject({
        url: z
          .string()
          .url()
          .describe(
            "The page's absolute URL, written exactly as Search Console reports it (same host, same trailing slash).",
          ),
        expectedTitle: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Text the new <title> must contain. Confirms the change is deployed.",
          ),
      }),
    )
    .min(1)
    .max(20),
  note: z
    .string()
    .min(1)
    .max(300)
    .describe("What changed, in one line, such as 'Title and meta rewritten'."),
  shippedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("The day the change went live, YYYY-MM-DD. Defaults to today."),
} as const;

type WatchArgs = z.infer<z.ZodObject<typeof watchInputSchema>>;

export const watchPageChangeTool = {
  name: "watch_page_change",
  config: {
    title: "Watch a page change",
    description:
      "Start a 14-day watch on pages whose title, meta description, schema, or content just changed on the live site. Checks each page's live tags right away (HTTP 200, title, meta description, canonical, noindex, valid JSON-LD), then every day; once Search Console has 7 full days after the change it compares clicks and impressions with the 7 days before and flags a drop of 25% or more. Regressions also appear in the daily email. Call it after the change is deployed, not before. A page already under watch starts over. Uses no credits. To read the results later, use list_page_watches.",
    inputSchema: watchInputSchema,
    outputSchema: z.looseObject({
      watches: z.array(looseObjectOutputSchema),
      skipped: z.array(z.string()),
      ...optionalMetaOutputSchema,
    }),
    annotations: {
      readOnlyHint: false,
      openWorldHint: true,
      destructiveHint: false,
    },
  },
  handler: withMcpProjectAuth(async (args: WatchArgs, context) => {
    const result = await PageWatchService.start({
      organizationId: context.auth.organizationId,
      projectId: args.projectId,
      pages: args.pages,
      note: args.note,
      shippedAt: args.shippedAt,
    });
    const lines = [
      ...result.watches.map(watchLine),
      ...(result.skipped.length > 0
        ? [
            `Skipped, not on the project's website: ${result.skipped.join(", ")}`,
          ]
        : []),
    ];
    return mcpResponse({
      text: lines.join("\n"),
      meta: buildProjectMeta(context, args.projectId, "/sites"),
      structuredContent: {
        watches: result.watches.map((watch) => describePageWatch(watch)),
        skipped: result.skipped,
      },
    });
  }),
};

const listInputSchema = { projectId: projectIdSchema } as const;
type ListArgs = z.infer<z.ZodObject<typeof listInputSchema>>;

export const listPageWatchesTool = {
  name: "list_page_watches",
  config: {
    title: "List page watches",
    description:
      "List the page changes under watch for a project, with each page's status as of the last daily check: broken (the live page lost a tag or stopped answering), dropped (clicks or impressions fell 25% or more against the 7 days before the change), waiting (Search Console has not reported 7 full days yet), or ok. Use it to decide whether a shipped change should be reverted. Uses no credits. To start a watch, use watch_page_change.",
    inputSchema: listInputSchema,
    outputSchema,
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
      destructiveHint: false,
    },
  },
  handler: withMcpProjectAuth(async (args: ListArgs, context) => {
    const watches = (
      await PageWatchService.list(context.auth.organizationId)
    ).filter((watch) => watch.projectId === args.projectId);
    return mcpResponse({
      text:
        watches.length > 0
          ? watches.map(watchLine).join("\n")
          : "No page changes are under watch for this project.",
      meta: buildProjectMeta(context, args.projectId, "/sites"),
      structuredContent: {
        watches: watches.map((watch) => describePageWatch(watch)),
      },
    });
  }),
};
