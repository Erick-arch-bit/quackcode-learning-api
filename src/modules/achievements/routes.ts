/**
 * src/modules/achievements/routes.ts
 * GET /achievements - logros del usuario con fecha de desbloqueo.
 */

import { Elysia } from 'elysia'
import { db } from '../../db'
import { authenticate } from '../../middleware/introspect'

function errorResponse(code: string, message: string, status: number) {
  return new Response(
    JSON.stringify({ error: { code, message }, request_id: crypto.randomUUID() }),
    { status, headers: { 'content-type': 'application/json; charset=utf-8' } }
  )
}

export const achievementsRoutes = new Elysia({ prefix: '/achievements' })
  .get(
    '',
    async ({ headers, set }: any) => {
      const auth = await authenticate(headers)
      if (!auth.ok) {
        set.status = auth.status
        return auth.body
      }

      const client = await db()
      const res = await client.query<{
        code: string; title: string; description: string; earned_at: Date | null
      }>(
        `SELECT a.code, a.title, a.description, ua.earned_at
         FROM learning.achievements a
         LEFT JOIN learning.user_achievements ua ON ua.achievement_id = a.id AND ua.user_id = $1
         ORDER BY a.code`,
        [auth.auth.userId]
      )
      return res.rows
    }
  )
