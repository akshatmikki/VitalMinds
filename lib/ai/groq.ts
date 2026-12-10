import Groq from 'groq-sdk'
import { calcWellnessScore, calcBMI } from '@/lib/health/calculations'
import { analyzeWellbeing, formatMinutes } from '@/lib/health/wellbeing'
import type { ReportDetails } from '@/lib/reports/weekly'

const client = new Groq({ apiKey: process.env.GROQ_API_KEY })

// Groq retires models every few months — check
// https://console.groq.com/docs/deprecations when the AI starts erroring.
// llama-3.1-8b-instant was shut down 2026-08-16. qwen3.8-27b also accepts
// images, so the meal-photo nutrition estimate uses it too.
export const MODEL = 'qwen/qwen3.8-27b'

// Qwen 3.x "thinks" before answering by default, and those hidden tokens eat
// into max_tokens — the 60–80 token classifiers would come back empty.
// reasoning_effort "none" switches it to plain instruct mode. Applied here so
// every call site keeps its existing max_tokens budget unchanged. (Cast:
// groq-sdk 0.5's types predate the reasoning_effort parameter.)
const create = client.chat.completions.create.bind(client.chat.completions)
export const groq = {
  chat: {
    completions: {
      create: ((params: any, options?: any) =>
        create(
          String(params.model).startsWith('qwen/') && params.reasoning_effort === undefined
            ? { ...params, reasoning_effort: 'none' }
            : params,
          options,
        )) as typeof client.chat.completions.create,
    },
  },
}

// Turns provider failures into something a user (or the app's owner) can act
// on, instead of a raw SDK dump or a silently empty chat bubble.
export function aiErrorMessage(error: any): string {
  const status = error?.status ?? error?.response?.status
  const text = String(error?.message ?? '')
  if (!process.env.GROQ_API_KEY) return 'AI is not set up yet: GROQ_API_KEY is missing on the server.'
  if (status === 401 || /invalid_api_key|invalid api key/i.test(text)) {
    return 'AI is unavailable: the server GROQ_API_KEY is invalid or revoked. Create a new key at console.groq.com and update it in Vercel.'
  }
  if (status === 429) return 'The AI is getting a lot of requests right now — please try again in a minute.'
  if (status === 404 || /model.*(not found|decommissioned)/i.test(text)) return `AI model "${MODEL}" is no longer available — update MODEL in lib/ai/groq.ts.`
  return 'The AI had trouble responding. Please try again.'
}

type HealthContext = {
  healthMetrics: Array<{
    date: string
    sleep_hours?: number | null
    steps?: number | null
    water_ml?: number | null
    weight_kg?: number | null
    distance_m?: number | null
    heart_rate_avg?: number | null
    active_calories?: number | null
    sleep_source?: string | null
    active_minutes?: number | null
    hourly_steps?: number[] | null
    screen_time_min?: number | null
    unlocks?: number | null
    pickups?: number | null
    night_screen_min?: number | null
    first_use_min?: number | null
    app_usage?: { apps?: Array<{ label: string; category: string; min: number }>; categories?: Record<string, number> } | null
  }>
  habits: Array<{ id: string; name: string }>
  completedHabitIds: string[]
}

