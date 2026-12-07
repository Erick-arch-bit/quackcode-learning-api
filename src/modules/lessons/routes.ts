/**
 * src/modules/lessons/routes.ts
 * Endpoints: GET /lessons/:id (teoría, sin respuestas), admin CRUD de lecciones.
 */

import { Elysia } from 'elysia'
import { db } from '../../db'
import { authenticate } from '../../middleware/introspect'

function errorResponse(code: string, message: string, status: number, fields?: Record<string, string>) {
  return new Response(
    JSON.stringify({ error: { code, message, ...(fields ? { fields } : {}) }, request_id: crypto.randomUUID() }),
    { status, headers: { 'content-type': 'application/json; charset=utf-8' } }
  )
}

export const lessonsRoutes = new Elysia({ prefix: '/lessons' })
  // GET /lessons/:id - teoría y preguntas públicas (sin answer_key ni explanation)
  .get(
    '/:id',
    async ({ params, headers, set }: any) => {
      const auth = await authenticate(headers)
      if (!auth.ok) {
        set.status = auth.status
        return auth.body
      }

      const client = await db()
      const lesson = await client.query<{
        id: string; unit_id: string; position: number; unit_position: number;
        course_id: string; course_status: string; enrolled: boolean;
        title: string; theory: string; question_count: number
      }>(
        `SELECT l.id, l.unit_id, l.position, u.position AS unit_position,
                c.id AS course_id, c.status AS course_status,
                (e.user_id IS NOT NULL) AS enrolled,
                l.title, l.theory, COUNT(q.id)::int AS question_count
         FROM learning.lessons l
         JOIN learning.units u ON u.id = l.unit_id
         JOIN learning.courses c ON c.id = u.course_id
         LEFT JOIN learning.enrollments e ON e.course_id = c.id AND e.user_id = $2
         LEFT JOIN learning.questions q ON q.lesson_id = l.id
         WHERE l.id = $1
         GROUP BY l.id, l.unit_id, l.position, u.position, c.id, c.status, e.user_id, l.title, l.theory`,
        [params.id, auth.auth.userId]
      )
      if (lesson.rows.length === 0) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Lección no encontrada', 404)
      }
      const row = lesson.rows[0]
      if (!['published', 'archived'].includes(row.course_status)) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Lección no encontrada', 404)
      }
      if (!row.enrolled) {
        set.status = 403
        return errorResponse('COURSE_NOT_ENROLLED', 'Inscríbete en el curso para acceder a sus lecciones', 403)
      }

      const blocked = await client.query<{ blocked: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM learning.lessons previous
           JOIN learning.units previous_unit ON previous_unit.id = previous.unit_id
           WHERE previous_unit.course_id = $1
             AND (previous_unit.position, previous.position) < ($2, $3)
             AND NOT EXISTS (
               SELECT 1 FROM learning.lesson_progress progress
               WHERE progress.user_id = $4
                 AND progress.lesson_id = previous.id
                 AND progress.passed_at IS NOT NULL
             )
         ) AS blocked`,
        [row.course_id, row.unit_position, row.position, auth.auth.userId]
      )
      if (blocked.rows[0].blocked) {
        set.status = 403
        return errorResponse('LESSON_LOCKED', 'Completa la lección anterior para continuar', 403)
      }

      return {
        id: row.id,
        title: row.title,
        theory: row.theory,
        question_count: row.question_count,
      }
    }
  )
