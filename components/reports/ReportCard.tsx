'use client'
// One full weekly report. Charts are plain CSS bars (7 values each) — no chart
// library — so the page stays light in the phone app.
import { useState } from 'react'
import { formatDistanceToNow } from 'date-fns'
import { TrendingUp, TrendingDown, Minus, Lightbulb, Star, AlertTriangle, Info, CheckCircle2, Table2 } from 'lucide-react'
import type { ReportDetails, WeekStat } from '@/lib/reports/weekly'
import { formatMinutes } from '@/lib/health/wellbeing'
import { getMoodEmoji } from '@/lib/utils'

export type ReportRow = {
  id: string
  week_start: string
  narrative: string
  highlights: string[] | null
  avg_mood: number | null
  avg_sleep: number | null
  wellness_score: number | null
  created_at?: string
  updated_at?: string | null
  details?: ReportDetails | null
}

export function rangeLabel(r: ReportRow) {
  const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return r.details?.range ? `${fmt(r.details.range.start)} – ${fmt(r.details.range.end)}` : `Week of ${fmt(r.week_start)}`
}

const dayLetter = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'narrow' })
const dayName = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' })
const scoreTone = (v: number) => (v >= 75 ? 'text-sage-600' : v >= 50 ? 'text-amber-600' : 'text-coral-600')

type StatDef = {
  key: keyof ReportDetails['stats']
  label: string
  fmt: (v: number) => string
  higherIsBetter: boolean
}
const STATS: StatDef[] = [
  { key: 'steps', label: 'Steps / day', fmt: v => v.toLocaleString(), higherIsBetter: true },
  { key: 'activeMinTotal', label: 'Active min', fmt: v => `${v}`, higherIsBetter: true },
  { key: 'sleep', label: 'Sleep', fmt: v => `${v}h`, higherIsBetter: true },
  { key: 'mood', label: 'Mood', fmt: v => `${v}/10`, higherIsBetter: true },
  { key: 'screenMin', label: 'Screen / day', fmt: v => formatMinutes(v), higherIsBetter: false },
  { key: 'unlocks', label: 'Unlocks / day', fmt: v => `${v}`, higherIsBetter: false },
  { key: 'habitRate', label: 'Habits done', fmt: v => `${v}%`, higherIsBetter: true },
  { key: 'waterMl', label: 'Water / day', fmt: v => `${(v / 1000).toFixed(1)}L`, higherIsBetter: true },
  { key: 'journalCount', label: 'Journal entries', fmt: v => `${v}`, higherIsBetter: true },
  { key: 'calories', label: 'Food / day', fmt: v => `${v} kcal`, higherIsBetter: true },
]

function Delta({ stat, higherIsBetter }: { stat: WeekStat; higherIsBetter: boolean }) {
  if (stat.value == null || stat.prev == null || stat.prev === 0) return null
  const pct = Math.round(((stat.value - stat.prev) / Math.abs(stat.prev)) * 100)
  if (Math.abs(pct) < 3) return <span className="flex items-center gap-0.5 text-[10px] text-warm-400"><Minus className="w-3 h-3" />same</span>
  const good = pct > 0 === higherIsBetter
  const Icon = pct > 0 ? TrendingUp : TrendingDown
  return (
    <span className={`flex items-center gap-0.5 text-[10px] font-semibold ${good ? 'text-sage-600' : 'text-coral-600'}`}>
      <Icon className="w-3 h-3" />{pct > 0 ? '+' : ''}{pct}%
    </span>
  )
}

function MiniBars({ title, days, value, fmt, color }: {
  title: string
  days: ReportDetails['days']
  value: (d: ReportDetails['days'][number]) => number | null
  fmt: (v: number) => string
  color: string
}) {
  const [sel, setSel] = useState<number | null>(null)
  const vals = days.map(value)
  if (vals.every(v => v == null)) return null
  const max = Math.max(1, ...vals.map(v => v ?? 0))
  const shown = sel != null ? sel : null
  return (
    <div>
      <div className="flex items-baseline justify-between mb-1.5">
        <p className="text-[10px] font-bold text-warm-400 uppercase tracking-wider">{title}</p>
        <p className="text-[10px] text-warm-500 h-3.5">
          {shown != null ? `${dayName(days[shown].date)}: ${vals[shown] != null ? fmt(vals[shown]!) : 'no data'}` : ''}
        </p>
      </div>
      <div className="flex items-end gap-1 h-14" role="list" aria-label={title}>
        {days.map((d, i) => {
          const v = vals[i]
          return (
            <button
              key={d.date}
              type="button"
              role="listitem"
              aria-label={`${dayName(d.date)}: ${v != null ? fmt(v) : 'no data'}`}
              title={`${dayName(d.date)}: ${v != null ? fmt(v) : 'no data'}`}
              onClick={() => setSel(sel === i ? null : i)}
              onMouseEnter={() => setSel(i)}
              onMouseLeave={() => setSel(null)}
              className="flex-1 h-full flex items-end"
            >
              <span
                className={`w-full rounded-t-[4px] transition-opacity ${v == null ? 'bg-warm-100' : color} ${sel != null && sel !== i ? 'opacity-40' : ''}`}
                style={{ height: v == null ? '3px' : `${Math.max(6, (v / max) * 100)}%` }}
              />
            </button>
          )
        })}
      </div>
      <div className="flex gap-1 mt-1">
        {days.map(d => <span key={d.date} className="flex-1 text-center text-[9px] text-warm-400">{dayLetter(d.date)}</span>)}
      </div>
    </div>
  )
}

