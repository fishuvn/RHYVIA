export default function ModLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-loading-shell"
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8"
    >
      <span className="sr-only">Loading moderation console</span>

      <div aria-hidden="true" className="space-y-6">
        <div className="space-y-2">
          <div className="h-9 w-64 rounded-lg bg-subtle motion-safe:animate-pulse" />
          <div className="h-4 w-full max-w-2xl rounded bg-subtle motion-safe:animate-pulse" />
        </div>

        {/* Tab bar */}
        <div className="flex flex-wrap gap-2 border-b border-line pb-3">
        {Array.from({ length: 5 }).map((_, idx) => (
          <div
            key={idx}
            className="h-9 w-32 rounded-lg bg-subtle motion-safe:animate-pulse"
          />
        ))}
      </div>

      {/* Queue cards */}
      <div className="space-y-4">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div
            key={idx}
            className="space-y-3 rounded-xl border border-line bg-surface p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="h-5 w-56 rounded bg-subtle motion-safe:animate-pulse" />
              <div className="flex gap-2">
                <div className="h-8 w-20 rounded-lg bg-subtle motion-safe:animate-pulse" />
                <div className="h-8 w-20 rounded-lg bg-subtle motion-safe:animate-pulse" />
              </div>
            </div>
            <div className="h-4 w-3/4 rounded bg-subtle motion-safe:animate-pulse" />
            <div className="h-3.5 w-1/2 rounded bg-subtle motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}
