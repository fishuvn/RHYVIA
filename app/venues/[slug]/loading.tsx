export default function VenueDetailLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-loading-shell"
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8"
    >
      <span className="sr-only">Loading venue details</span>

      <div aria-hidden="true" className="space-y-8">
        {/* Venue header */}
        <div className="space-y-4">
        <div className="h-5 w-28 rounded bg-subtle motion-safe:animate-pulse" />

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="h-9 w-72 rounded-lg bg-subtle motion-safe:animate-pulse sm:h-10" />
              <div className="h-6 w-20 rounded-full bg-subtle motion-safe:animate-pulse" />
              <div className="h-6 w-16 rounded-full bg-subtle motion-safe:animate-pulse" />
            </div>
            <div className="h-4 w-80 rounded bg-subtle motion-safe:animate-pulse" />
            <div className="h-3.5 w-60 rounded bg-subtle motion-safe:animate-pulse" />
          </div>

          <div className="h-9 w-40 rounded-lg border border-line bg-surface motion-safe:animate-pulse" />
        </div>
      </div>

      {/* Gallery / tab bar */}
      <div className="space-y-5">
        <div className="flex flex-wrap gap-2 border-b border-line pb-3">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="h-9 w-28 rounded-lg bg-subtle motion-safe:animate-pulse"
            />
          ))}
        </div>

        {/* Cabinet grid */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="space-y-3 rounded-xl border border-line bg-surface p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="h-5 w-36 rounded bg-subtle motion-safe:animate-pulse" />
                <div className="h-5 w-16 rounded-full bg-subtle motion-safe:animate-pulse" />
              </div>
              <div className="h-4 w-2/3 rounded bg-subtle motion-safe:animate-pulse" />
              <div className="h-4 w-1/2 rounded bg-subtle motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      </div>
      </div>
    </div>
  );
}
