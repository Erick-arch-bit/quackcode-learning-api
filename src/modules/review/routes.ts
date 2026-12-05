/**
 * src/modules/review/routes.ts
 * GET /review - preguntas pendientes de repaso agrupadas por lección.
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

export const reviewRoutes = new Elysia({ prefix: '/review' })
  .get(
    '',
    async ({ headers, query, set }: any) => {
      const auth = await authenticate(headers)
      if (!auth.ok) {
        set.status = auth.status
        return auth.body
      }

      const limit = Math.min(Math.max(Number(query.limit ?? 20), 1), 50)
      const cursor = query.cursor ? String(query.cursor) : undefined

      const client = await db()
      const res = await client.query<{
        lesson_id: string; lesson_title: string; question_id: string; prompt: string; missed_at: Date
      }>(
        `SELECT l.id AS lesson_id, l.title AS lesson_title, q.id AS question_id, q.prompt, ri.missed_at
         FROM learning.review_items ri
         JOIN learning.questions q ON q.id = ri.question_id
         JOIN learning.lessons l ON l.id = q.lesson_id
         WHERE ri.user_id = $1 AND ri.resolved_at IS NULL
         ORDER BY ri.missed_at ASC`,
        [auth.auth.userId]
      )

      return paginate(res.rows, limit, cursor)
    }
  )

function paginate<T extends { lesson_id: string; question_id: string }>(items: T[], limit: number, cursor?: string) {
  let start = 0
  if (cursor) {
    const idx = items.findIndex((it: any) => {
      const key = (it.lesson_id || it.id) + ':' + (it.question_id || '')
      return key === cursor
    })
    start = idx >= 0 ? idx + 1 : items.length
  }
  const page = items.slice(start, start + limit)
  const next = page.length === limit ? page[page.length - 1].lesson_id + ':' + page[page.length - 1].question_id : null
  return { items: page, next_cursor: next }
}
