// Automatic tracking from the phone itself, inside the native app only:
//  - Android: VitalMind's own pedometer (ActivityTrackerPlugin.java +
//    StepTrackerService.java) — counts steps in the background from the
//    phone's step-counter chip, like a fitness app, with 15-minute timing and
//    active minutes. Distance and calories are estimated from height/weight.
//  - Android: digital wellbeing from Usage access (PhoneUsagePlugin.java) —
//    screen time, unlocks, late-night use, time per app / category.
//  - Health Connect (Android) / Apple Health (iOS) via @capgo/capacitor-health:
//    steps, walking distance, active calories, sleep, heart rate, weight.
//  - Android only: sleep estimated from screen on/off history (the native
//    PhoneUsage plugin in android/.../PhoneUsagePlugin.java) for people with
//    no sleep tracker writing to Health Connect.
// Everything is written into health_metrics, one row per local calendar day,
// so the dashboard, wellness score and AI companion all pick it up for free.
// All entry points no-op on the regular web app.
import { Capacitor, registerPlugin } from '@capacitor/core'
import type { SupabaseClient } from '@supabase/supabase-js'

type ScreenEvent = { t: number; on: boolean }
export type AppUsage = { label: string; category: string; min: number; launches: number }
export type UsageDay = {
  date: string
  screenMin: number
  nightMin: number
  unlocks: number
  pickups: number
  firstUseMin?: number
  apps: AppUsage[]
  categories: Record<string, number>
}
type PhoneUsagePlugin = {
  checkAccess(): Promise<{ supported: boolean; granted: boolean }>
  openAccessSettings(): Promise<void>
  getScreenEvents(opts: { startMs: number; endMs: number }): Promise<{ events: ScreenEvent[] }>
  getUsageSummary(opts: { days: number }): Promise<{ days: UsageDay[] }>
}
const PhoneUsage = registerPlugin<PhoneUsagePlugin>('PhoneUsage')

export type TrackerStatus = {
  supported: boolean
  permission: 'granted' | 'prompt'
  notifications: boolean
  tracking: boolean
  batteryUnrestricted: boolean
  todaySteps: number
  denied?: boolean
}
export type ActivityMinutes = Partial<Record<'walking' | 'running' | 'cycling' | 'vehicle', number>>
type StepDay = { date: string; steps: number; activeMinutes: number; quarters: number[]; activities?: ActivityMinutes }
type SleepSegment = [number, number, number] // [startMs, endMs, status (0 = successful)]
type ActivityTrackerPlugin = {
  status(): Promise<TrackerStatus>
  startTracking(opts?: { skipNotifications?: boolean }): Promise<TrackerStatus>
  stopTracking(): Promise<TrackerStatus>
  getHistory(opts: { days: number }): Promise<{ days: StepDay[]; sleepSegments?: SleepSegment[]; currentActivity?: string | null }>
  setSyncConfig(opts: { url: string; token: string; userId: string; screenTime: boolean }): Promise<void>
  setSyncScreenTime(opts: { on: boolean }): Promise<void>
  getSyncConfig(): Promise<{ userId: string | null; configured: boolean; screenTime: boolean; lastSync: number }>
  clearSyncConfig(): Promise<void>
  openAppSettings(): Promise<void>
  openBatterySettings(): Promise<void>
}
const ActivityTracker = registerPlugin<ActivityTrackerPlugin>('ActivityTracker')

const READ_TYPES = ['steps', 'distance', 'calories', 'sleep', 'heartRate', 'weight'] as const

const KEY_HEALTH_ON = 'vm.phoneHealth.enabled'
const KEY_USAGE_SLEEP_ON = 'vm.phoneUsageSleep.enabled'
const KEY_LAST_SYNC = 'vm.phoneHealth.lastSync'

const AUTO_SYNC_INTERVAL_MS = 15 * 60_000
const SYNC_DAYS = 7

// Screen-usage sleep heuristic: within each night window, the longest
// stretch with the screen off, treating quick checks (< 5 min on) as still
// asleep. Anything shorter than 3h is too short to call a night's sleep.
const NIGHT_START_HOUR = 20   // previous evening
const NIGHT_END_HOUR = 12     // noon on the wake-up day
const MAX_BLIP_MS = 5 * 60_000
const MIN_SLEEP_MS = 3 * 3_600_000

