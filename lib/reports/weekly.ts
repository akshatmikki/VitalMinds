// Builds the full weekly wellness report: the last 7 local days of activity,
// sleep, mood, phone use, habits and journaling, compared with the 7 days
// before, plus the wellbeing analysis. The AI only writes the narrative and
// recommendations on top of these numbers (see generateWeeklyInsight).
import type { SupabaseClient } from '@supabase/supabase-js'
import { analyzeWellbeing, type Insight } from '@/lib/health/wellbeing'

export type ReportDay = {
  date: string
  steps: number | null
  sleep: number | null
  mood: number | null
  screenMin: number | null
  activeMin: number | null
  waterMl: number | null
  habitsDone: number
}

export type WeekStat = { value: number | null; prev: number | null }

export type ReportDetails = {
  version: 1
  range: { start: string; end: string }
  days: ReportDay[]
  stats: {
    steps: WeekStat
    sleep: WeekStat
    mood: WeekStat
    screenMin: WeekStat
    unlocks: WeekStat
    activeMinTotal: WeekStat
    waterMl: WeekStat
    calories: WeekStat
    habitRate: WeekStat          // % of habit check-ins completed
    journalCount: WeekStat
    moodLogs: number
  }
  habits: Array<{ name: string; icon: string | null; done: number }>
  emotions: Array<{ tag: string; count: number }>
  topApps: Array<{ label: string; category: string; minPerDay: number }>
  wellbeing: { overall: number | null; activity: number | null; sleep: number | null; digital: number | null; insights: Insight[] }
  bestDay: { date: string; mood: number } | null
  toughestDay: { date: string; mood: number } | null
  recommendations: string[]
}

/** Add `n` days to a YYYY-MM-DD string (calendar math in UTC, so no DST surprises). */
export function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Monday of the week containing `date` — the key a week's report is stored under. */
export function weekKey(date: string) {
  const d = new Date(`${date}T00:00:00Z`)
  const dow = (d.getUTCDay() + 6) % 7 // Monday = 0
  return addDays(date, -dow)
}

const avg = (xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === 'number' && !isNaN(x))
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
}
const total = (xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === 'number' && !isNaN(x))
  return v.length ? v.reduce((a, b) => a + b, 0) : null
}
const round = (n: number | null, digits = 0) => (n == null ? null : Math.round(n * 10 ** digits) / 10 ** digits)

/**
 * today: the user's local date (YYYY-MM-DD). tzOffsetMin: Date#getTimezoneOffset()
 * from the user's device, used to put mood check-ins on the right local day.
 */