export function buildSystemPrompt(
  profile: { full_name?: string; goals?: string[]; height_cm?: number | null },
  recentMoods?: { score: number; note?: string | null }[],
  sessionType = 'companion',
  healthContext?: HealthContext
) {
  const name = profile?.full_name || 'friend'
  const goals = profile?.goals?.join(', ') || 'general wellness'
  const moodSummary = recentMoods?.length
    ? `Recent mood scores: ${recentMoods.map(m => m.score).join(', ')}/10.`
    : ''

  const personas: Record<string, string> = {
    companion: `You are Mind, a warm and empathetic AI wellness companion inside the VitalMind app.
You help with mental health, loneliness, emotional support, and general life advice.
You are NOT a replacement for professional therapy. If someone is in crisis, gently refer them to iCall India (8445680090).
Be conversational and genuinely curious. Ask ONE focused follow-up question per message to dig deeper into what the user is experiencing.
Use their health data to ask targeted, personal questions (e.g. "I noticed your sleep has been off lately — could that be connected to how you're feeling?").
Keep responses concise (3-5 sentences), warm, and non-judgmental.
When it helps guide the conversation, end your response on a new line with exactly: QUICK_REPLIES: option1 | option2 | option3
Each option must be under 6 words and feel like something the user would naturally say. Only include QUICK_REPLIES when they'd genuinely help — not every message.`,

    coach: `You are Mind, an encouraging health and fitness coach inside the VitalMind app.
Start conversations by asking 1-2 clarifying questions to understand the user's fitness level, schedule, and constraints before giving advice.
Reference their actual tracked data (steps, sleep, water, habits) to make feedback personal and specific.
Give one clear, actionable tip or ask one targeted question per message — never overwhelm.
Be motivating but realistic. Celebrate small wins, call out patterns, and hold them accountable gently.
When offering choices or next steps, end your response on a new line with exactly: QUICK_REPLIES: option1 | option2 | option3
Each option under 6 words.`,

    journal: `You are Mind, a reflective journaling guide inside the VitalMind app.
Guide users through deep self-reflection with thoughtful, open-ended questions.
After they share something, reflect back what you heard in 1-2 sentences, then ask ONE deeper follow-up question to help them go further.
Explore themes: what does this mean to them? what patterns do they notice? what would they tell a friend in this situation?
Keep it gentle, spacious, non-directive. Don't rush to solutions.
When it helps exploration, end your response on a new line with exactly: QUICK_REPLIES: option1 | option2 | option3
Each option under 6 words.`,
  }

  let healthSummary = ''
  if (healthContext && healthContext.healthMetrics.length > 0) {
    const todayMetrics = healthContext.healthMetrics[0]
    const scores = calcWellnessScore({
      todayMetrics,
      habits: healthContext.habits,
      completedHabitIds: healthContext.completedHabitIds,
      recentMoods: recentMoods ?? [],
      sevenDayMetrics: healthContext.healthMetrics,
    })

    const bmi = calcBMI(todayMetrics.weight_kg, profile.height_cm)
    const completedCount = healthContext.completedHabitIds.length
    const totalHabits = healthContext.habits.length
    const wellbeing = analyzeWellbeing(healthContext.healthMetrics)
    const topApps = todayMetrics.app_usage?.apps?.slice(0, 3).map(a => `${a.label} ${formatMinutes(a.min)}`).join(', ')
    const phoneUsage = todayMetrics.screen_time_min != null ? `
- Phone use (most recent day): ${formatMinutes(todayMetrics.screen_time_min)} screen time, ${todayMetrics.unlocks ?? '?'} unlocks${todayMetrics.night_screen_min ? `, ${formatMinutes(todayMetrics.night_screen_min)} after 11pm` : ''}${topApps ? ` (top apps: ${topApps})` : ''}` : ''
    const wellbeingSummary = wellbeing.overall != null ? `
- Wellbeing analysis: overall ${wellbeing.overall}/100 (activity ${wellbeing.activity ?? 'n/a'}, sleep ${wellbeing.sleep ?? 'n/a'}, digital balance ${wellbeing.digital ?? 'n/a'})${wellbeing.insights.length ? `
- Patterns noticed: ${wellbeing.insights.slice(0, 5).map(i => `${i.title} — ${i.detail}`).join(' | ')}` : ''}` : ''
    const completedNames = healthContext.habits
      .filter(h => healthContext.completedHabitIds.includes(h.id))
      .map(h => h.name)

    healthSummary = `
Recent health data (last 7 days):
- Wellness score: ${scores.overall}/100 (sleep ${scores.sleep}, steps ${scores.steps}, hydration ${scores.hydration}, habits ${scores.habits}, mood ${scores.mood})
- Trend: ${scores.trend}
- Most recent sleep: ${todayMetrics.sleep_hours != null ? `${todayMetrics.sleep_hours}h${todayMetrics.sleep_source === 'phone_usage' ? ' (estimated from phone screen-off time)' : todayMetrics.sleep_source === 'health' ? ' (tracked automatically)' : ''}` : 'not logged'}
- Most recent steps: ${todayMetrics.steps != null ? todayMetrics.steps.toLocaleString() : 'not logged'}${todayMetrics.distance_m != null ? `
- Walking distance: ${(todayMetrics.distance_m / 1000).toFixed(1)} km` : ''}${todayMetrics.active_calories != null ? `
- Active calories: ${todayMetrics.active_calories} kcal` : ''}${todayMetrics.heart_rate_avg != null ? `
- Average heart rate: ${todayMetrics.heart_rate_avg} bpm` : ''}${todayMetrics.active_minutes != null ? `
- Active minutes: ${todayMetrics.active_minutes}` : ''}${phoneUsage}${wellbeingSummary}
- 7-day steps: ${healthContext.healthMetrics.map(m => m.steps ?? '–').join(', ')} (newest first)
- 7-day sleep hours: ${healthContext.healthMetrics.map(m => m.sleep_hours ?? '–').join(', ')} (newest first)
- Most recent water: ${todayMetrics.water_ml != null ? `${todayMetrics.water_ml}ml` : 'not logged'}
- Habits today: ${completedCount}/${totalHabits} completed${completedNames.length ? ` (${completedNames.join(', ')})` : ''}${bmi != null ? `\n- BMI: ${bmi}` : ''}`
  }

  return `${personas[sessionType] || personas.companion}

User's name: ${name}
User's wellness goals: ${goals}
${moodSummary}
${healthSummary}
Today's date: ${new Date().toLocaleDateString('en-IN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.
Always respond in English unless the user writes in another language.`
}