// ── tiny storage helpers (localStorage can throw in some WebViews) ─────────
function getFlag(key: string) {
  try { return localStorage.getItem(key) === '1' } catch { return false }
}
function setFlag(key: string, on: boolean) {
  try { on ? localStorage.setItem(key, '1') : localStorage.removeItem(key) } catch {}
}
export function getLastSync(): number | null {
  try { return Number(localStorage.getItem(KEY_LAST_SYNC)) || null } catch { return null }
}

export function isNativeApp() {
  return Capacitor.isNativePlatform()
}
export function nativePlatform(): 'android' | 'ios' | null {
  if (!Capacitor.isNativePlatform()) return null
  const p = Capacitor.getPlatform()
  return p === 'android' || p === 'ios' ? p : null
}
export function healthStoreName() {
  return nativePlatform() === 'ios' ? 'Apple Health' : 'Health Connect'
}

export function isPhoneHealthEnabled() { return getFlag(KEY_HEALTH_ON) }
export function isUsageSleepEnabled() { return getFlag(KEY_USAGE_SLEEP_ON) }

/** Local-calendar YYYY-MM-DD (not UTC — a 1am walk belongs to that local day). */
export function localDateKey(d: Date) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function startOfLocalDay(daysAgo: number) {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - daysAgo)
  return d
}

// ── Health Connect / Apple Health ──────────────────────────────────────────
export async function checkHealthAvailability(): Promise<{ available: boolean; reason?: string }> {
  if (!nativePlatform()) return { available: false, reason: 'Only available in the VitalMind phone app.' }
  try {
    const { Health } = await import('@capgo/capacitor-health')
    const res = await Health.isAvailable()
    return { available: res.available, reason: res.reason }
  } catch (e: any) {
    return { available: false, reason: e?.message ?? 'Health data is not available on this device.' }
  }
}

/** Shows the OS permission sheet. Returns true if at least one type was granted (Android) or the sheet completed (iOS hides read status). */
export async function connectPhoneHealth(): Promise<boolean> {
  const { Health } = await import('@capgo/capacitor-health')
  const status = await Health.requestAuthorization({ read: [...READ_TYPES], write: [] })
  const ok = nativePlatform() === 'ios' || status.readAuthorized.length > 0
  setFlag(KEY_HEALTH_ON, ok)
  return ok
}

export function disconnectPhoneHealth() {
  setFlag(KEY_HEALTH_ON, false)
}

export async function openHealthSettings() {
  const { Health } = await import('@capgo/capacitor-health')
  await Health.openHealthConnectSettings().catch(() => {})
}

type DayMetrics = {
  steps?: number
  step_source?: 'health' | 'phone'
  distance_m?: number
  active_calories?: number
  heart_rate_avg?: number
  weight_kg?: number
  sleep_hours?: number
  sleep_source?: 'health' | 'phone_sensors' | 'phone_usage'
  activity_minutes?: ActivityMinutes
  active_minutes?: number
  hourly_steps?: number[]
  screen_time_min?: number
  unlocks?: number
  pickups?: number
  night_screen_min?: number
  first_use_min?: number
  app_usage?: { apps: AppUsage[]; categories: Record<string, number> }
}

async function readHealthStore(days: number): Promise<Record<string, DayMetrics>> {
  const { Health } = await import('@capgo/capacitor-health')
  const start = startOfLocalDay(days - 1)
  const range = { startDate: start.toISOString(), endDate: new Date().toISOString() }
  const out: Record<string, DayMetrics> = {}
  const day = (iso: string) => (out[localDateKey(new Date(iso))] ??= {})

  // Each type is read independently — a denied/unsupported type shouldn't sink the rest.
  const sum = async (dataType: 'steps' | 'distance' | 'calories', field: 'steps' | 'distance_m' | 'active_calories') => {
    try {
      const { samples } = await Health.queryAggregated({ ...range, dataType, bucket: 'day', aggregation: 'sum' })
      for (const s of samples) {
        if (s.value <= 0) continue
        const d = day(s.startDate)
        d[field] = Math.round(s.value)
        if (field === 'steps') d.step_source = 'health'
      }
    } catch {}
  }
  const avg = async (dataType: 'heartRate' | 'weight', field: 'heart_rate_avg' | 'weight_kg') => {
    try {
      const { samples } = await Health.queryAggregated({ ...range, dataType, bucket: 'day', aggregation: 'average' })
      for (const s of samples) {
        if (s.value > 0) day(s.startDate)[field] = field === 'weight_kg' ? Math.round(s.value * 10) / 10 : Math.round(s.value)
      }
    } catch {}
  }

  await Promise.all([
    sum('steps', 'steps'),
    sum('distance', 'distance_m'),
    sum('calories', 'active_calories'),
    avg('heartRate', 'heart_rate_avg'),
    avg('weight', 'weight_kg'),
  ])

  // Sleep: start the read the evening before the first day so that night counts.
  try {
    const sleepStart = new Date(start.getTime() - (24 - NIGHT_START_HOUR) * 3_600_000)
    const { samples } = await Health.readSamples({
      dataType: 'sleep', startDate: sleepStart.toISOString(), endDate: range.endDate, limit: 500,
    })
    for (const [date, hours] of Object.entries(sleepHoursByWakeDate(samples))) {
      if (hours > 0) Object.assign(day(`${date}T12:00:00`), { sleep_hours: hours, sleep_source: 'health' as const })
    }
  } catch {}

  return out
}