export async function buildWeeklyReport(supabase: SupabaseClient, userId: string, today: string, tzOffsetMin: number) {
  const start = addDays(today, -6)
  const prevStart = addDays(today, -13)
  // Timestamps covering both weeks in the user's local time.
  const sinceIso = new Date(Date.parse(`${prevStart}T00:00:00Z`) + tzOffsetMin * 60_000).toISOString()
  const toLocalDate = (iso: string) => new Date(Date.parse(iso) - tzOffsetMin * 60_000).toISOString().slice(0, 10)

  const [
    { data: profile },
    { data: moods },
    { data: metrics },
    { data: habits },
    { data: habitLogs },
    { data: journals },
  ] = await Promise.all([
    supabase.from('profiles').select('full_name, goals').eq('id', userId).single(),
    supabase.from('mood_logs').select('score, emotion_tags, logged_at').eq('user_id', userId).gte('logged_at', sinceIso),
    supabase.from('health_metrics').select('*').eq('user_id', userId).gte('date', prevStart).lte('date', today),
    supabase.from('habits').select('id, name, icon').eq('user_id', userId).eq('is_active', true),
    supabase.from('habit_logs').select('habit_id, logged_date').eq('user_id', userId)
      .gte('logged_date', prevStart).lte('logged_date', today).eq('completed', true),
    supabase.from('journal_entries').select('created_at').eq('user_id', userId).gte('created_at', sinceIso),
  ])

  const inWeek = (d: string) => d >= start && d <= today
  const inPrev = (d: string) => d >= prevStart && d < start

  const metricsByDate = new Map<string, any>((metrics ?? []).map((m: any) => [m.date, m]))
  const moodByDate = new Map<string, number[]>()
  for (const m of moods ?? []) {
    const d = toLocalDate(m.logged_at)
    moodByDate.set(d, [...(moodByDate.get(d) ?? []), m.score])
  }
  const habitsByDate = new Map<string, number>()
  for (const l of habitLogs ?? []) habitsByDate.set(l.logged_date, (habitsByDate.get(l.logged_date) ?? 0) + 1)

  const dayList = (from: string) => Array.from({ length: 7 }, (_, i) => addDays(from, i))
  const toDay = (date: string): ReportDay => {
    const m = metricsByDate.get(date)
    return {
      date,
      steps: m?.steps ?? null,
      sleep: m?.sleep_hours != null ? Number(m.sleep_hours) : null,
      mood: round(avg(moodByDate.get(date) ?? []), 1),
      screenMin: m?.screen_time_min ?? null,
      activeMin: m?.active_minutes ?? null,
      waterMl: m?.water_ml ?? null,
      habitsDone: habitsByDate.get(date) ?? 0,
    }
  }
  const days = dayList(start).map(toDay)
  const prevDays = dayList(prevStart).map(toDay)

  const calories = (date: string) => {
    const n = metricsByDate.get(date)?.nutrition
    return Array.isArray(n) && n.length ? n.reduce((s: number, e: any) => s + (Number(e.calories) || 0), 0) : null
  }
  const unlocks = (date: string) => metricsByDate.get(date)?.unlocks ?? null
  const habitCount = habits?.length ?? 0
  const habitRate = (ds: ReportDay[]) => habitCount ? Math.round((ds.reduce((s, d) => s + d.habitsDone, 0) / (habitCount * 7)) * 100) : null
  const weekMoods = (moods ?? []).filter((m: any) => inWeek(toLocalDate(m.logged_at)))

  const stat = (f: (ds: ReportDay[]) => number | null): WeekStat => ({ value: f(days), prev: f(prevDays) })

  const stats: ReportDetails['stats'] = {
    steps: stat(ds => round(avg(ds.map(d => d.steps)))),
    sleep: stat(ds => round(avg(ds.map(d => d.sleep)), 1)),
    mood: stat(ds => round(avg(ds.map(d => d.mood)), 1)),
    screenMin: stat(ds => round(avg(ds.map(d => d.screenMin)))),
    unlocks: stat(ds => round(avg(ds.map(d => unlocks(d.date))))),
    activeMinTotal: stat(ds => total(ds.map(d => d.activeMin))),
    waterMl: stat(ds => round(avg(ds.map(d => d.waterMl)))),
    calories: stat(ds => round(avg(ds.map(d => calories(d.date))))),
    habitRate: stat(habitRate),
    journalCount: {
      value: (journals ?? []).filter((j: any) => inWeek(toLocalDate(j.created_at))).length,
      prev: (journals ?? []).filter((j: any) => inPrev(toLocalDate(j.created_at))).length,
    },
    moodLogs: weekMoods.length,
  }

  const habitDetail = (habits ?? []).map((h: any) => ({
    name: h.name,
    icon: h.icon ?? null,
    done: (habitLogs ?? []).filter((l: any) => l.habit_id === h.id && inWeek(l.logged_date)).length,
  })).sort((a, b) => b.done - a.done)

  const emotionCounts: Record<string, number> = {}
  for (const m of weekMoods) for (const t of (m.emotion_tags ?? []) as string[]) emotionCounts[t] = (emotionCounts[t] ?? 0) + 1
  const emotions = Object.entries(emotionCounts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([tag, count]) => ({ tag, count }))

  const appTotals: Record<string, { label: string; category: string; min: number }> = {}
  let appDays = 0
  for (const d of days) {
    const apps = metricsByDate.get(d.date)?.app_usage?.apps
    if (!Array.isArray(apps)) continue
    appDays++
    for (const a of apps) {
      const cur = (appTotals[a.label] ??= { label: a.label, category: a.category, min: 0 })
      cur.min += Number(a.min) || 0
    }
  }
  const topApps = Object.values(appTotals).sort((a, b) => b.min - a.min).slice(0, 5)
    .map(a => ({ label: a.label, category: a.category, minPerDay: Math.round(a.min / Math.max(1, appDays)) }))

  const wb = analyzeWellbeing([...(metrics ?? [])].filter((m: any) => m.date <= today))

  const moodDays = days.filter(d => d.mood != null)
  const best = moodDays.length >= 2 ? moodDays.reduce((a, b) => (b.mood! > a.mood! ? b : a)) : null
  const worst = moodDays.length >= 2 ? moodDays.reduce((a, b) => (b.mood! < a.mood! ? b : a)) : null

  const details: ReportDetails = {
    version: 1,
    range: { start, end: today },
    days,
    stats,
    habits: habitDetail,
    emotions,
    topApps,
    wellbeing: { overall: wb.overall, activity: wb.activity, sleep: wb.sleep, digital: wb.digital, insights: wb.insights.slice(0, 6) },
    bestDay: best && worst && best.date !== worst.date ? { date: best.date, mood: best.mood! } : null,
    toughestDay: best && worst && best.date !== worst.date ? { date: worst.date, mood: worst.mood! } : null,
    recommendations: [],
  }

  // Score for the list header: the wellbeing analysis when there is tracked
  // data, otherwise mood + habits.
  const fallbackScore = Math.round(
    ((stats.mood.value ?? 5) / 10) * 60 + ((stats.habitRate.value ?? 50) / 100) * 40,
  )
  const wellnessScore = wb.overall ?? fallbackScore

  const hasData = days.some(d => d.steps != null || d.sleep != null || d.mood != null || d.screenMin != null || d.habitsDone > 0)
    || (stats.journalCount.value ?? 0) > 0

  return {
    details,
    hasData,
    wellnessScore,
    userName: (profile as any)?.full_name || 'friend',
    goals: ((profile as any)?.goals ?? []) as string[],
  }
}
