import { createClient } from '@/lib/supabase/server'
import { getUser } from '@/lib/supabase/cached'
import ReportsClient from '@/components/reports/ReportsClient'

export default async function ReportsPage() {
  const user = await getUser()
  const supabase = createClient()

  const { data: reports } = await supabase
    .from('weekly_reports')
    .select('*')
    .eq('user_id', user!.id)
    .order('week_start', { ascending: false })
    .limit(12)

  return <ReportsClient initialReports={reports ?? []} />
}