type Interval = [number, number]

function mergeIntervals(intervals: Interval[], gapMs = 0): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0])
  const merged: Interval[] = []
  for (const iv of sorted) {
    const last = merged[merged.length - 1]
    if (last && iv[0] <= last[1] + gapMs) last[1] = Math.max(last[1], iv[1])
    else merged.push([...iv])
  }
  return merged
}

/** Total hours asleep per wake-up date. Merges overlaps so a watch + phone recording the same night isn't double counted. */
function sleepHoursByWakeDate(samples: Array<{ startDate: string; endDate: string; sleepState?: string; stages?: Array<{ startDate: string; endDate: string; stage: string }> }>) {
  const asleep: Interval[] = []
  const inBed: Interval[] = []
  for (const s of samples) {
    const segments = s.stages?.length
      ? s.stages.map(st => ({ startDate: st.startDate, endDate: st.endDate, state: st.stage }))
      : [{ startDate: s.startDate, endDate: s.endDate, state: s.sleepState ?? 'asleep' }]
    for (const seg of segments) {
      const iv: Interval = [Date.parse(seg.startDate), Date.parse(seg.endDate)]
      if (!(iv[1] > iv[0])) continue
      if (seg.state === 'awake') continue
      ;(seg.state === 'inBed' ? inBed : asleep).push(iv)
    }
  }
  // iPhone-only users with a Sleep Schedule only get "in bed" records — use those when nothing better exists.
  const intervals = mergeIntervals(asleep.length ? asleep : inBed)
  const byDate: Record<string, number> = {}
  for (const [a, b] of intervals) {
    const key = localDateKey(new Date(b))
    byDate[key] = (byDate[key] ?? 0) + (b - a)
  }
  for (const k of Object.keys(byDate)) byDate[k] = Math.round((byDate[k] / 3_600_000) * 10) / 10
  return byDate
}

// ── VitalMind's own step tracker (Android) ────────────────────────────────
export async function getTrackerStatus(): Promise<TrackerStatus | null> {
  if (nativePlatform() !== 'android') return null
  try { return await ActivityTracker.status() } catch { return null }
}

/** Asks for Physical activity (+ notification) permission and starts background counting. */
export async function startStepTracking(): Promise<TrackerStatus> {
  return ActivityTracker.startTracking()
}

export async function stopStepTracking(): Promise<TrackerStatus> {
  await stopBackgroundSync()
  return ActivityTracker.stopTracking()
}

// ── Background sync while the app is closed (Android) ─────────────────────
// The native service uploads to /api/device-sync every 30 min with its own
// device token, so wellbeing data stays current without opening the app.

/** Makes sure the phone has a sync token for the signed-in user. Best effort. */
export async function ensureBackgroundSync(userId: string) {
  if (nativePlatform() !== 'android') return
  try {
    const cfg = await ActivityTracker.getSyncConfig()
    const screenTime = isUsageSleepEnabled()
    if (cfg.configured && cfg.userId === userId) {
      if (cfg.screenTime !== screenTime) await ActivityTracker.setSyncScreenTime({ on: screenTime })
      return
    }
    const res = await fetch('/api/device-token', { method: 'POST' })
    if (!res.ok) return
    const { token } = await res.json()
    await ActivityTracker.setSyncConfig({ url: `${window.location.origin}/api/device-sync`, token, userId, screenTime })
  } catch {}
}

/** Stops background uploads and revokes this phone's token (tracking off / sign out). */
export async function stopBackgroundSync() {
  if (nativePlatform() !== 'android') return
  try { await ActivityTracker.clearSyncConfig() } catch {}
  try { await fetch('/api/device-token', { method: 'DELETE' }) } catch {}
}

