export default function SongsLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-loading-shell"
      className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8"
    >
      <span className="sr-only">Loading song database</span>

      <div aria-hidden="true">
        <div className="flex flex-col gap-3 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <div className="h-9 w-72 rounded-lg bg-subtle motion-safe:animate-pulse sm:h-10" />
          <div className="h-4 w-full max-w-xl rounded bg-subtle motion-safe:animate-pulse" />
        </div>
        <div className="h-8 w-28 rounded-lg border border-line bg-surface motion-safe:animate-pulse" />
      </div>

      {/* Game switcher pill strip */}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {Array.from({ length: 8 }).map((_, idx) => (
          <div
            key={idx}
            className="h-9 w-24 rounded-full border border-line bg-surface motion-safe:animate-pulse"
          />
        ))}
      </div>

      {/* Filter workbench */}
      <div className="mt-5 rounded-xl border border-line bg-subtle/60 p-4 space-y-3">
        <div className="h-4 w-32 rounded bg-subtle motion-safe:animate-pulse" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12">
          <div className="h-10 rounded-lg bg-surface sm:col-span-2 lg:col-span-4 motion-safe:animate-pulse" />
          <div className="h-10 rounded-lg bg-surface lg:col-span-2 motion-safe:animate-pulse" />
          <div className="h-10 rounded-lg bg-surface lg:col-span-2 motion-safe:animate-pulse" />
          <div className="h-10 rounded-lg bg-surface lg:col-span-2 motion-safe:animate-pulse" />
          <div className="h-10 rounded-lg bg-surface lg:col-span-2 motion-safe:animate-pulse" />
        </div>
      </div>

      {/* Song card grid */}
      <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div
            key={idx}
            className="space-y-3 rounded-xl border border-line bg-surface p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-2 flex-1">
                <div className="h-5 w-3/4 rounded bg-subtle motion-safe:animate-pulse" />
                <div className="h-3.5 w-1/2 rounded bg-subtle motion-safe:animate-pulse" />
              </div>
              <div className="h-6 w-16 rounded-full bg-subtle motion-safe:animate-pulse" />
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <div className="h-6 w-14 rounded-md bg-subtle motion-safe:animate-pulse" />
              <div className="h-6 w-14 rounded-md bg-subtle motion-safe:animate-pulse" />
              <div className="h-6 w-14 rounded-md bg-subtle motion-safe:animate-pulse" />
              <div className="h-6 w-14 rounded-md bg-subtle motion-safe:animate-pulse" />
            </div>
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}
