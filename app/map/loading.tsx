export default function MapLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-loading-shell"
      className="relative flex h-[calc(100dvh-4rem)] w-full flex-col overflow-hidden bg-ground lg:flex-row"
    >
      <span className="sr-only">Loading arcade map</span>

      {/* Mobile header bar matching MapExplorer */}
      <div
        aria-hidden="true"
        className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2.5 lg:hidden"
      >
        <div className="h-5 w-36 rounded bg-subtle motion-safe:animate-pulse" />
        <div className="flex items-center gap-1.5">
          <div className="h-8 w-20 rounded-lg bg-subtle motion-safe:animate-pulse" />
          <div className="h-8 w-24 rounded-lg bg-subtle motion-safe:animate-pulse" />
        </div>
      </div>

      {/* Desktop sidebar matching lg:w-[420px] xl:w-[440px] */}
      <div
        aria-hidden="true"
        className="hidden flex-col border-r border-line bg-surface lg:flex lg:h-full lg:w-[420px] lg:shrink-0 xl:w-[440px]"
      >
        <div className="shrink-0 space-y-3 border-b border-line p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="h-6 w-40 rounded bg-subtle motion-safe:animate-pulse" />
            <div className="h-8 w-28 rounded-lg bg-subtle motion-safe:animate-pulse" />
          </div>
          <div className="h-10 w-full rounded-lg bg-subtle motion-safe:animate-pulse" />
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div
                key={idx}
                className="h-7 w-20 rounded-full bg-subtle motion-safe:animate-pulse"
              />
            ))}
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-hidden p-4">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div
              key={idx}
              className="space-y-2.5 rounded-xl border border-line bg-ground/60 p-3.5"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="h-4 w-44 rounded bg-subtle motion-safe:animate-pulse" />
                <div className="h-5 w-14 rounded-full bg-subtle motion-safe:animate-pulse" />
              </div>
              <div className="h-3.5 w-3/4 rounded bg-subtle motion-safe:animate-pulse" />
              <div className="flex gap-1.5">
                <div className="h-5 w-16 rounded-full bg-subtle motion-safe:animate-pulse" />
                <div className="h-5 w-20 rounded-full bg-subtle motion-safe:animate-pulse" />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* MapLibre canvas placeholder */}
      <div aria-hidden="true" className="relative flex-1 bg-subtle motion-safe:animate-pulse" />
    </div>
  );
}
