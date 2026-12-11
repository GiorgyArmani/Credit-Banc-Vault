import { Skeleton } from "@/components/ui/skeleton";

/**
 * Generic page placeholder for route-level loading.tsx files. Renders inside
 * each role's shell (which already supplies padding and the sidebar), so a
 * click shows this instantly instead of the old page sitting frozen while the
 * next one renders on the server.
 */
export function PageSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">Loading…</span>

      <div className="space-y-2">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="rounded-2xl border border-black/5 bg-white p-5">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-6 w-24" />
          </div>
        ))}
      </div>

      <div className="rounded-2xl border border-black/5 bg-white p-5 sm:p-6">
        <Skeleton className="h-5 w-40" />
        <div className="mt-4 divide-y divide-black/5">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="flex items-center gap-4 py-3">
              <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
              <Skeleton className="hidden h-6 w-20 rounded-full sm:block" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
