/**
 * src/modules/progress/routes.ts
 * GET /progress - progreso del usuario por curso.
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

export const progressRoutes = new Elysia({ prefix: '/progress' })
  .get(
    '',
    async ({ headers, query, set }: any) => {
      const auth = await authenticate(headers)
      if (!auth.ok) {
        set.status = auth.status
        return auth.body
      }

      const client = await db()
      const courseId = query.course_id ? String(query.course_id) : null

      if (courseId) {
        const res = await client.query<{
          lesson_id: string; title: string; position: number; best_score: number | null; passed_at: Date | null
        }>(
          `SELECT l.id AS lesson_id, l.title, l.position,
                  lp.best_score, lp.passed_at
           FROM learning.lessons l
           JOIN learning.units u ON u.id = l.unit_id
           LEFT JOIN learning.lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = $2
           WHERE u.course_id = $1
           ORDER BY u.position, l.position`,
          [courseId, auth.auth.userId]
        )
        const total = res.rows.length
        const passed = res.rows.filter((r) => r.passed_at !== null).length
        return {
          course_id: courseId,
          total_lessons: total,
          passed_lessons: passed,
          percentage: total === 0 ? 0 : Math.round((passed / total) * 100),
          lessons: res.rows,
        }
      }

      // Progreso de todos los cursos inscritos
      const res = await client.query<{
        course_id: string; title: string; total_lessons: number; passed_lessons: number; percentage: number
      }>(
        `SELECT c.id AS course_id, c.title,
                 COUNT(l.id) AS total_lessons,
                 COUNT(lp.passed_at) AS passed_lessons,
                 ROUND(CASE WHEN COUNT(l.id) = 0 THEN 0 ELSE COUNT(lp.passed_at)::numeric / COUNT(l.id) * 100 END) AS percentage
         FROM learning.courses c
         JOIN learning.enrollments e ON e.course_id = c.id
         LEFT JOIN learning.units u ON u.course_id = c.id
         LEFT JOIN learning.lessons l ON l.unit_id = u.id
         LEFT JOIN learning.lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = $1 AND lp.passed_at IS NOT NULL
         WHERE e.user_id = $1 AND c.status = 'published'
         GROUP BY c.id, c.title
         ORDER BY c.title`,
        [auth.auth.userId]
      )
      return res.rows
    }
  )
