export default function ForumThreadLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-loading-shell"
      className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8"
    >
      <span className="sr-only">Loading forum discussion</span>

      <div aria-hidden="true">
        {/* Back link bar */}
        <div className="mb-5">
          <div className="h-5 w-44 rounded bg-subtle motion-safe:animate-pulse" />
        </div>

        {/* Main thread card */}
        <div className="space-y-5 rounded-xl border border-line bg-surface p-6">
        <div className="flex flex-wrap items-center gap-2">
          <div className="h-5 w-24 rounded-full bg-subtle motion-safe:animate-pulse" />
          <div className="h-5 w-28 rounded-full bg-subtle motion-safe:animate-pulse" />
        </div>
        <div className="h-8 w-4/5 rounded-lg bg-subtle motion-safe:animate-pulse" />
        <div className="h-4 w-56 rounded bg-subtle motion-safe:animate-pulse" />
        <div className="space-y-2.5 border-t border-line pt-5">
          <div className="h-4 w-full rounded bg-subtle motion-safe:animate-pulse" />
          <div className="h-4 w-full rounded bg-subtle motion-safe:animate-pulse" />
          <div className="h-4 w-3/4 rounded bg-subtle motion-safe:animate-pulse" />
        </div>
        </div>

        {/* Replies stack */}
        <div className="mt-6 space-y-4">
        <div className="h-5 w-28 rounded bg-subtle motion-safe:animate-pulse" />
        {Array.from({ length: 3 }).map((_, idx) => (
          <div
            key={idx}
            className="space-y-3 rounded-xl border border-line bg-surface p-5"
          >
            <div className="h-4 w-40 rounded bg-subtle motion-safe:animate-pulse" />
            <div className="h-4 w-full rounded bg-subtle motion-safe:animate-pulse" />
            <div className="h-4 w-5/6 rounded bg-subtle motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}