export async function openAppPermissionSettings() {
  await ActivityTracker.openAppSettings().catch(() => {})
}

export async function openBatterySettings() {
  await ActivityTracker.openBatterySettings().catch(() => {})
}

async function readStepTracker(days: number): Promise<{ byDate: Record<string, StepDay>; sleep: Record<string, number> }> {
  const { days: list, sleepSegments = [] } = await ActivityTracker.getHistory({ days })
  // Sensor sleep (Sleep API): successful segments summed by wake-up date.
  const sleep: Record<string, number> = {}
  for (const [start, end, status] of sleepSegments) {
    if (status !== 0 || end <= start) continue
    const key = localDateKey(new Date(end))
    sleep[key] = (sleep[key] ?? 0) + (end - start)
  }
  for (const k of Object.keys(sleep)) sleep[k] = Math.round((sleep[k] / 3_600_000) * 10) / 10
  return { byDate: Object.fromEntries(list.map(d => [d.date, d])), sleep }
}

function hourlyFromQuarters(q: number[]): number[] {
  const out = new Array(24).fill(0)
  q.forEach((v, i) => { out[Math.floor(i / 4)] += v })
  return out
}

// Rough walking estimates when no health store supplies them: stride ≈ 41.5%
// of height, ≈ 0.04 kcal per step for a 70 kg person, scaled by weight.
function strideMeters(heightCm: number | null) {
  return heightCm && heightCm > 100 && heightCm < 250 ? (heightCm * 0.415) / 100 : 0.762
}
function stepCalories(steps: number, weightKg: number | null) {
  return Math.round(steps * 0.04 * ((weightKg && weightKg > 25 ? weightKg : 70) / 70))
}

// ── Sleep from phone usage (Android) ──────────────────────────────────────
export async function checkUsageAccess(): Promise<{ supported: boolean; granted: boolean }> {
  if (nativePlatform() !== 'android') return { supported: false, granted: false }
  try { return await PhoneUsage.checkAccess() } catch { return { supported: false, granted: false } }
}

export async function openUsageAccessSettings() {
  await PhoneUsage.openAccessSettings()
}

export function setUsageSleepEnabled(on: boolean) {
  setFlag(KEY_USAGE_SLEEP_ON, on)
  // Include screen time in background uploads only while this is on.
  if (nativePlatform() === 'android') ActivityTracker.setSyncScreenTime({ on }).catch(() => {})
}

/** Screen time, unlocks, late-night use and per-app time for the last `days` days (needs Usage access). */
export async function readUsageSummary(days: number): Promise<UsageDay[]> {
  const { days: list } = await PhoneUsage.getUsageSummary({ days })
  return list
}

// 15-minute stretches with real walking (>= 40 steps) can't be sleep, even
// if the screen stayed off — e.g. out at night with the phone in a pocket.
const AWAKE_QUARTER_STEPS = 40

function walkingIntervals(steps: Record<string, StepDay>): Interval[] {
  const out: Interval[] = []
  for (const d of Object.values(steps)) {
    const [y, m, day] = d.date.split('-').map(Number)
    const midnight = new Date(y, m - 1, day).getTime()
    d.quarters.forEach((v, i) => {
      if (v >= AWAKE_QUARTER_STEPS) out.push([midnight + i * 900_000, midnight + (i + 1) * 900_000])
    })
  }
  return mergeIntervals(out)
}

function subtractIntervals(base: Interval[], cut: Interval[]): Interval[] {
  let result = base
  for (const [c0, c1] of cut) {
    const next: Interval[] = []
    for (const [a, b] of result) {
      if (c1 <= a || c0 >= b) { next.push([a, b]); continue }
      if (c0 > a) next.push([a, c0])
      if (c1 < b) next.push([c1, b])
    }
    result = next
  }
  return result
}

