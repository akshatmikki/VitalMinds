// Shown instantly while a dashboard page's server data loads, so a tap in the
// nav responds immediately instead of waiting on the network.
export default function Loading() {
  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto animate-pulse" aria-busy="true" aria-label="Loading">
      <div className="h-3 w-28 rounded bg-warm-200 mb-3" />
      <div className="h-7 w-56 rounded-lg bg-warm-200 mb-6" />
      <div className="grid grid-cols-2 gap-3 mb-4">
        <div className="h-24 rounded-2xl bg-white border border-warm-100" />
        <div className="h-24 rounded-2xl bg-white border border-warm-100" />
      </div>
      <div className="h-44 rounded-2xl bg-white border border-warm-100 mb-4" />
      <div className="h-32 rounded-2xl bg-white border border-warm-100" />
    </div>
  )
}