const TONE = {
  warn: { Icon: AlertTriangle, cls: 'text-amber-600', label: 'Needs attention' },
  info: { Icon: Info, cls: 'text-sky-600', label: 'Pattern' },
  good: { Icon: CheckCircle2, cls: 'text-sage-600', label: 'Going well' },
} as const

export default function ReportCard({ report }: { report: ReportRow }) {
  const [showTable, setShowTable] = useState(false)
  const d = report.details
  const updated = report.updated_at ?? report.created_at

  return (
    <article className="glass rounded-2xl p-5 card-in">
      {/* Header */}
      <div className="flex items-start justify-between mb-3">
        <div>
          <p className="text-[10px] font-bold text-warm-400 uppercase tracking-widest">{rangeLabel(report)}</p>
          {updated && <p className="text-[10px] text-warm-300 mt-0.5">Updated {formatDistanceToNow(new Date(updated), { addSuffix: true })}</p>}
        </div>
        {report.wellness_score != null && (
          <div className="text-right">
            <p className={`text-3xl font-bold leading-none ${scoreTone(report.wellness_score)}`}>{report.wellness_score}</p>
            <p className="text-[10px] text-warm-400">wellbeing</p>
          </div>
        )}
      </div>

      <p className="text-sm text-warm-700 leading-relaxed">{report.narrative}</p>

      {/* Legacy reports (before the full report) only have highlights. */}
      {!d && report.highlights && report.highlights.length > 0 && (
        <ul className="space-y-1.5 mt-3">
          {report.highlights.map((h, i) => (
            <li key={i} className="flex items-start gap-2 text-xs text-warm-500"><span className="text-sage-400 mt-0.5 shrink-0">•</span>{h}</li>
          ))}
        </ul>
      )}

      {d && (
        <>
          {/* Scores */}
          {d.wellbeing.overall != null && (
            <div className="grid grid-cols-3 gap-2 mt-4">
              {([['Activity', d.wellbeing.activity], ['Sleep', d.wellbeing.sleep], ['Digital', d.wellbeing.digital]] as const).map(([label, v]) => (
                <div key={label} className="rounded-xl bg-warm-50 border border-warm-100 py-2 text-center">
                  <p className="text-[9px] font-bold text-warm-400 uppercase tracking-wider">{label}</p>
                  <p className={`text-lg font-bold ${v != null ? scoreTone(v) : 'text-warm-300'}`}>{v ?? '—'}</p>
                </div>
              ))}
            </div>
          )}

          {/* Week at a glance */}
          <section className="mt-5">
            <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest mb-2">Week at a glance <span className="normal-case font-medium tracking-normal">· vs previous 7 days</span></h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {STATS.filter(s => d.stats[s.key] && (d.stats[s.key] as WeekStat).value != null).map(s => {
                const stat = d.stats[s.key] as WeekStat
                return (
                  <div key={s.key} className="rounded-xl border border-warm-100 px-3 py-2">
                    <p className="text-[9px] font-bold text-warm-400 uppercase tracking-wider">{s.label}</p>
                    <div className="flex items-baseline justify-between gap-1">
                      <p className="text-sm font-bold text-warm-800">{s.fmt(stat.value!)}</p>
                      <Delta stat={stat} higherIsBetter={s.higherIsBetter} />
                    </div>
                  </div>
                )
              })}
            </div>
          </section>

          {/* Day by day */}
          <section className="mt-5">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest">Day by day</h3>
              <button type="button" onClick={() => setShowTable(t => !t)} className="flex items-center gap-1 text-[11px] text-sage-600 font-semibold">
                <Table2 className="w-3.5 h-3.5" />{showTable ? 'Charts' : 'Table'}
              </button>
            </div>
            {showTable ? (
              <div className="overflow-x-auto">
                <table className="w-full text-[11px] text-warm-600">
                  <thead>
                    <tr className="text-warm-400 text-left">
                      <th className="py-1 pr-2 font-semibold">Day</th><th className="pr-2 font-semibold">Steps</th><th className="pr-2 font-semibold">Sleep</th>
                      <th className="pr-2 font-semibold">Mood</th><th className="pr-2 font-semibold">Screen</th><th className="font-semibold">Habits</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.days.map(day => (
                      <tr key={day.date} className="border-t border-warm-100">
                        <td className="py-1.5 pr-2">{new Date(`${day.date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' })}</td>
                        <td className="pr-2">{day.steps?.toLocaleString() ?? '–'}</td>
                        <td className="pr-2">{day.sleep != null ? `${day.sleep}h` : '–'}</td>
                        <td className="pr-2">{day.mood != null ? `${day.mood}` : '–'}</td>
                        <td className="pr-2">{day.screenMin != null ? formatMinutes(day.screenMin) : '–'}</td>
                        <td>{day.habitsDone}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                <MiniBars title="Steps" days={d.days} value={x => x.steps} fmt={v => `${v.toLocaleString()} steps`} color="bg-sage-500" />
                <MiniBars title="Sleep" days={d.days} value={x => x.sleep} fmt={v => `${v}h`} color="bg-lavender-400" />
                <MiniBars title="Mood" days={d.days} value={x => x.mood} fmt={v => `${v}/10`} color="bg-amber-400" />
                <MiniBars title="Screen time" days={d.days} value={x => x.screenMin} fmt={v => formatMinutes(v)} color="bg-sky-400" />
              </div>
            )}
            {(d.bestDay || d.toughestDay) && (
              <p className="text-xs text-warm-500 mt-3">
                {d.bestDay && <>Best day: <b>{dayName(d.bestDay.date)}</b> {getMoodEmoji(d.bestDay.mood)} {d.bestDay.mood}/10. </>}
                {d.toughestDay && <>Toughest: <b>{dayName(d.toughestDay.date)}</b> {getMoodEmoji(d.toughestDay.mood)} {d.toughestDay.mood}/10.</>}
              </p>
            )}
          </section>

          {/* Highlights */}
          {report.highlights && report.highlights.length > 0 && (
            <section className="mt-5">
              <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest mb-2">Highlights</h3>
              <ul className="space-y-1.5">
                {report.highlights.map((h, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm text-warm-700"><Star className="w-3.5 h-3.5 text-amber-500 mt-0.5 shrink-0" />{h}</li>
                ))}
              </ul>
            </section>
          )}

          {/* Patterns */}
          {d.wellbeing.insights.length > 0 && (
            <section className="mt-5">
              <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest mb-2">Patterns we noticed</h3>
              <ul className="space-y-2">
                {d.wellbeing.insights.map(i => {
                  const { Icon, cls, label } = TONE[i.tone]
                  return (
                    <li key={i.title} className="flex items-start gap-2">
                      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${cls}`} aria-label={label} />
                      <p className="text-xs text-warm-600 leading-relaxed"><b className="text-warm-800">{i.title}.</b> {i.detail}</p>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {/* Habits / emotions / apps */}
          {d.habits.length > 0 && (
            <section className="mt-5">
              <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest mb-2">Habits</h3>
              <ul className="space-y-1.5">
                {d.habits.map(h => (
                  <li key={h.name} className="flex items-center gap-2">
                    <span className="text-xs text-warm-700 w-32 truncate shrink-0">{h.icon} {h.name}</span>
                    <div className="flex-1 h-1.5 bg-warm-100 rounded-full overflow-hidden">
                      <div className="h-full rounded-full bg-sage-400" style={{ width: `${(h.done / 7) * 100}%` }} />
                    </div>
                    <span className="text-[10px] font-semibold text-warm-500 w-8 text-right">{h.done}/7</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(d.emotions.length > 0 || d.topApps.length > 0) && (
            <section className="mt-5 grid sm:grid-cols-2 gap-4">
              {d.emotions.length > 0 && (
                <div>
                  <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest mb-2">Emotions</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {d.emotions.map(e => (
                      <span key={e.tag} className="px-2 py-0.5 rounded-full bg-lavender-50 border border-lavender-200 text-[11px] text-lavender-700">
                        {e.tag} · {e.count}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {d.topApps.length > 0 && (
                <div>
                  <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest mb-2">Most-used apps</h3>
                  <ul className="space-y-1">
                    {d.topApps.map(a => (
                      <li key={a.label} className="flex justify-between text-xs text-warm-600">
                        <span className="truncate">{a.label}</span>
                        <span className="text-warm-400 shrink-0 ml-2">{formatMinutes(a.minPerDay)}/day</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {/* Recommendations */}
          {d.recommendations.length > 0 && (
            <section className="mt-5 rounded-xl bg-sage-50 border border-sage-200 p-4">
              <h3 className="flex items-center gap-1.5 text-[11px] font-bold text-sage-700 uppercase tracking-widest mb-2">
                <Lightbulb className="w-3.5 h-3.5" />For next week
              </h3>
              <ol className="space-y-1.5 list-decimal list-inside">
                {d.recommendations.map((r, i) => <li key={i} className="text-sm text-warm-700">{r}</li>)}
              </ol>
            </section>
          )}
        </>
      )}
    </article>
  )
}
