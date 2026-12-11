import { formatCount } from "@/client/features/search-performance/SearchPerformanceColumns";

export function changeClass(improved: boolean): string {
  return improved
    ? "text-green-700 dark:text-success"
    : "text-red-700 dark:text-destructive";
}

/** A change in clicks with its sign, for example +137 or −21. */
export function formatClickChange(change: number): string {
  return `${change >= 0 ? "+" : "−"}${formatCount(Math.abs(change))}`;
}