async function estimateSleepFromScreen(days: number, steps: Record<string, StepDay> = {}): Promise<Record<string, number>> {
  const firstWake = startOfLocalDay(days - 1)
  const rangeStart = firstWake.getTime() - (24 - NIGHT_START_HOUR) * 3_600_000
  const now = Date.now()
  const { events } = await PhoneUsage.getScreenEvents({ startMs: rangeStart, endMs: now })
  if (!events.length) return {}

  // Turn on/off transitions into screen-off intervals. Before the first
  // event, the screen was in the opposite state of that event.
  const off: Interval[] = []
  let offSince: number | null = events[0].on ? rangeStart : null
  for (const e of events) {
    if (e.on && offSince != null) { off.push([offSince, e.t]); offSince = null }
    else if (!e.on && offSince == null) offSince = e.t
  }
  if (offSince != null) off.push([offSince, now])

  // Quick night-time phone checks don't end a night's sleep.
  const merged = subtractIntervals(mergeIntervals(off, MAX_BLIP_MS), walkingIntervals(steps))

  const out: Record<string, number> = {}
  for (let i = days - 1; i >= 0; i--) {
    const wakeDay = startOfLocalDay(i)
    const winStart = wakeDay.getTime() - (24 - NIGHT_START_HOUR) * 3_600_000
    const winEnd = Math.min(wakeDay.getTime() + NIGHT_END_HOUR * 3_600_000, now)
    let longest = 0
    let longestEnd = 0
    for (const [a, b] of merged) {
      const len = Math.min(b, winEnd) - Math.max(a, winStart)
      if (len > longest) { longest = len; longestEnd = b }
    }
    // A screen still off "right now" may just mean the phone is on the desk —
    // only count it once the user has picked the phone back up.
    if (longestEnd >= now) continue
    if (longest >= MIN_SLEEP_MS) out[localDateKey(wakeDay)] = Math.round((longest / 3_600_000) * 10) / 10
  }
  return out
}

// ── Sync into Supabase ────────────────────────────────────────────────────
// Column groups, newest migration first: if a migration hasn't been applied
// yet, the sync retries with only the columns that already exist.
const COLUMNS_015 = ['distance_m', 'active_calories', 'heart_rate_avg', 'sleep_source', 'synced_at']
const COLUMNS_018 = ['activity_minutes']
const COLUMNS_016 = ['active_minutes', 'step_source', 'hourly_steps', 'screen_time_min', 'unlocks', 'pickups', 'night_screen_min', 'first_use_min', 'app_usage']
const CORE_FIELDS = ['steps', 'sleep_hours', 'weight_kg'] as const

export type SyncResult = { days: number; today: DayMetrics | null }

/** True if any automatic source is switched on (for the background auto-sync). */
export async function anySourceEnabled() {
  if (!nativePlatform()) return false
  if (isPhoneHealthEnabled() || isUsageSleepEnabled()) return true
  return !!(await getTrackerStatus())?.tracking
}

