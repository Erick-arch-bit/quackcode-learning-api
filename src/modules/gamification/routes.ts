/**
 * src/modules/gamification/routes.ts
 * GET /stats - estadísticas de gamificación del usuario.
 * Contrato: docs/API_SPEC.md, GAMIFICATION.md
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

const LEVELS = [
  { threshold: 0, name: 'Aprendiz' },
  { threshold: 100, name: 'Principiante' },
  { threshold: 300, name: 'Junior' },
  { threshold: 600, name: 'Intermedio' },
  { threshold: 1000, name: 'Maestro' },
]

export const gamificationRoutes = new Elysia({ prefix: '/stats' })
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
        xp: number; lives: number; streak: number; last_study_date: Date | null; coins: number; lives_updated_at: Date
      }>(
        `SELECT xp, lives, streak, last_study_date, coins, lives_updated_at FROM learning.user_stats WHERE user_id = $1`,
        [auth.auth.userId]
      )

      const row = res.rows[0]
      if (!row) {
        // Crear stats por defecto idempotentemente
        await client.query(
          `INSERT INTO learning.user_stats (user_id, xp, lives, lives_updated_at, streak, coins)
           VALUES ($1, 0, 5, now(), 0, 0)
           ON CONFLICT (user_id) DO NOTHING`,
          [auth.auth.userId]
        )
        return { xp: 0, lives: 5, level: 'Aprendiz', streak: 0, coins: 0, next_life_at: null }
      }

      // Calcular nivel por umbral
      let level = LEVELS[0].name
      for (const lvl of LEVELS) {
        if (row.xp >= lvl.threshold) level = lvl.name
        else break
      }

      // Calcular próxima recuperación de vida
      let nextLifeAt = null
      if (row.lives < 5 && row.lives_updated_at) {
        const nextLife = new Date(row.lives_updated_at.getTime() + 30 * 60 * 1000)
        nextLifeAt = nextLife
      }

      return {
        xp: row.xp,
        lives: row.lives,
        level,
        streak: row.streak,
        coins: row.coins,
        next_life_at: nextLifeAt,
      }
    }
  )
