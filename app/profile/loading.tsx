export default function ProfileLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-loading-shell"
      className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8"
    >
      <span className="sr-only">Loading profile</span>

      <div aria-hidden="true" className="space-y-8">
        {/* Profile header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          <div className="h-9 w-56 rounded-lg bg-subtle motion-safe:animate-pulse" />
          <div className="h-4 w-44 rounded bg-subtle motion-safe:animate-pulse" />
        </div>
        <div className="h-6 w-20 rounded-full bg-subtle motion-safe:animate-pulse" />
      </div>

      {/* Tab bar */}
      <div className="space-y-6">
        <div className="flex flex-wrap gap-1.5 border-b border-line pb-3">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="h-9 w-28 rounded-lg bg-subtle motion-safe:animate-pulse"
            />
          ))}
        </div>

        {/* 8 / 4 grid matching ProfileWorkspace Info tab */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-xl border border-line bg-surface p-6 lg:col-span-8">
            <div className="h-6 w-48 rounded bg-subtle motion-safe:animate-pulse" />
            <div className="space-y-3">
              <div className="h-10 w-full rounded-lg bg-subtle motion-safe:animate-pulse" />
              <div className="h-10 w-full rounded-lg bg-subtle motion-safe:animate-pulse" />
              <div className="h-24 w-full rounded-lg bg-subtle motion-safe:animate-pulse" />
            </div>
          </div>

          <div className="h-fit space-y-4 rounded-xl border border-line bg-surface p-6 lg:col-span-4">
            <div className="h-5 w-36 rounded bg-subtle motion-safe:animate-pulse" />
            <div className="space-y-3">
              <div className="h-4 w-full rounded bg-subtle motion-safe:animate-pulse" />
              <div className="h-4 w-3/4 rounded bg-subtle motion-safe:animate-pulse" />
              <div className="h-4 w-5/6 rounded bg-subtle motion-safe:animate-pulse" />
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}