export async function syncPhoneHealth(supabase: SupabaseClient, userId: string, days = SYNC_DAYS): Promise<SyncResult> {
  const healthOn = isPhoneHealthEnabled()
  const usageOn = isUsageSleepEnabled() && nativePlatform() === 'android'
  const trackerOn = !!(await getTrackerStatus())?.tracking
  if (!nativePlatform() || (!healthOn && !usageOn && !trackerOn)) return { days: 0, today: null }

  const byDate: Record<string, DayMetrics> = healthOn ? await readHealthStore(days) : {}

  // Built-in pedometer. Health Connect apps often read the same chip, so take
  // the larger count instead of adding them up.
  let stepDays: Record<string, StepDay> = {}
  let sensorSleep: Record<string, number> = {}
  if (trackerOn) {
    try { ({ byDate: stepDays, sleep: sensorSleep } = await readStepTracker(days)) } catch {}
    ensureBackgroundSync(userId)
    for (const [date, hours] of Object.entries(sensorSleep)) {
      const d = (byDate[date] ??= {})
      // Phone sensors (motion + light) beat a screen-off guess; a sleep tracker in Health Connect beats both.
      if (d.sleep_hours == null && hours >= 1) Object.assign(d, { sleep_hours: hours, sleep_source: 'phone_sensors' as const })
    }
    for (const [date, sd] of Object.entries(stepDays)) {
      const acts = sd.activities ?? {}
      if (!Object.keys(acts).length) continue
      const d = (byDate[date] ??= {})
      d.activity_minutes = acts
    }
    const needsBody = Object.values(stepDays).some(d => d.steps > 0)
    const body = needsBody ? await bodyStats(supabase, userId) : { heightCm: null, weightKg: null }
    for (const [date, sd] of Object.entries(stepDays)) {
      if (sd.steps <= 0) continue
      const d = (byDate[date] ??= {})
      d.hourly_steps = hourlyFromQuarters(sd.quarters)
      // Cadence-based active minutes cover walking and running; add cycling from Activity Recognition.
      d.active_minutes = sd.activeMinutes + (sd.activities?.cycling ?? 0)
      if (d.steps == null || sd.steps > d.steps) {
        d.steps = sd.steps
        d.step_source = 'phone'
      }
      d.distance_m ??= Math.round(d.steps * strideMeters(body.heightCm))
      d.active_calories ??= stepCalories(d.steps, d.weight_kg ?? body.weightKg)
    }
  }

  if (usageOn) {
    try {
      const estimates = await estimateSleepFromScreen(days, stepDays)
      for (const [date, hours] of Object.entries(estimates)) {
        const d = (byDate[date] ??= {})
        // A real sleep tracker beats a screen-off guess.
        if (d.sleep_hours == null) Object.assign(d, { sleep_hours: hours, sleep_source: 'phone_usage' as const })
      }
    } catch {}
    try {
      for (const u of await readUsageSummary(Math.min(days, 10))) {
        if (u.screenMin <= 0 && u.unlocks <= 0) continue
        Object.assign((byDate[u.date] ??= {}), {
          screen_time_min: u.screenMin,
          unlocks: u.unlocks,
          pickups: u.pickups,
          night_screen_min: u.nightMin,
          first_use_min: u.firstUseMin,
          app_usage: { apps: u.apps.slice(0, 8), categories: u.categories },
        })
      }
    } catch {}
  }

  const dates = Object.keys(byDate).filter(d => Object.keys(byDate[d]).length)
  if (!dates.length) { markSynced(); return { days: 0, today: null } }

  const { data: existing } = await supabase
    .from('health_metrics').select('*').eq('user_id', userId).in('date', dates)
  const existingByDate = Object.fromEntries((existing ?? []).map((r: any) => [r.date, r]))

  // Most complete column set first; drop a migration's columns if it isn't applied.
  const levels = [
    [...CORE_FIELDS, ...COLUMNS_015, ...COLUMNS_016, ...COLUMNS_018],
    [...CORE_FIELDS, ...COLUMNS_015, ...COLUMNS_016],
    [...CORE_FIELDS, ...COLUMNS_015],
    [...CORE_FIELDS],
  ]
  let level = 0
  for (const date of dates) {
    const m: Record<string, any> = { ...byDate[date] }
    const prev = existingByDate[date]
    // Never overwrite sleep the user typed in themselves (sleep_source null).
    if (prev?.sleep_hours != null && prev.sleep_source == null) { delete m.sleep_hours; delete m.sleep_source }
    // Sensor-detected sleep (saved by the background sync) beats a screen-off guess.
    if (prev?.sleep_source === 'phone_sensors' && m.sleep_source === 'phone_usage') { delete m.sleep_hours; delete m.sleep_source }
    // Keep a higher hand-typed step count (e.g. a walk without the phone).
    if (m.steps != null && prev?.steps != null && prev.step_source == null && prev.steps > m.steps) {
      delete m.steps; delete m.step_source
    }

    const row: Record<string, any> = { ...m, synced_at: new Date().toISOString() }
    for (;;) {
      const { error } = await supabase.from('health_metrics').upsert(
        { user_id: userId, date, ...pick(row, levels[level]) }, { onConflict: 'user_id,date' })
      if (!error) break
      if (level < levels.length - 1 && /column|schema cache/i.test(error.message)) { level++; continue }
      throw new Error(error.message)
    }
  }

  markSynced()
  return { days: dates.length, today: byDate[localDateKey(new Date())] ?? null }
}

async function bodyStats(supabase: SupabaseClient, userId: string) {
  const [{ data: profile }, { data: w }] = await Promise.all([
    supabase.from('profiles').select('height_cm').eq('id', userId).single(),
    supabase.from('health_metrics').select('weight_kg').eq('user_id', userId)
      .not('weight_kg', 'is', null).order('date', { ascending: false }).limit(1),
  ])
  return { heightCm: (profile as any)?.height_cm ?? null, weightKg: (w as any)?.[0]?.weight_kg ?? null }
}

function pick(row: Record<string, any>, fields: readonly string[]) {
  const out: Record<string, any> = {}
  for (const f of fields) if (row[f] != null) out[f] = row[f]
  return out
}

function markSynced() {
  try { localStorage.setItem(KEY_LAST_SYNC, String(Date.now())) } catch {}
}

export function isAutoSyncDue() {
  const last = getLastSync()
  return !last || Date.now() - last > AUTO_SYNC_INTERVAL_MS
}
