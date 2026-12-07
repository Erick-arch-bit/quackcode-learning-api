/**
 * src/modules/concepts/routes.ts
 * GET /concepts - conceptos de biblioteca por curso y búsqueda.
 */

import { Elysia } from 'elysia'
import { db } from '../../db'
import { authenticate } from '../../middleware/introspect'
import { invalidPageResponse, pageResult, parsePage } from '../../http/pagination'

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
      const page = parsePage(query)
      if (!page) {
        set.status = 422
        return invalidPageResponse()
      }

      const client = await db()
      const res = await client.query<{ id: string; course_id: string; title: string; definition: string; example: string | null }>(
        `WITH filtered AS (
           SELECT c.id, c.course_id, c.title, c.definition, c.example
           FROM learning.concepts c
           JOIN learning.courses course ON course.id = c.course_id
           WHERE (course.status = 'published' OR (
                    course.status = 'archived' AND EXISTS (
                      SELECT 1 FROM learning.enrollments e
                      WHERE e.course_id = course.id AND e.user_id = $1
                    )
                 ))
             AND ($3::uuid IS NULL OR c.course_id = $3)
             AND ($4::text IS NULL OR c.title ILIKE '%' || $4 || '%' OR c.definition ILIKE '%' || $4 || '%')
         )
         SELECT page.* FROM filtered page
         WHERE $2::uuid IS NULL OR (page.title, page.id) > (
           SELECT cursor_item.title, cursor_item.id FROM filtered cursor_item WHERE cursor_item.id = $2
         )
         ORDER BY page.title, page.id
         LIMIT $5`,
        [auth.auth.userId, page.cursor, courseId, q, page.limit + 1]
      )
      return pageResult(res.rows, page.limit)
    }
  )
