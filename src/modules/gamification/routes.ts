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

      const now = new Date()
      const rawLives = Number(row.lives)
      const lifeTimestamp = new Date(row.lives_updated_at)
      const elapsedIntervals = rawLives < 5
        ? Math.max(0, Math.floor((now.getTime() - lifeTimestamp.getTime()) / (30 * 60 * 1000)))
        : 0
      const lives = Math.min(5, rawLives + elapsedIntervals)
      const nextLifeAt = lives < 5
        ? new Date(lifeTimestamp.getTime() + (elapsedIntervals + 1) * 30 * 60 * 1000)
        : null

      // Calcular nivel por umbral
      let level = LEVELS[0].name
      for (const lvl of LEVELS) {
        if (row.xp >= lvl.threshold) level = lvl.name
        else break
      }

      let streak = Number(row.streak)
      if (row.last_study_date) {
        const lastStudyDate = row.last_study_date instanceof Date
          ? row.last_study_date.toISOString().slice(0, 10)
          : String(row.last_study_date).slice(0, 10)
        const todayParts = new Intl.DateTimeFormat('en-CA', {
          timeZone: auth.auth.timezone,
          year: 'numeric', month: '2-digit', day: '2-digit',
        }).formatToParts(now)
        const todayValues = Object.fromEntries(todayParts.map((part) => [part.type, part.value]))
        const today = `${todayValues.year}-${todayValues.month}-${todayValues.day}`
        const dayGap = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastStudyDate}T00:00:00Z`)) / 86_400_000)
        if (dayGap > 1) streak = 0
      }

      return {
        xp: row.xp,
        lives,
        level,
        streak,
        coins: row.coins,
        next_life_at: nextLifeAt,
      }
    }
  )
