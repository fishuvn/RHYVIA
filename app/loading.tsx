export default function HomeLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-loading-shell"
      className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8"
    >
      <span className="sr-only">Loading RHYVIA home</span>

      <div aria-hidden="true">
        {/* Asymmetrical 12-column hero skeleton matching app/page.tsx */}
        <div className="grid grid-cols-1 items-center gap-10 py-10 sm:py-12 lg:grid-cols-12 lg:gap-12 lg:py-16">
          <div className="space-y-6 lg:col-span-6">
            <div className="space-y-3">
              <div className="h-11 w-4/5 rounded-lg bg-subtle motion-safe:animate-pulse sm:h-14" />
              <div className="h-11 w-3/5 rounded-lg bg-subtle motion-safe:animate-pulse sm:h-14" />
            </div>

            <div className="max-w-xl space-y-2">
              <div className="h-4 w-full rounded bg-subtle motion-safe:animate-pulse" />
              <div className="h-4 w-5/6 rounded bg-subtle motion-safe:animate-pulse" />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <div className="h-11 w-full rounded-lg bg-subtle motion-safe:animate-pulse sm:w-48" />
              <div className="h-11 w-full rounded-lg border border-line bg-surface motion-safe:animate-pulse sm:w-52" />
            </div>

            <div className="flex flex-wrap gap-2 pt-2">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-8 w-24 rounded-full border border-line bg-surface motion-safe:animate-pulse"
                />
              ))}
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="h-[340px] rounded-2xl border border-line bg-surface p-5 sm:h-[400px]">
              <div className="h-full w-full rounded-xl bg-subtle motion-safe:animate-pulse" />
            </div>
          </div>
        </div>

        {/* Capability & community pulse strip */}
        <div className="grid grid-cols-1 gap-8 border-t border-line py-12 md:grid-cols-3">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div key={idx} className="space-y-3">
              <div className="h-5 w-5 rounded bg-subtle motion-safe:animate-pulse" />
              <div className="h-5 w-44 rounded bg-subtle motion-safe:animate-pulse" />
              <div className="space-y-2">
                <div className="h-3.5 w-full rounded bg-subtle motion-safe:animate-pulse" />
                <div className="h-3.5 w-5/6 rounded bg-subtle motion-safe:animate-pulse" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
