import { getUser } from '@/lib/supabase/cached'
import { createAdminClient, sha256Hex } from '@/lib/supabase/admin'

// Issues the phone a sync token for background uploads (see
// /api/device-sync and android/.../BackgroundSync.java). One token per user:
// issuing a new one revokes the previous phone's. DELETE revokes it.
export async function POST() {
  const user = await getUser()
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const token = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('')

  try {
    const admin = createAdminClient()
    await admin.from('device_sync_tokens').delete().eq('user_id', user.id)
    const { error } = await admin.from('device_sync_tokens').insert({ user_id: user.id, token_hash: await sha256Hex(token) })
    if (error) throw new Error(error.message)
    return Response.json({ token, userId: user.id })
  } catch (e: any) {
    return Response.json({ error: e?.message ?? 'Could not create a sync token' }, { status: 500 })
  }
}

export async function DELETE() {
  const user = await getUser()
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    await createAdminClient().from('device_sync_tokens').delete().eq('user_id', user.id)
  } catch {}
  return Response.json({ ok: true })
}
