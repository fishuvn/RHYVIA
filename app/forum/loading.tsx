export default function ForumLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-loading-shell"
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8"
    >
      <span className="sr-only">Loading community forum</span>

      <div aria-hidden="true">
        <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-2">
            <div className="h-9 w-64 rounded-lg bg-subtle motion-safe:animate-pulse sm:h-10" />
            <div className="h-4 w-full max-w-lg rounded bg-subtle motion-safe:animate-pulse" />
          </div>
          <div className="h-10 w-36 shrink-0 rounded-lg bg-subtle motion-safe:animate-pulse" />
        </div>

        <div className="mt-6 space-y-5">
        {/* Category pills */}
        <div className="flex flex-wrap gap-2">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-8 w-24 rounded-full border border-line bg-surface motion-safe:animate-pulse"
            />
          ))}
        </div>

        {/* Filter bar */}
        <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3 sm:flex-row">
          <div className="h-10 flex-1 rounded-lg bg-subtle motion-safe:animate-pulse" />
          <div className="h-10 w-full rounded-lg bg-subtle motion-safe:animate-pulse sm:w-44" />
          <div className="h-10 w-full rounded-lg bg-subtle motion-safe:animate-pulse sm:w-36" />
        </div>

        {/* Thread cards */}
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div
              key={idx}
              className="space-y-3 rounded-xl border border-line bg-surface p-5"
            >
              <div className="flex items-center gap-2">
                <div className="h-5 w-20 rounded-full bg-subtle motion-safe:animate-pulse" />
                <div className="h-5 w-24 rounded-full bg-subtle motion-safe:animate-pulse" />
              </div>
              <div className="h-5 w-3/4 rounded bg-subtle motion-safe:animate-pulse" />
              <div className="h-4 w-1/2 rounded bg-subtle motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      </div>
      </div>
    </div>
  );
}
