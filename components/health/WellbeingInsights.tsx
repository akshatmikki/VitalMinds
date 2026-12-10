'use client'
// "Wellbeing analysis" card on the Health page: scores for activity, sleep and
// digital balance, today's activity by hour, today's screen time by app, and
// personal insights — all from the automatically tracked rows in
// health_metrics (see lib/health/wellbeing.ts). Computed after mount because
// "today" depends on the phone's local time zone.
import { useEffect, useState } from 'react'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'
import { Brain, Footprints, Smartphone, AlertTriangle, CheckCircle2, Info, Unlock, MoonStar } from 'lucide-react'
import { analyzeWellbeing, formatMinutes, STEP_GOAL, type WellbeingReport, type WellbeingRow } from '@/lib/health/wellbeing'

const STEPS_COLOR = '#2B9E8A'
const TOOLTIP_STYLE = {
  background: '#FFFFFF',
  border: '1px solid #E8E4DF',
  borderRadius: 10,
  fontSize: 12,
  color: '#1C1A17',
  boxShadow: '0 4px 12px rgba(0,0,0,.08)',
}

function localKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function scoreTone(v: number) {
  return v >= 75 ? 'text-sage-600' : v >= 50 ? 'text-amber-600' : 'text-coral-600'
}

function ScoreTile({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="rounded-xl bg-warm-50 border border-warm-100 px-2 py-2.5 text-center">
      <p className="text-[9px] font-bold text-warm-400 uppercase tracking-wider">{label}</p>
      <p className={`text-xl font-bold ${value != null ? scoreTone(value) : 'text-warm-300'}`}>{value ?? '—'}</p>
    </div>
  )
}

const INSIGHT_ICON = {
  warn: { Icon: AlertTriangle, cls: 'text-amber-600', label: 'Needs attention' },
  info: { Icon: Info, cls: 'text-sky-600', label: 'Pattern' },
  good: { Icon: CheckCircle2, cls: 'text-sage-600', label: 'Going well' },
} as const

