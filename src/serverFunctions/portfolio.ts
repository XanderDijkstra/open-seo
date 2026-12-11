import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { DigestSettings } from "@/server/features/portfolio/services/digestSettings";
import { PageWatchService } from "@/server/features/portfolio/services/pageWatch";
import { describePageWatch } from "@/server/features/portfolio/services/pageWatchRules";
import { PortfolioService } from "@/server/features/portfolio/services/PortfolioService";
import { ProjectRepository } from "@/server/features/projects/repositories/ProjectRepository";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";

export const PORTFOLIO_DATE_RANGES = [
  "last_7_days",
  "last_28_days",
  "last_3_months",
] as const;

const portfolioInputSchema = z.object({
  dateRange: z.enum(PORTFOLIO_DATE_RANGES),
});

/** Search Console totals for every project in the workspace, this period
 *  against the one before. First-party Google data, free. */
export const getPortfolioPerformance = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(portfolioInputSchema)
  .handler(async ({ data, context }) =>
    PortfolioService.listSitePerformance(
      context.organizationId,
      data.dateRange,
    ),
  );

/** Every project, with whether the daily digest email includes it. */
export const getDigestProjects = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .handler(async ({ context }) =>
    DigestSettings.listProjects(context.organizationId),
  );

const digestInclusionSchema = z.object({
  projectIds: z.array(z.string().min(1)).min(1).max(500),
  included: z.boolean(),
});

export const setDigestProjectsIncluded = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(digestInclusionSchema)
  .handler(async ({ data, context }) => {
    await DigestSettings.setIncluded(
      context.organizationId,
      data.projectIds,
      data.included,
    );
  });

/** Every page change under watch in the workspace, as of the last daily
 *  check, with the project each belongs to. */
export const getPageWatches = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .handler(async ({ context }) => {
    const [watches, projects] = await Promise.all([
      PageWatchService.list(context.organizationId),
      ProjectRepository.listProjects(context.organizationId),
    ]);
    const names = new Map(
      projects.map((project) => [project.id, project.name]),
    );
    return watches.map((watch) => ({
      ...describePageWatch(watch),
      projectName: names.get(watch.projectId) ?? "Deleted project",
    }));
  });

export const removePageWatch = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(z.object({ id: z.string().min(1) }))
  .handler(async ({ data, context }) => {
    await PageWatchService.remove(context.organizationId, data.id);
  });
