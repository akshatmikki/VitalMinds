'use client'
// Weekly reports: generate / regenerate in place (fetch, not a form post, so
// the page never navigates to raw JSON), newest report expanded, older ones
// collapsed until tapped.
import { useState } from 'react'
import { Sparkles, RefreshCw, Loader2, ChevronDown } from 'lucide-react'
import ReportCard, { rangeLabel, type ReportRow } from '@/components/reports/ReportCard'

function localToday() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function ReportsClient({ initialReports }: { initialReports: ReportRow[] }) {
  const [reports, setReports] = useState<ReportRow[]>(initialReports)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(initialReports[0]?.id ?? null)

  async function generate() {
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/weekly-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ today: localToday(), tzOffset: new Date().getTimezoneOffset() }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || !json.report) throw new Error(json.error || `Something went wrong (${res.status}).`)
      const r: ReportRow = json.report
      setReports(prev => [r, ...prev.filter(p => p.week_start !== r.week_start)]
        .sort((a, b) => b.week_start.localeCompare(a.week_start)))
      setOpen(r.id)
    } catch (e: any) {
      setError(e?.message === 'Failed to fetch' ? 'No connection. Check your internet and try again.' : e?.message)
    } finally {
      setBusy(false)
    }
  }

  const latestIsThisWeek = reports[0] && Date.now() - Date.parse(reports[0].week_start) < 7 * 86_400_000

  return (
    <div className="p-4 sm:p-5 max-w-2xl mx-auto">
      <div className="flex items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-xl font-bold text-warm-900">Weekly Reports</h1>
          <p className="text-sm text-warm-400 mt-0.5">Your full wellness review, written by AI from your data</p>
        </div>
        <button
          type="button"
          onClick={generate}
          disabled={busy}
          className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold bg-lavender-50 text-lavender-700 border border-lavender-200 hover:bg-lavender-100 transition-colors disabled:opacity-60 shrink-0"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          {busy ? 'Generating…' : latestIsThisWeek ? 'Refresh report' : 'Generate report'}
        </button>
      </div>

      {busy && (
        <div className="glass rounded-2xl p-5 mb-4 flex items-center gap-3 card-in">
          <Loader2 className="w-5 h-5 animate-spin text-lavender-500 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-warm-800">Analysing your week…</p>
            <p className="text-xs text-warm-400">Activity, sleep, mood, phone use and habits. This takes about 10 seconds.</p>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-2xl p-4 mb-4 bg-coral-50 border border-coral-200 text-sm text-coral-700" role="alert">
          {error}
        </div>
      )}

      {reports.length === 0 && !busy ? (
        <div className="glass rounded-2xl p-10 text-center">
          <Sparkles className="w-8 h-8 text-lavender-400 mx-auto mb-3" />
          <p className="text-warm-500 font-medium">No reports yet</p>
          <p className="text-sm text-warm-300 mt-1 mb-4">Get a full review of your last 7 days: activity, sleep, mood, screen time and habits.</p>
          <button type="button" onClick={generate} className="px-4 py-2.5 mood-submit-btn text-sm">Generate my first report</button>
        </div>
      ) : (
        <div className="space-y-4">
          {reports.map(r => open === r.id ? (
            <ReportCard key={r.id} report={r} />
          ) : (
            <button
              key={r.id}
              type="button"
              onClick={() => setOpen(r.id)}
              className="w-full glass rounded-2xl px-5 py-4 flex items-center justify-between text-left hover:bg-warm-50 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-[10px] font-bold text-warm-400 uppercase tracking-widest">
                  {rangeLabel(r)}
                </p>
                <p className="text-sm text-warm-600 truncate mt-0.5">{r.narrative}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0 ml-3">
                {r.wellness_score != null && <span className="text-sm font-bold text-sage-600">{r.wellness_score}</span>}
                <ChevronDown className="w-4 h-4 text-warm-400" />
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

