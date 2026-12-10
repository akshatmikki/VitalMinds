// Whole-day wellbeing analysis from the automatically tracked data in
// health_metrics (steps, active minutes, sleep, screen time, unlocks,
// late-night phone use). Pure functions — used by the Health page and by the
// AI companion's context, so both describe the same patterns.
import { calcSleepScore } from '@/lib/health/calculations'

export type WellbeingRow = {
  date: string
  steps?: number | null
  active_minutes?: number | null
  hourly_steps?: number[] | null
  distance_m?: number | null
  active_calories?: number | null
  sleep_hours?: number | null
  screen_time_min?: number | null
  unlocks?: number | null
  pickups?: number | null
  night_screen_min?: number | null
  first_use_min?: number | null
  activity_minutes?: { walking?: number; running?: number; cycling?: number; vehicle?: number } | null
  sleep_source?: string | null
  app_usage?: { apps?: Array<{ label: string; category: string; min: number }>; categories?: Record<string, number> } | null
}

export type Insight = { tone: 'good' | 'warn' | 'info'; title: string; detail: string }

export type WellbeingReport = {
  overall: number | null
  activity: number | null
  sleep: number | null
  digital: number | null
  insights: Insight[]
  week: {
    avgSteps: number | null
    activeMinutes: number | null      // total over the last 7 days
    avgSleep: number | null
    avgScreenMin: number | null
    avgUnlocks: number | null
    lateNights: number                // nights with 30+ min of screen use after 23:00
    topCategory: { name: string; min: number } | null
  }
}

export const STEP_GOAL = 10_000
export const WEEKLY_ACTIVE_GOAL = 150 // WHO: 150 min of moderate activity a week

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const vals = <K extends keyof WellbeingRow>(rows: WellbeingRow[], k: K) =>
  rows.map(r => r[k]).filter((v): v is NonNullable<WellbeingRow[K]> => v != null && !(typeof v === 'number' && isNaN(v))) as number[]
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)))

export function formatMinutes(min: number) {
  const h = Math.floor(min / 60)
  const m = Math.round(min % 60)
  return h ? `${h}h ${m}m` : `${m}m`
}

function hourLabel(h: number) {
  const suffix = h < 12 ? 'am' : 'pm'
  const hh = h % 12 === 0 ? 12 : h % 12
  return `${hh}${suffix}`
}

function digitalScore(screenMin: number, nightMin: number | null, unlocks: number | null) {
  const h = screenMin / 60
  let s =
    h <= 2 ? 100
    : h <= 4 ? 100 - (h - 2) * 12.5   // 2h → 100, 4h → 75
    : h <= 6 ? 75 - (h - 4) * 12.5    // 6h → 50
    : h <= 8 ? 50 - (h - 6) * 10      // 8h → 30
    : 20
  if (nightMin != null) s -= Math.min(25, (nightMin / 60) * 20)
  if (unlocks != null && unlocks > 80) s -= Math.min(15, (unlocks - 80) / 4)
  return clamp(s)
}

