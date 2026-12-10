import { createClient } from '@/lib/supabase/server'
import { generateWeeklyInsight, aiErrorMessage } from '@/lib/ai/groq'
import { getUser } from '@/lib/supabase/cached'
import { buildWeeklyReport, weekKey } from '@/lib/reports/weekly'

// Generates (or regenerates) the full report for the last 7 days and stores
// it under the current week. Called with fetch from the Reports page:
//   body: { today: 'YYYY-MM-DD' (device-local), tzOffset: Date#getTimezoneOffset() }
// Returns the saved report row as JSON.

// The AI call can take several seconds; the default 10s limit is too tight.
export const maxDuration = 60
export async function POST(req: Request) {
  const supabase = createClient()
  const user = await getUser()
  if (!user) return Response.json({ error: 'Please sign in again.' }, { status: 401 })

  let body: any = {}
  try { body = await req.json() } catch {}
  const today = /^\d{4}-\d{2}-\d{2}$/.test(body?.today) ? body.today : new Date().toISOString().slice(0, 10)
  const tzOffset = Number.isFinite(body?.tzOffset) && Math.abs(body.tzOffset) <= 14 * 60 ? Number(body.tzOffset) : 0

  try {
    const report = await buildWeeklyReport(supabase, user.id, today, tzOffset)
    if (!report.hasData) {
      return Response.json(
        { error: 'Not enough data yet. Log your mood, sleep or habits, or turn on phone tracking on the Health page, then try again.' },
        { status: 422 },
      )
    }

    const insight = await generateWeeklyInsight({
      userName: report.userName,
      goals: report.goals,
      details: report.details,
      wellnessScore: report.wellnessScore,
    })
    report.details.recommendations = insight.recommendations

    const st = report.details.stats
    const row: Record<string, any> = {
      user_id: user.id,
      week_start: weekKey(today),
      narrative: insight.narrative,
      highlights: insight.highlights,
      avg_mood: st.mood.value,
      avg_sleep: st.sleep.value,
      habits_completed: report.details.habits.reduce((s, h) => s + h.done, 0),
      wellness_score: report.wellnessScore,
      details: report.details,
      updated_at: new Date().toISOString(),
    }

    let { data, error } = await supabase.from('weekly_reports')
      .upsert(row, { onConflict: 'user_id,week_start' }).select().single()
    // Migration 017 not applied yet: save without the new columns.
    if (error && /column|schema cache/i.test(error.message)) {
      const { details, updated_at, ...basic } = row
      ;({ data, error } = await supabase.from('weekly_reports')
        .upsert(basic, { onConflict: 'user_id,week_start' }).select().single())
      if (!error && data) data = { ...data, details }
    }
    if (error) throw new Error(error.message)

    return Response.json({ report: data })
  } catch (e: any) {
    const msg = e?.status || /groq|api key|model/i.test(String(e?.message)) ? aiErrorMessage(e) : (e?.message ?? 'Could not generate the report.')
    return Response.json({ error: msg }, { status: 500 })
  }
}