export default function WellbeingInsights({ history }: { history: WellbeingRow[] }) {
  const [data, setData] = useState<{ report: WellbeingReport; today: WellbeingRow | null } | null>(null)

  useEffect(() => {
    const today = history.find(r => r.date === localKey(new Date())) ?? null
    setData({ report: analyzeWellbeing(history), today })
  }, [history])

  if (!data) return null
  const { report, today } = data
  const overall = report.overall
  if (overall == null) return null

  const hourly = Array.isArray(today?.hourly_steps) && today!.hourly_steps!.length === 24
    ? today!.hourly_steps!.map((v, h) => ({ h, label: h % 6 === 0 ? `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'a' : 'p'}` : '', steps: v }))
    : null
  const stepsPct = today?.steps ? Math.min(100, Math.round((today.steps / STEP_GOAL) * 100)) : 0
  const apps = today?.app_usage?.apps?.slice(0, 5) ?? []
  const maxApp = Math.max(1, ...apps.map(a => a.min))

  return (
    <div className="glass rounded-2xl p-5 card-in">
      {/* Header + scores */}
      <div className="flex items-center gap-2 mb-1">
        <Brain className="w-4 h-4 text-lavender-500" />
        <h2 className="text-[11px] font-bold text-warm-500 uppercase tracking-widest">Wellbeing analysis</h2>
      </div>
      <p className="text-[11px] text-warm-400 mb-4">From your last 7 days of activity, sleep and phone use</p>

      <div className="flex items-center gap-4 mb-5">
        <div className="text-center shrink-0">
          <p className={`text-4xl font-bold ${scoreTone(overall)}`}>{overall}</p>
          <p className="text-[10px] text-warm-400">/100 overall</p>
        </div>
        <div className="grid grid-cols-3 gap-2 flex-1">
          <ScoreTile label="Activity" value={report.activity} />
          <ScoreTile label="Sleep" value={report.sleep} />
          <ScoreTile label="Digital" value={report.digital} />
        </div>
      </div>

      {/* Today's activity */}
      {today?.steps != null && (
        <div className="py-4 border-t border-warm-100">
          <div className="flex items-center gap-2 mb-2">
            <Footprints className="w-3.5 h-3.5 text-sage-500" />
            <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest">Today&apos;s activity</h3>
          </div>
          <div className="flex items-baseline justify-between mb-1.5">
            <p className="text-lg font-bold text-warm-900">
              {today.steps.toLocaleString()} <span className="text-xs font-medium text-warm-400">/ {STEP_GOAL.toLocaleString()} steps</span>
            </p>
            <p className="text-xs font-semibold text-warm-500">{stepsPct}%</p>
          </div>
          <div className="h-2 rounded-full bg-warm-100 overflow-hidden mb-3">
            <div className="h-full rounded-full bg-sage-500 transition-all duration-500" style={{ width: `${stepsPct}%` }} />
          </div>
          <div className="grid grid-cols-3 gap-2 text-center mb-3">
            <div>
              <p className="text-[9px] font-bold text-warm-400 uppercase tracking-wider">Distance</p>
              <p className="text-sm font-semibold text-warm-800">{today.distance_m != null ? `${(today.distance_m / 1000).toFixed(2)} km` : '—'}</p>
            </div>
            <div>
              <p className="text-[9px] font-bold text-warm-400 uppercase tracking-wider">Calories</p>
              <p className="text-sm font-semibold text-warm-800">{today.active_calories != null ? `${today.active_calories} kcal` : '—'}</p>
            </div>
            <div>
              <p className="text-[9px] font-bold text-warm-400 uppercase tracking-wider">Active</p>
              <p className="text-sm font-semibold text-warm-800">{today.active_minutes != null ? `${today.active_minutes} min` : '—'}</p>
            </div>
          </div>
          {today.activity_minutes && Object.keys(today.activity_minutes).length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-3" aria-label="Detected by your phone's motion sensors">
              {([['walking', '🚶 Walking'], ['running', '🏃 Running'], ['cycling', '🚴 Cycling'], ['vehicle', '🚗 In vehicle']] as const)
                .filter(([k]) => (today.activity_minutes as any)[k] > 0)
                .map(([k, label]) => (
                  <span key={k} className="px-2 py-0.5 rounded-full bg-warm-50 border border-warm-100 text-[11px] text-warm-600">
                    {label} {formatMinutes((today.activity_minutes as any)[k])}
                  </span>
                ))}
            </div>
          )}
          {hourly && (
            <>
              <p className="text-[10px] text-warm-400 mb-1">Steps by hour</p>
              <ResponsiveContainer width="100%" height={100}>
                <BarChart data={hourly} margin={{ top: 0, right: 0, bottom: 0, left: -24 }} barCategoryGap={2}>
                  <XAxis dataKey="label" interval={0} tick={{ fontSize: 10, fill: '#B5AEA6' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: '#B5AEA6' }} axisLine={false} tickLine={false} width={30} allowDecimals={false} />
                  <Tooltip
                    contentStyle={TOOLTIP_STYLE}
                    cursor={{ fill: 'rgba(0,0,0,0.04)' }}
                    labelFormatter={(_, p) => {
                      const h = (p?.[0]?.payload as any)?.h ?? 0
                      const f = (x: number) => `${x % 12 === 0 ? 12 : x % 12}${x < 12 ? 'am' : 'pm'}`
                      return `${f(h)}–${f((h + 1) % 24)}`
                    }}
                    formatter={(v: any) => [`${Number(v).toLocaleString()} steps`, '']}
                    separator=""
                  />
                  <Bar dataKey="steps" fill={STEPS_COLOR} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </>
          )}
        </div>
      )}

      {/* Today's screen time */}
      {today?.screen_time_min != null && (
        <div className="py-4 border-t border-warm-100">
          <div className="flex items-center gap-2 mb-2">
            <Smartphone className="w-3.5 h-3.5 text-lavender-500" />
            <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest">Today&apos;s phone use</h3>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center mb-3">
            <div>
              <p className="text-[9px] font-bold text-warm-400 uppercase tracking-wider">Screen time</p>
              <p className="text-sm font-semibold text-warm-800">{formatMinutes(today.screen_time_min)}</p>
            </div>
            <div>
              <p className="text-[9px] font-bold text-warm-400 uppercase tracking-wider flex items-center justify-center gap-1"><Unlock className="w-2.5 h-2.5" />Unlocks</p>
              <p className="text-sm font-semibold text-warm-800">{today.unlocks ?? '—'}</p>
            </div>
            <div>
              <p className="text-[9px] font-bold text-warm-400 uppercase tracking-wider flex items-center justify-center gap-1"><MoonStar className="w-2.5 h-2.5" />After 11pm</p>
              <p className="text-sm font-semibold text-warm-800">{today.night_screen_min != null ? formatMinutes(today.night_screen_min) : '—'}</p>
            </div>
          </div>
          {apps.length > 0 && (
            <ul className="space-y-1.5">
              {apps.map(a => (
                <li key={a.label} className="flex items-center gap-2" title={`${a.label}: ${formatMinutes(a.min)} (${a.category})`}>
                  <span className="text-[11px] text-warm-700 w-24 truncate shrink-0">{a.label}</span>
                  <div className="flex-1 h-1.5 bg-warm-100 rounded-full overflow-hidden">
                    <div className="h-full rounded-full bg-lavender-400" style={{ width: `${(a.min / maxApp) * 100}%` }} />
                  </div>
                  <span className="text-[10px] font-semibold text-warm-500 w-12 text-right shrink-0">{formatMinutes(a.min)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Insights */}
      {report.insights.length > 0 && (
        <div className="pt-4 border-t border-warm-100">
          <h3 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest mb-2">Insights</h3>
          <ul className="space-y-2.5">
            {report.insights.slice(0, 6).map(i => {
              const { Icon, cls, label } = INSIGHT_ICON[i.tone]
              return (
                <li key={i.title} className="flex items-start gap-2.5">
                  <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${cls}`} aria-label={label} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-warm-800">{i.title}</p>
                    <p className="text-xs text-warm-500 leading-relaxed">{i.detail}</p>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