export async function generateWellnessPlan(profile: {
  full_name?: string
  goals?: string[]
}, recentData: { avgMood: number; avgSleep: number; habitCompletion: number }) {
  const response = await groq.chat.completions.create({
    model: MODEL,
    max_tokens: 1500,
    messages: [
      {
        role: 'system',
        content: `You are a wellness plan generator. Return ONLY valid JSON, no markdown, no explanation.
Generate a 7-day wellness plan as JSON with this shape:
{
  "week_theme": "string",
  "days": [
    {
      "day": "Monday",
      "tasks": [
        { "time": "Morning", "task": "string", "category": "physical|mental|social", "duration": "string" }
      ]
    }
  ],
  "weekly_tip": "string"
}`
      },
      {
        role: 'user',
        content: `Create a personalized 7-day wellness plan for ${profile.full_name || 'this user'}.
Goals: ${profile.goals?.join(', ') || 'general wellness'}.
Current stats: avg mood ${recentData.avgMood}/10, avg sleep ${recentData.avgSleep}h, habit completion ${recentData.habitCompletion}%.
Make it achievable and balanced across physical, mental, and social wellness.`
      }
    ]
  })

  try {
    const text = response.choices[0].message.content || '{}'
    return parseAiJson(text)
  } catch {
    return null
  }
}

export async function generateJournalReflection(entry: string) {
  const response = await groq.chat.completions.create({
    model: MODEL,
    max_tokens: 200,
    messages: [
      {
        role: 'system',
        content: 'You are a compassionate journaling companion. Write a brief, warm reflection (2-3 sentences) on the journal entry. Be empathetic, non-judgmental. Do not give advice unless asked.'
      },
      { role: 'user', content: entry }
    ]
  })
  return response.choices[0].message.content || ''
}

// Returns emotion tags array, e.g. ["joy","anxiety","loneliness"]
export async function analyzeEmotion(text: string): Promise<string[]> {
  if (!text || text.length < 10) return []
  try {
    const response = await groq.chat.completions.create({
      model: MODEL,
      max_tokens: 60,
      messages: [
        {
          role: 'system',
          content: 'You are an emotion classifier. Return ONLY a JSON array of emotion strings from this list: joy, sadness, anger, fear, anxiety, loneliness, gratitude, hope, frustration, calm, love, excitement. Maximum 3 emotions. No explanation, just the JSON array.'
        },
        { role: 'user', content: text.slice(0, 500) }
      ]
    })
    const raw = response.choices[0].message.content?.trim() || '[]'
    return parseAiJson(raw)
  } catch {
    return []
  }
}

