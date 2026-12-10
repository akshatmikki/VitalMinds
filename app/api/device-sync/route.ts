import { createAdminClient, sha256Hex } from '@/lib/supabase/admin'

// Background upload from the Android app while it's closed
// (android/.../BackgroundSync.java, every 30 min). Authenticated with the
// device sync token from /api/device-token, not a login session.
//
// Body: { days: [{ date, steps, activeMinutes, hourly[24], activities{},
//                  sleepHours?, usage?{ screenMin, nightMin, unlocks, pickups, firstUseMin, apps, categories } }] }
// Same merge rules as the in-app sync (lib/health/phone-health.ts): hand-typed
// values and Health Connect data are never overwritten by lower estimates.

const num = (v: any, max: number) => {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), max) : null
}

export async function POST(req: Request) {
  const auth = req.headers.get('authorization') ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!/^[0-9a-f]{64}$/.test(token)) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  let admin
  try { admin = createAdminClient() } catch (e: any) { return Response.json({ error: e.message }, { status: 500 }) }

  const { data: device } = await admin.from('device_sync_tokens')
    .select('id, user_id').eq('token_hash', await sha256Hex(token)).maybeSingle()
  if (!device) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const userId = device.user_id as string

  let body: any
  try { body = await req.json() } catch { return Response.json({ error: 'Bad JSON' }, { status: 400 }) }
  const now = Date.now()
  const days = (Array.isArray(body?.days) ? body.days : [])
    .filter((d: any) => /^\d{4}-\d{2}-\d{2}$/.test(d?.date) && Math.abs(Date.parse(`${d.date}T12:00:00Z`) - now) < 3 * 86_400_000)
    .slice(0, 3)
  if (!days.length) return Response.json({ ok: true, days: 0 })

  const dates = days.map((d: any) => d.date)
  const [{ data: existing }, { data: profile }, { data: lastWeight }] = await Promise.all([
    admin.from('health_metrics').select('*').eq('user_id', userId).in('date', dates),
    admin.from('profiles').select('height_cm').eq('id', userId).maybeSingle(),
    admin.from('health_metrics').select('weight_kg').eq('user_id', userId)
      .not('weight_kg', 'is', null).order('date', { ascending: false }).limit(1),
  ])
  const prevByDate = new Map((existing ?? []).map((r: any) => [r.date, r]))
  const height = Number(profile?.height_cm) || null
  const weight = Number(lastWeight?.[0]?.weight_kg) || 70
  const stride = height && height > 100 && height < 250 ? (height * 0.415) / 100 : 0.762

  const rows = days.map((d: any) => {
    const prev: any = prevByDate.get(d.date) ?? {}
    const row: Record<string, any> = { user_id: userId, date: d.date, synced_at: new Date().toISOString() }

    const steps = num(d.steps, 200_000)
    // Keep a higher count from Health Connect or typed in by hand.
    const keepPrevSteps = prev.steps != null && prev.step_source !== 'phone' && prev.steps >= (steps ?? 0)
    if (steps && steps > 0 && !keepPrevSteps) {
      row.steps = steps
      row.step_source = 'phone'
      row.distance_m = Math.round(steps * stride)
      row.active_calories = Math.round(steps * 0.04 * (weight / 70))
    }

    const acts = d.activities && typeof d.activities === 'object' ? d.activities : {}
    const activity: Record<string, number> = {}
    for (const k of ['walking', 'running', 'cycling', 'vehicle']) {
      const v = num(acts[k], 1440)
      if (v) activity[k] = v
    }
    if (Object.keys(activity).length) row.activity_minutes = activity
    const active = num(d.activeMinutes, 1440)
    if (active != null || activity.cycling) row.active_minutes = Math.min(1440, (active ?? 0) + (activity.cycling ?? 0))
    if (Array.isArray(d.hourly) && d.hourly.length === 24) row.hourly_steps = d.hourly.map((v: any) => num(v, 50_000) ?? 0)

    // Sensor sleep beats a screen-off guess, never a tracker or a typed-in value.
    const sleep = Number(d.sleepHours)
    if (Number.isFinite(sleep) && sleep >= 1 && sleep <= 16
      && (prev.sleep_hours == null || prev.sleep_source === 'phone_usage' || prev.sleep_source === 'phone_sensors')) {
      row.sleep_hours = Math.round(sleep * 10) / 10
      row.sleep_source = 'phone_sensors'
    }

    const u = d.usage
    if (u && typeof u === 'object' && (num(u.screenMin, 1440) ?? 0) > 0) {
      row.screen_time_min = num(u.screenMin, 1440)
      row.night_screen_min = num(u.nightMin, 1440)
      row.unlocks = num(u.unlocks, 5000)
      row.pickups = num(u.pickups, 5000)
      row.first_use_min = num(u.firstUseMin, 1440)
      row.app_usage = {
        apps: (Array.isArray(u.apps) ? u.apps : []).slice(0, 8).map((a: any) => ({
          label: String(a.label ?? '').slice(0, 60), category: String(a.category ?? 'other').slice(0, 20),
          min: num(a.min, 1440) ?? 0, launches: num(a.launches, 5000) ?? 0,
        })),
        categories: Object.fromEntries(Object.entries(u.categories ?? {}).slice(0, 12)
          .map(([k, v]) => [String(k).slice(0, 20), num(v, 1440) ?? 0])),
      }
    }
    return row
  })

  // One row at a time: a multi-row upsert would null out columns that only
  // some rows carry (e.g. screen time on today but not yesterday).
  for (const row of rows) {
    let { error } = await admin.from('health_metrics').upsert(row, { onConflict: 'user_id,date' })
    // Migration 018 not applied yet: save everything except the activity breakdown.
    if (error && /activity_minutes/.test(error.message)) {
      const { activity_minutes, ...rest } = row
      ;({ error } = await admin.from('health_metrics').upsert(rest, { onConflict: 'user_id,date' }))
    }
    if (error) return Response.json({ error: error.message }, { status: 500 })
  }

  await admin.from('device_sync_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', device.id)
  return Response.json({ ok: true, days: rows.length })
}