/** rows: newest first (as health_metrics is usually queried). Uses up to 14 days. */
export function analyzeWellbeing(rows: WellbeingRow[]): WellbeingReport {
  const sorted = [...rows].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 14)
  const week = sorted.slice(0, 7)
  const prevWeek = sorted.slice(7, 14)
  const insights: Insight[] = []

  // ── Activity ──
  const steps = vals(week, 'steps').filter(v => v > 0)
  const avgSteps = avg(steps)
  const activeList = vals(week, 'active_minutes')
  const activeTotal = activeList.length ? sum(activeList) : null
  let activity: number | null = null
  if (avgSteps != null) {
    const stepPart = Math.min(1, avgSteps / STEP_GOAL) * 70
    const activePart = activeTotal != null ? Math.min(1, activeTotal / WEEKLY_ACTIVE_GOAL) * 30 : Math.min(1, avgSteps / STEP_GOAL) * 30
    activity = clamp(stepPart + activePart)

    const prevAvg = avg(vals(prevWeek, 'steps').filter(v => v > 0))
    const trend = prevAvg ? Math.round(((avgSteps - prevAvg) / prevAvg) * 100) : null
    const trendText = trend != null && Math.abs(trend) >= 10 ? ` — ${trend > 0 ? 'up' : 'down'} ${Math.abs(trend)}% on the week before` : ''
    if (avgSteps >= 8000) {
      insights.push({ tone: 'good', title: 'Active week', detail: `You averaged ${Math.round(avgSteps).toLocaleString()} steps a day${trendText}.` })
    } else if (avgSteps < 5000) {
      insights.push({ tone: 'warn', title: 'Mostly sedentary', detail: `${Math.round(avgSteps).toLocaleString()} steps a day on average${trendText}. A 15-minute walk adds roughly 1,500–2,000 steps.` })
    } else {
      insights.push({ tone: 'info', title: 'Steps', detail: `${Math.round(avgSteps).toLocaleString()} steps a day on average${trendText}. ${STEP_GOAL.toLocaleString()} is the daily goal.` })
    }
  }
  if (activeTotal != null) {
    insights.push(activeTotal >= WEEKLY_ACTIVE_GOAL
      ? { tone: 'good', title: 'Activity goal met', detail: `${activeTotal} active minutes in the last 7 days — above the ${WEEKLY_ACTIVE_GOAL}-minute weekly guideline.` }
      : { tone: activeTotal < 60 ? 'warn' : 'info', title: 'Active minutes', detail: `${activeTotal} of ${WEEKLY_ACTIVE_GOAL} recommended active minutes this week. Brisk walking counts.` })
  }

  // What the motion sensors saw (Activity Recognition).
  const actDays = week.filter(r => r.activity_minutes)
  if (actDays.length >= 2) {
    const tot = { walking: 0, running: 0, cycling: 0, vehicle: 0 }
    for (const r of actDays) for (const k of Object.keys(tot) as (keyof typeof tot)[]) tot[k] += r.activity_minutes?.[k] ?? 0
    const perDay = (m: number) => Math.round(m / actDays.length)
    const vigorous = tot.running + tot.cycling
    if (vigorous >= 30) insights.push({ tone: 'good', title: 'Cardio detected', detail: `Your phone's sensors picked up ${formatMinutes(tot.running)} of running and ${formatMinutes(tot.cycling)} of cycling this week.` })
    if (perDay(tot.vehicle) >= 90) insights.push({ tone: 'info', title: 'Lots of time in transit', detail: `About ${formatMinutes(perDay(tot.vehicle))} a day in a vehicle. A short walk before or after the commute helps balance the sitting.` })
  }

  // When are they most active / longest sedentary stretch today?
  const withHours = week.filter(r => Array.isArray(r.hourly_steps) && r.hourly_steps.length === 24)
  if (withHours.length >= 3) {
    const byHour = new Array(24).fill(0)
    withHours.forEach(r => r.hourly_steps!.forEach((v, h) => { byHour[h] += v }))
    const peak = byHour.indexOf(Math.max(...byHour))
    if (byHour[peak] > 0) insights.push({ tone: 'info', title: 'Most active time', detail: `You move most around ${hourLabel(peak)}–${hourLabel((peak + 1) % 24)}.` })
  }
  const today = sorted[0]
  if (today?.hourly_steps?.length === 24) {
    const nowHour = isToday(today.date) ? new Date().getHours() : 22
    let run = 0, best = 0, bestEnd = 0
    for (let h = 8; h <= Math.min(nowHour, 22); h++) {
      if (today.hourly_steps[h] < 250) { run++; if (run > best) { best = run; bestEnd = h } } else run = 0
    }
    if (best >= 3) insights.push({ tone: 'warn', title: 'Long sitting stretch', detail: `${isToday(today.date) ? 'Today' : 'On your last tracked day'} you barely moved from ${hourLabel(bestEnd - best + 1)} to ${hourLabel(bestEnd + 1)}. Standing up for 2–3 minutes every hour helps.` })
  }

  // ── Sleep ──
  const sleeps = vals(week, 'sleep_hours').filter(v => v > 0)
  const avgSleep = avg(sleeps)
  let sleep: number | null = null
  if (avgSleep != null) {
    const sd = sleeps.length >= 3 ? Math.sqrt(avg(sleeps.map(s => (s - avgSleep) ** 2))!) : 0
    sleep = clamp(calcSleepScore(avgSleep) - (sd > 1 ? Math.min(20, (sd - 1) * 20 + 5) : 0))
    if (avgSleep < 6.5) insights.push({ tone: 'warn', title: 'Short on sleep', detail: `About ${avgSleep.toFixed(1)}h a night on average. Most adults need 7–9h.` })
    else if (avgSleep < 7) insights.push({ tone: 'info', title: 'A little short on sleep', detail: `About ${avgSleep.toFixed(1)}h a night. Going to bed 30 minutes earlier would reach the 7h minimum.` })
    else if (avgSleep <= 9) insights.push({ tone: 'good', title: 'Healthy sleep length', detail: `About ${avgSleep.toFixed(1)}h a night on average.` })
    if (sd > 1) insights.push({ tone: 'warn', title: 'Irregular sleep', detail: `Your sleep varies by ±${sd.toFixed(1)}h night to night. A steady bedtime improves sleep quality and mood.` })
  }

  // ── Digital wellbeing ──
  const screens = vals(week, 'screen_time_min')
  const avgScreen = avg(screens)
  const nightList = vals(week, 'night_screen_min')
  const unlockList = vals(week, 'unlocks')
  const avgUnlocks = avg(unlockList)
  const lateNights = nightList.filter(n => n >= 30).length
  let digital: number | null = null
  if (avgScreen != null) {
    digital = digitalScore(avgScreen, avg(nightList), avgUnlocks)
    if (avgScreen >= 5 * 60) insights.push({ tone: 'warn', title: 'Heavy screen time', detail: `${formatMinutes(avgScreen)} a day on your phone. Try app timers or a phone-free hour.` })
    else if (avgScreen <= 3 * 60) insights.push({ tone: 'good', title: 'Balanced screen time', detail: `${formatMinutes(avgScreen)} a day on average.` })
    else insights.push({ tone: 'info', title: 'Screen time', detail: `${formatMinutes(avgScreen)} a day on average.` })
  }
  if (avgUnlocks != null && avgUnlocks >= 80) {
    insights.push({ tone: 'warn', title: 'Frequent checking', detail: `You unlock your phone about ${Math.round(avgUnlocks)} times a day — roughly every ${Math.max(1, Math.round((16 * 60) / avgUnlocks))} minutes you're awake. Turning off non-essential notifications helps.` })
  }
  if (lateNights >= 3) {
    insights.push({ tone: 'warn', title: 'Late-night phone use', detail: `On ${lateNights} of the last ${nightList.length} nights you used your phone for 30+ minutes after 11pm.` })
  }

  // Late-night use vs. sleep (night_screen_min on a date mostly covers the night before that wake-up).
  const paired = week.filter(r => r.night_screen_min != null && r.sleep_hours != null && r.sleep_hours > 0)
  const heavy = paired.filter(r => r.night_screen_min! >= 30).map(r => r.sleep_hours!)
  const light = paired.filter(r => r.night_screen_min! < 30).map(r => r.sleep_hours!)
  if (heavy.length >= 2 && light.length >= 2) {
    const diff = avg(light)! - avg(heavy)!
    if (diff >= 0.5) insights.push({ tone: 'warn', title: 'Phone at night costs you sleep', detail: `After late-night phone use you slept ${avg(heavy)!.toFixed(1)}h vs ${avg(light)!.toFixed(1)}h on other nights.` })
  }

  // Top app category this week.
  const catTotals: Record<string, number> = {}
  for (const r of week) for (const [c, m] of Object.entries(r.app_usage?.categories ?? {})) catTotals[c] = (catTotals[c] ?? 0) + m
  const topCatEntry = Object.entries(catTotals).filter(([c]) => c !== 'other').sort((a, b) => b[1] - a[1])[0]
  const daysWithUsage = week.filter(r => r.app_usage).length || 1
  const topCategory = topCatEntry ? { name: topCatEntry[0], min: Math.round(topCatEntry[1] / daysWithUsage) } : null
  if (topCategory && topCategory.min >= 60 && ['social', 'video', 'games'].includes(topCategory.name)) {
    insights.push({ tone: 'info', title: `Most time goes to ${topCategory.name}`, detail: `About ${formatMinutes(topCategory.min)} a day on ${topCategory.name} apps.` })
  }

  // Movement vs. screen time on the same day.
  const both = week.filter(r => r.steps != null && r.screen_time_min != null)
  if (both.length >= 4) {
    const medianScreen = [...both].map(r => r.screen_time_min!).sort((a, b) => a - b)[Math.floor(both.length / 2)]
    const hi = both.filter(r => r.screen_time_min! > medianScreen).map(r => r.steps!)
    const lo = both.filter(r => r.screen_time_min! <= medianScreen).map(r => r.steps!)
    if (hi.length && lo.length && avg(lo)! > avg(hi)! * 1.3) {
      insights.push({ tone: 'info', title: 'Screens vs. movement', detail: `On lower-screen-time days you walked ${Math.round(avg(lo)!).toLocaleString()} steps vs ${Math.round(avg(hi)!).toLocaleString()} on heavier days.` })
    }
  }

  const parts = [[activity, 0.35], [sleep, 0.4], [digital, 0.25]].filter(([v]) => v != null) as [number, number][]
  const weight = sum(parts.map(([, w]) => w))
  const overall = parts.length ? clamp(sum(parts.map(([v, w]) => v * w)) / weight) : null

  const order = { warn: 0, info: 1, good: 2 }
  insights.sort((a, b) => order[a.tone] - order[b.tone])

  return {
    overall, activity, sleep, digital, insights,
    week: {
      avgSteps: avgSteps != null ? Math.round(avgSteps) : null,
      activeMinutes: activeTotal,
      avgSleep: avgSleep != null ? Math.round(avgSleep * 10) / 10 : null,
      avgScreenMin: avgScreen != null ? Math.round(avgScreen) : null,
      avgUnlocks: avgUnlocks != null ? Math.round(avgUnlocks) : null,
      lateNights,
      topCategory,
    },
  }
}

function isToday(date: string) {
  const d = new Date()
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return key === date
}