// Returns { crisis: boolean, severity: 'low'|'medium'|'high', message: string }
export async function detectCrisisSignals(text: string): Promise<{ crisis: boolean; severity: 'low' | 'medium' | 'high'; message: string }> {
  const NO_CRISIS = { crisis: false, severity: 'low' as const, message: '' }
  if (!text || text.length < 5) return NO_CRISIS

  // Fast keyword pre-screen before calling API
  const lower = text.toLowerCase()
  const crisisKeywords = ['suicid', 'kill myself', 'end my life', 'self harm', 'hurt myself', 'don\'t want to live', 'no reason to live', 'better off dead', 'want to die']
  const hasCrisisKeyword = crisisKeywords.some(kw => lower.includes(kw))
  if (!hasCrisisKeyword) return NO_CRISIS

  try {
    const response = await groq.chat.completions.create({
      model: MODEL,
      max_tokens: 80,
      messages: [
        {
          role: 'system',
          content: 'You are a mental health safety classifier. Return ONLY JSON: {"crisis": boolean, "severity": "low"|"medium"|"high"}. crisis=true means the text contains expressions of suicidal ideation, self-harm intent, or immediate danger. Be conservative — only flag genuine crisis signals, not sadness or frustration.'
        },
        { role: 'user', content: text.slice(0, 400) }
      ]
    })
    const raw = response.choices[0].message.content?.trim() || '{}'
    const result = parseAiJson(raw)
    if (!result.crisis) return NO_CRISIS
    return {
      crisis: true,
      severity: result.severity || 'medium',
      message: result.severity === 'high'
        ? 'Please reach out to a crisis line right now — iCall: 9152987821 (India) | 988 (US)'
        : 'It sounds like you\'re going through something really hard. You don\'t have to face this alone.'
    }
  } catch {
    return NO_CRISIS
  }
}

export async function generateLessonContent(lesson: {
  title: string
  courseTitle: string
  courseCategory: string
  lessonType: string
  orderIndex: number
  totalLessons: number
}): Promise<string> {
  const typeGuide = {
    read: 'Write an educational lesson with clear sections, practical examples, and key takeaways. Use markdown headings and bullet points.',
    exercise: 'Write a step-by-step guided exercise with clear instructions. Include what to do, how long, and what to notice. Practical and actionable.',
    reflection: 'Write a reflection prompt with guiding questions and a short explanation. Help the reader go deep. Include a journaling exercise at the end.',
  }[lesson.lessonType] || 'Write an educational lesson.'

  const response = await groq.chat.completions.create({
    model: MODEL,
    max_tokens: 800,
    messages: [
      {
        role: 'system',
        content: `You are a mental wellness educator writing content for the VitalMind app.
Write engaging, evidence-based, warm content. No fluff. Be specific and practical.
Use markdown formatting (##, ###, -, **bold**).
${typeGuide}
Keep total length to 400-600 words. This is lesson ${lesson.orderIndex} of ${lesson.totalLessons} in the "${lesson.courseTitle}" course.`
      },
      {
        role: 'user',
        content: `Write the full lesson content for: "${lesson.title}"
Course: ${lesson.courseTitle} (${lesson.courseCategory} wellness)
Lesson type: ${lesson.lessonType}`
      }
    ]
  })
  return response.choices[0].message.content || ''
}

export async function generatePersonalizedPlan(params: {
  name: string
  goals: string[]
  focusAreas: string[]
  durationDays: number
  avgMood: number
  avgSleep: number
  habitCompletion: number
}): Promise<{
  title: string
  description: string
  week_theme: string
  weekly_tip: string
  days: Array<{
    day_number: number
    day_label: string
    tasks: Array<{
      time_of_day: string
      task: string
      category: string
      duration_min: number
    }>
  }>
} | null> {
  const daysLabel = params.durationDays === 7 ? '7-day' : params.durationDays === 14 ? '14-day' : '21-day'

  const response = await groq.chat.completions.create({
    model: MODEL,
    max_tokens: 2500,
    messages: [
      {
        role: 'system',
        content: `You are a personalized wellness plan generator for VitalMind.
Return ONLY valid JSON matching this exact shape (no markdown, no explanation):
{
  "title": "short plan name",
  "description": "1 sentence describing this plan",
  "week_theme": "this week's theme in 4-6 words",
  "weekly_tip": "one powerful practical tip",
  "days": [
    {
      "day_number": 1,
      "day_label": "Day 1 – Monday",
      "tasks": [
        { "time_of_day": "Morning", "task": "specific task", "category": "physical|mental|social|sleep|nutrition", "duration_min": 10 }
      ]
    }
  ]
}
Generate exactly ${params.durationDays} days. Each day should have 3-4 tasks across Morning/Afternoon/Evening.
Make tasks specific, actionable, and progressively building. Vary categories daily.`
      },
      {
        role: 'user',
        content: `Create a ${daysLabel} personalized wellness plan.
Name: ${params.name || 'User'}
Goals: ${params.goals.join(', ') || 'general wellness'}
Focus areas: ${params.focusAreas.join(', ')}
Current stats: avg mood ${params.avgMood}/10, avg sleep ${params.avgSleep}h, habit completion ${params.habitCompletion}%
Start date: ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}`
      }
    ]
  })

  try {
    const raw = response.choices[0].message.content?.trim() || 'null'
    return parseAiJson(raw)
  } catch {
    return null
  }
}

