'use client'
// Sleep / steps / water history bar charts on the Health page. Split out so
// recharts only downloads after the page has painted.
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'
import { format } from 'date-fns'
import { TrendingUp } from 'lucide-react'

const CHART_COLORS = { sleep: '#7C6FCD', steps: '#2B9E8A', water: '#44BDA6' }

const TOOLTIP_STYLE = {
  background: '#FFFFFF',
  border: '1px solid #E8E4DF',
  borderRadius: 10,
  fontSize: 12,
  color: '#1C1A17',
  boxShadow: '0 4px 12px rgba(0,0,0,.08)',
}

export default function HistoryCharts({ history }: { history: any[] }) {
  const chartData = history.slice().reverse().map((d: any) => ({
    date:  format(new Date(d.date), 'MMM d'),
    sleep: d.sleep_hours,
    steps: d.steps ? Math.round(d.steps / 1000 * 10) / 10 : null,
    water: d.water_ml ? Math.round(d.water_ml / 100) / 10 : null,
  }))

  const CHARTS = [
    { key: 'sleep', label: '😴  Sleep (hours)',     color: CHART_COLORS.sleep, iconClass: 'text-lavender-500', fmt: (v: any) => [`${v}h`, 'Sleep'] },
    { key: 'steps', label: '🚶  Steps (thousands)', color: CHART_COLORS.steps, iconClass: 'text-sage-500',     fmt: (v: any) => [`${v}k`, 'Steps'] },
    { key: 'water', label: '💧  Water (litres)',     color: CHART_COLORS.water, iconClass: 'text-sage-400',     fmt: (v: any) => [`${v}L`, 'Water'] },
  ]

  return (
    <div className="space-y-4">
          {CHARTS.map((chart, i) => (
            <div key={chart.key} className={`glass rounded-2xl p-5 card-in stagger-${i + 3}`}>
              <div className="flex items-center gap-2 mb-4">
                <TrendingUp className={`w-3.5 h-3.5 ${chart.iconClass}`} />
                <h2 className="text-[11px] font-bold text-warm-400 uppercase tracking-widest">{chart.label}</h2>
              </div>
              <ResponsiveContainer width="100%" height={120}>
                <BarChart data={chartData} margin={{ top: 0, right: 0, bottom: 0, left: -20 }}>
                  <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#B5AEA6' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: '#B5AEA6' }} axisLine={false} tickLine={false} width={20} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} formatter={chart.fmt} />
                  <Bar dataKey={chart.key} fill={chart.color} radius={[4, 4, 0, 0]} opacity={0.85} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ))}
        </div>
  )
}
