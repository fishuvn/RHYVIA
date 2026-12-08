export default function NewVenueLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-loading-shell"
      className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8"
    >
      <span className="sr-only">Loading add arcade form</span>

      <div aria-hidden="true" className="space-y-6">
        <div className="space-y-2">
          <div className="h-9 w-52 rounded-lg bg-subtle motion-safe:animate-pulse" />
          <div className="h-4 w-full max-w-xl rounded bg-subtle motion-safe:animate-pulse" />
        </div>

        <div className="space-y-5">
        <div className="space-y-4 rounded-xl border border-line bg-surface p-6">
          <div className="h-5 w-40 rounded bg-subtle motion-safe:animate-pulse" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="h-10 rounded-lg bg-subtle motion-safe:animate-pulse" />
            <div className="h-10 rounded-lg bg-subtle motion-safe:animate-pulse" />
            <div className="h-10 rounded-lg bg-subtle motion-safe:animate-pulse sm:col-span-2" />
          </div>
        </div>

        <div className="space-y-4 rounded-xl border border-line bg-surface p-6">
          <div className="h-5 w-44 rounded bg-subtle motion-safe:animate-pulse" />
          <div className="h-56 w-full rounded-lg bg-subtle motion-safe:animate-pulse" />
        </div>

        <div className="space-y-4 rounded-xl border border-line bg-surface p-6">
          <div className="h-5 w-36 rounded bg-subtle motion-safe:animate-pulse" />
          <div className="h-24 w-full rounded-lg bg-subtle motion-safe:animate-pulse" />
        </div>
      </div>
      </div>
    </div>
  );
}