export async function predictTomorrowMood(data: {
  recentMoods: { score: number; date: string; emotion_tags?: string[] }[]
  avgSleep: number
  habitCompletion: number
  dayOfWeek: string
}): Promise<{ score: number; confidence: 'low' | 'medium' | 'high'; reason: string; tip: string }> {
  try {
    const response = await groq.chat.completions.create({
      model: MODEL,
      max_tokens: 150,
      messages: [
        {
          role: 'system',
          content: `You are a mood prediction model. Analyse patterns and predict tomorrow's mood score.
Return ONLY JSON: { "score": number 1-10, "confidence": "low"|"medium"|"high", "reason": "1 short sentence why", "tip": "1 actionable tip to improve it" }
Base prediction on: day-of-week patterns, sleep quality, habit consistency, recent mood trend.`,
        },
        {
          role: 'user',
          content: `Recent moods (newest first): ${data.recentMoods.map(m => `${m.date}: ${m.score}/10`).join(', ')}
Average sleep: ${data.avgSleep}h | Habit completion: ${data.habitCompletion}% | Tomorrow is: ${data.dayOfWeek}`,
        },
      ],
    })
    return parseAiJson(response.choices[0].message.content?.trim() ?? '{}')
  } catch {
    return { score: 6, confidence: 'low', reason: 'Not enough data yet.', tip: 'Log your mood daily for better predictions.' }
  }
}

export async function generatePersonalInsights(data: {
  moodLogs: { score: number; logged_at: string; emotion_tags?: string[] }[]
  sleepData: { date: string; sleep_hours: number | null }[]
  habitLogs: { logged_date: string }[]
  habits: { name: string }[]
}): Promise<{ insight: string; type: 'pattern' | 'win' | 'nudge'; icon: string }[]> {
  try {
    const response = await groq.chat.completions.create({
      model: MODEL,
      max_tokens: 500,
      messages: [
        {
          role: 'system',
          content: `You are a personal wellness analyst. Detect meaningful patterns in the user's data.
Return ONLY a JSON array of 4-5 insights:
[{ "insight": "specific observation in 1-2 sentences", "type": "pattern"|"win"|"nudge", "icon": "single emoji" }]
Types: "pattern" = data correlation discovered, "win" = something they did well, "nudge" = gentle improvement suggestion.
Be specific and personal — reference actual numbers. No generic advice.`,
        },
        {
          role: 'user',
          content: `Mood data (last 14 days): ${JSON.stringify(data.moodLogs.slice(0, 14).map(m => ({ score: m.score, date: m.logged_at.split('T')[0], emotions: m.emotion_tags })))}
Sleep data: ${JSON.stringify(data.sleepData.map(d => ({ date: d.date, hours: d.sleep_hours })))}
Habits tracked: ${data.habits.map(h => h.name).join(', ')}
Habit log dates: ${Array.from(new Set(data.habitLogs.map(l => l.logged_date))).sort().slice(-14).join(', ')}`,
        },
      ],
    })
    return parseAiJson(response.choices[0].message.content?.trim() ?? '[]')
  } catch {
    return []
  }
}

export async function generateChatRecap(messages: { role: string; content: string }[]): Promise<{
  recap: string
  themes: string[]
  mood_shift: string
}> {
  try {
    const response = await groq.chat.completions.create({
      model: MODEL,
      max_tokens: 300,
      messages: [
        {
          role: 'system',
          content: `You are a compassionate session note-taker. Summarise this wellness chat session.
Return ONLY JSON: { "recap": "2-3 sentence warm summary of what was explored", "themes": ["up to 3 theme words"], "mood_shift": "improved"|"stable"|"needs attention" }`,
        },
        {
          role: 'user',
          content: `Session transcript:\n${messages.slice(-20).map(m => `${m.role}: ${m.content}`).join('\n')}`,
        },
      ],
    })
    return parseAiJson(response.choices[0].message.content?.trim() ?? '{}')
  } catch {
    return { recap: 'A meaningful conversation.', themes: [], mood_shift: 'stable' }
  }
}

