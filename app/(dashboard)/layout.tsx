import { redirect } from 'next/navigation'
import { getUser, getProfile } from '@/lib/supabase/cached'
import { createClient } from '@/lib/supabase/server'
import Sidebar from '@/components/ui/Sidebar'
import MobileNav from '@/components/ui/MobileNav'
import MobileHeader from '@/components/ui/MobileHeader'
import PhoneHealthAutoSync from '@/components/health/PhoneHealthAutoSync'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await getUser()
  if (!user) redirect('/login')

  const supabase = createClient()
  const [profile, { data: xpData }] = await Promise.all([
    getProfile(user.id),
    supabase.from('user_xp').select('total_xp').eq('user_id', user.id).single(),
  ])

  if (profile && !profile.onboarding_done) redirect('/onboarding')

  return (
    <div className="app-shell flex h-screen">
      <Sidebar profile={profile} totalXP={xpData?.total_xp ?? 0} />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <MobileHeader profile={profile} totalXP={xpData?.total_xp ?? 0} />
        <main className="flex-1 overflow-y-auto overflow-x-hidden cyber-grid pb-20 md:pb-0">
          {children}
        </main>
      </div>
      <MobileNav />
      <PhoneHealthAutoSync userId={user.id} />
    </div>
  )
}
