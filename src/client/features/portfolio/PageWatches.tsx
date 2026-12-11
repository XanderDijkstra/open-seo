import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { getPageWatches, removePageWatch } from "@/serverFunctions/portfolio";
import { QueryState } from "@/client/components/QueryState";
import { Badge } from "@/client/components/ui/badge";
import { Button } from "@/client/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/client/components/ui/table";
import { formatCount } from "@/client/features/search-performance/SearchPerformanceColumns";
import { Spinner } from "@/client/components/optic";
import { changeClass } from "@/client/features/portfolio/changeFormat";

type Watch = Awaited<ReturnType<typeof getPageWatches>>[number];

const WATCH_STATUS: Record<
  Watch["status"],
  { label: string; variant: "destructive" | "warning" | "success" | "outline" }
> = {
  broken: { label: "Page broken", variant: "destructive" },
  dropped: { label: "Traffic dropped", variant: "warning" },
  ok: { label: "Holding", variant: "success" },
  waiting: { label: "Waiting for data", variant: "outline" },
};

/** Page changes agents logged through the MCP server, watched for 14 days. */
export function PageWatches() {
  const queryClient = useQueryClient();
  const watchesQuery = useQuery({
    queryKey: ["page-watches"],
    queryFn: () => getPageWatches(),
  });
  const removeMutation = useMutation({
    mutationFn: (id: string) => removePageWatch({ data: { id } }),
    onError: () => toast.error("Could not remove. Try again."),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["page-watches"] }),
  });

  return (
    <QueryState
      query={watchesQuery}
      errorFallback="Failed to load page changes"
      loading={<Spinner />}
    >
      {(watches) =>
        watches.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No page changes are under watch. An agent starts one with the
            watch_page_change tool after it ships a title, meta or schema
            change; the page is then checked every day for 14 days.
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Checked once a day. Clicks compare the latest 7 full days after
              the change with the 7 days before it.
            </p>
            <div className="overflow-hidden rounded-lg border border-border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Page</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Day</TableHead>
                    <TableHead className="text-right">Clicks before</TableHead>
                    <TableHead className="text-right">After</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {watches.map((watch) => (
                    <WatchRow
                      key={watch.id}
                      watch={watch}
                      removing={removeMutation.isPending}
                      onRemove={() => removeMutation.mutate(watch.id)}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )
      }
    </QueryState>
  );
}

function WatchRow({
  watch,
  removing,
  onRemove,
}: {
  watch: Watch;
  removing: boolean;
  onRemove: () => void;
}) {
  const status = WATCH_STATUS[watch.status];
  const problems = [
    ...(watch.liveIssues ?? []),
    ...(watch.traffic?.alerts ?? []),
  ];
  const change = watch.traffic
    ? watch.traffic.current.clicks - watch.traffic.baseline.clicks
    : 0;
  return (
    <TableRow>
      <TableCell>
        <span className="flex min-w-0 flex-col">
          <a
            href={watch.url}
            target="_blank"
            rel="noreferrer"
            className="truncate font-medium"
          >
            {watch.url}
          </a>
          <span className="truncate text-xs text-muted-foreground">
            {watch.projectName} · {watch.note} · shipped {watch.shippedAt}
          </span>
          {problems.length > 0 && (
            <span className="text-xs text-destructive">
              {problems.join("; ")}
            </span>
          )}
        </span>
      </TableCell>
      <TableCell>
        <Badge variant={status.variant}>{status.label}</Badge>
      </TableCell>
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {watch.active ? `${watch.day} of ${watch.watchDays}` : "Done"}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {watch.traffic ? formatCount(watch.traffic.baseline.clicks) : "–"}
      </TableCell>
      <TableCell
        className={`text-right tabular-nums ${change === 0 ? "" : changeClass(change > 0)}`}
      >
        {watch.traffic ? formatCount(watch.traffic.current.clicks) : "–"}
      </TableCell>
      <TableCell className="text-right">
        <Button
          size="sm"
          variant="ghost"
          disabled={removing}
          onClick={onRemove}
        >
          Remove
        </Button>
      </TableCell>
    </TableRow>
  );
}
