'use client'
// Pulls the latest steps / sleep / screen time from the phone whenever the
// native app is opened or brought back to the foreground, and every 15 min
// while it stays open, then refreshes server-rendered pages so the new
// numbers (and the wellbeing analysis) show up. While the app is closed the
// native service uploads on its own (BackgroundSync.java).
// Renders nothing; a no-op on the web app or before the user connects.
import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

export const HEALTH_SYNCED_EVENT = 'vm:health-synced'

export default function PhoneHealthAutoSync({ userId }: { userId: string }) {
  const router = useRouter()

  useEffect(() => {
    let running = false

    async function maybeSync() {
      if (running || document.visibilityState !== 'visible') return
      const ph = await import('@/lib/health/phone-health')
      if (!ph.nativePlatform() || !ph.isAutoSyncDue()) return
      if (!(await ph.anySourceEnabled())) return
      running = true
      try {
        const res = await ph.syncPhoneHealth(createClient(), userId)
        if (res.days > 0) {
          window.dispatchEvent(new CustomEvent(HEALTH_SYNCED_EVENT))
          router.refresh()
        }
      } catch {
        // Background sync is best-effort; the Health page shows errors on manual sync.
      } finally {
        running = false
      }
    }

    maybeSync()
    const timer = window.setInterval(maybeSync, 15 * 60_000 + 5_000)
    document.addEventListener('visibilitychange', maybeSync)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', maybeSync)
    }
  }, [userId, router])

  return null
}
