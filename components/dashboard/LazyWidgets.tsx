'use client'
// Code-split versions of the heavier dashboard widgets (charts via recharts,
// animations via framer-motion, AI-fetching cards). They load after the page
// first paints, so the dashboard shows up fast — especially in the phone app —
// with a same-sized placeholder in the meantime (no layout jump).
import dynamic from 'next/dynamic'

const box = (h: string) => function Placeholder() {
  return <div className={`${h} rounded-xl bg-warm-100/60 animate-pulse`} aria-hidden="true" />
}

export const MoodChart = dynamic(() => import('@/components/mood/MoodChart'), { ssr: false, loading: box('h-40') })
export const EmotionRadarChart = dynamic(() => import('@/components/mood/EmotionRadarChart'), { ssr: false, loading: box('h-48') })
export const EmotionalWeather = dynamic(() => import('@/components/mood/EmotionalWeather'), { ssr: false, loading: box('h-40') })
export const MoodPrediction = dynamic(() => import('@/components/mood/MoodPrediction'), { ssr: false, loading: box('h-40') })
export const SmartInsights = dynamic(() => import('@/components/dashboard/SmartInsights'), { ssr: false, loading: box('h-32') })
export const WellnessPanel = dynamic(() => import('@/components/wellness/WellnessPanel'), { ssr: false, loading: box('h-64 mt-6') })