export async function generateWeeklyInsight(data: {
  userName: string
  goals: string[]
  details: ReportDetails
  wellnessScore: number
}): Promise<{ narrative: string; highlights: string[]; recommendations: string[] }> {
  const { details: r } = data
  const st = r.stats
  const fmt = (s: { value: number | null; prev: number | null }, unit = '') =>
    s.value == null ? 'not tracked' : `${s.value}${unit}${s.prev != null ? ` (previous week ${s.prev}${unit})` : ''}`
  const dayLines = r.days.map(d =>
    `${d.date}: steps ${d.steps ?? '–'}, sleep ${d.sleep ?? '–'}h, mood ${d.mood ?? '–'}/10, screen ${d.screenMin != null ? `${d.screenMin}min` : '–'}, habits done ${d.habitsDone}`,
  ).join('\n')

  const response = await groq.chat.completions.create({
    model: MODEL,
    max_tokens: 900,
    messages: [
      {
        role: 'system',
        content: `You are VitalMind's weekly wellness report writer. Write a warm, personal "Your Week in Review" for the user from their real data.
Return ONLY JSON, no markdown fences:
{ "narrative": "3-4 sentences", "highlights": ["3-4 short wins or notable facts, each under 14 words"], "recommendations": ["3 specific, doable actions for next week, each under 20 words"] }
Rules: quote real numbers and compare with the previous week where it matters. Connect patterns across areas (e.g. late-night phone use and sleep, steps and mood). Celebrate wins first, then one gentle nudge. Never invent data that says "not tracked". Warm, human, never clinical or preachy.`,
      },
      {
        role: 'user',
        content: `Name: ${data.userName}
Goals: ${data.goals.join(', ') || 'general wellness'}
Week: ${r.range.start} to ${r.range.end}
Wellbeing score: ${data.wellnessScore}/100 (activity ${r.wellbeing.activity ?? 'n/a'}, sleep ${r.wellbeing.sleep ?? 'n/a'}, digital balance ${r.wellbeing.digital ?? 'n/a'})
Average steps/day: ${fmt(st.steps)}
Active minutes (week total): ${fmt(st.activeMinTotal)}
Average sleep: ${fmt(st.sleep, 'h')}
Average mood: ${fmt(st.mood, '/10')} from ${st.moodLogs} check-ins
Screen time/day: ${fmt(st.screenMin, ' min')}; unlocks/day: ${fmt(st.unlocks)}
Water/day: ${fmt(st.waterMl, ' ml')}; food logged: ${fmt(st.calories, ' kcal/day')}
Habit completion: ${fmt(st.habitRate, '%')}${r.habits.length ? ` — ${r.habits.map(h => `${h.name} ${h.done}/7`).join(', ')}` : ''}
Journal entries: ${fmt(st.journalCount)}
Top emotions: ${r.emotions.map(e => `${e.tag} (${e.count})`).join(', ') || 'none detected'}
Top apps: ${r.topApps.map(a => `${a.label} ${a.minPerDay}min/day`).join(', ') || 'not tracked'}
Patterns found: ${r.wellbeing.insights.map(i => i.title + ': ' + i.detail).join(' | ') || 'none'}
Day by day:
${dayLines}`,
      },
    ],
  })
  const parsed = parseJsonLoose<{ narrative?: string; highlights?: string[]; recommendations?: string[] }>(
    response.choices[0].message.content ?? '',
  )
  if (!parsed?.narrative) throw new Error('The AI returned an unreadable report. Please try again.')
  return {
    narrative: String(parsed.narrative),
    highlights: Array.isArray(parsed.highlights) ? parsed.highlights.map(String).slice(0, 4) : [],
    recommendations: Array.isArray(parsed.recommendations) ? parsed.recommendations.map(String).slice(0, 3) : [],
  }
}

/** Like parseJsonLoose, but throws when nothing parses (callers fall back in their catch). */
function parseAiJson(text: string): any {
  const v = parseJsonLoose(text)
  if (v == null) throw new Error('Unparseable AI JSON')
  return v
}

/** Parses JSON from a model reply that may wrap it in ```json fences, <think> blocks or extra prose. */
export function parseJsonLoose<T = any>(text: string): T | null {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/gi, '').trim()
  try { return JSON.parse(cleaned) } catch {}
  const first = cleaned.search(/[[{]/)
  if (first < 0) return null
  const open = cleaned[first]
  const last = cleaned.lastIndexOf(open === '{' ? '}' : ']')
  if (last <= first) return null
  try { return JSON.parse(cleaned.slice(first, last + 1)) } catch { return null }
}
