/**
 * src/modules/concepts/routes.ts
 * GET /concepts - conceptos de biblioteca por curso y búsqueda.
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

export const conceptsRoutes = new Elysia({ prefix: '/concepts' })
  .get(
    '',
    async ({ headers, query, set }: any) => {
      const auth = await authenticate(headers)
      if (!auth.ok) {
        set.status = auth.status
        return auth.body
      }

      const courseId = query.course_id ? String(query.course_id) : null
      const q = query.q ? String(query.q) : null
      const limit = Math.min(Math.max(Number(query.limit ?? 20), 1), 50)
      const cursor = query.cursor ? String(query.cursor) : undefined

      const client = await db()
      let sql = `SELECT c.id, c.course_id, c.title, c.definition, c.example
                 FROM learning.concepts c
                 WHERE 1=1`
      const params: any[] = []
      let idx = 1
      if (courseId) { sql += ` AND c.course_id = $${idx++}`; params.push(courseId) }
      if (q) { sql += ` AND (c.title ILIKE $${idx++} OR c.definition ILIKE $${idx++})`; params.push(`%${q}%`, `%${q}%`) }
      sql += ` ORDER BY c.title LIMIT $${idx++}`; params.push(limit)

      const res = await client.query<{ id: string; course_id: string; title: string; definition: string; example: string | null }>(sql, params)
      return paginate(res.rows, limit, cursor)
    }
  )

function paginate<T extends { id: string }>(items: T[], limit: number, cursor?: string) {
  let start = 0
  if (cursor) {
    const idx = items.findIndex((it: any) => it.id === cursor)
    start = idx >= 0 ? idx + 1 : items.length
  }
  const page = items.slice(start, start + limit)
  const next = page.length === limit ? page[page.length - 1].id : null
  return { items: page, next_cursor: next }
}
