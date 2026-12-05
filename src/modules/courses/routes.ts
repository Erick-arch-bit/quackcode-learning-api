/**
 * src/modules/courses/routes.ts
 * Endpoints: GET /courses (catálogo publicado), admin CRUD de cursos.
 * Contrato: docs/API_SPEC.md
 */

import { Elysia, t } from 'elysia'
import { db } from '../../db'
import { authenticate } from '../../middleware/introspect'

function errorResponse(code: string, message: string, status: number, fields?: Record<string, string>) {
  return new Response(
    JSON.stringify({
      error: { code, message, ...(fields ? { fields } : {}) },
      request_id: crypto.randomUUID(),
    }),
    { status, headers: { 'content-type': 'application/json; charset=utf-8' } }
  )
}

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

export const coursesRoutes = new Elysia({ prefix: '/courses' })
  // GET /courses - catálogo publicado
  .get(
    '',
    async ({ query, set }: any) => {
      const limit = Math.min(Math.max(Number(query.limit ?? 20), 1), 50)
      const cursor = query.cursor ? String(query.cursor) : undefined

      const client = await db()
      const res = await client.query<{
        id: string; slug: string; version: number; title: string; description: string;
        language: string; status: string; created_at: Date
      }>(
        `SELECT id, slug, version, title, description, language, status, created_at
         FROM learning.courses
         WHERE status = 'published'
         ORDER BY created_at DESC`
      )

      return paginate(res.rows, limit, cursor)
    }
  )
  // POST /courses/:id/enroll - inscribir al usuario autenticado en un curso publicado.
  .post(
    '/:id/enroll',
    async ({ params, headers, set }: any) => {
      const auth = await authenticate(headers)
      if (!auth.ok) {
        set.status = auth.status
        return auth.body
      }

      const client = await db()
      const course = await client.query<{ id: string; status: string; enrolled_at: Date | null }>(
        `SELECT c.id, c.status, e.created_at AS enrolled_at
         FROM learning.courses c
         LEFT JOIN learning.enrollments e ON e.course_id = c.id AND e.user_id = $2
         WHERE c.id = $1 AND (c.status = 'published' OR e.user_id IS NOT NULL)`,
        [params.id, auth.auth.userId]
      )
      if (course.rows.length === 0) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Curso publicado no encontrado', 404)
      }

      if (course.rows[0].status === 'published' && course.rows[0].enrolled_at === null) {
        await client.query(
          `INSERT INTO learning.enrollments (user_id, course_id)
           VALUES ($1, $2) ON CONFLICT (user_id, course_id) DO NOTHING`,
          [auth.auth.userId, params.id]
        )
      }
      const enrollment = await client.query<{ created_at: Date }>(
        `SELECT created_at FROM learning.enrollments WHERE user_id = $1 AND course_id = $2`,
        [auth.auth.userId, params.id]
      )
      set.status = 200
      return { course_id: params.id, enrolled_at: enrollment.rows[0].created_at }
    }
  )
  // GET /courses/:id/units - unidades y estado de desbloqueo de cada lección.
  .get(
    '/:id/units',
    async ({ params, headers, set }: any) => {
      const auth = await authenticate(headers)
      if (!auth.ok) {
        set.status = auth.status
        return auth.body
      }

      const client = await db()
      const course = await client.query<{ id: string }>(
        `SELECT c.id FROM learning.courses c
         JOIN learning.enrollments e ON e.course_id = c.id AND e.user_id = $2
         WHERE c.id = $1 AND c.status IN ('published', 'archived')`,
        [params.id, auth.auth.userId]
      )
      if (course.rows.length === 0) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Curso inscrito no encontrado', 404)
      }

      const lessons = await client.query<{
        unit_id: string; unit_position: number; unit_title: string;
        id: string; position: number; title: string; passed_at: Date | null;
      }>(
        `SELECT u.id AS unit_id, u.position AS unit_position, u.title AS unit_title,
                l.id, l.position, l.title, lp.passed_at
         FROM learning.units u
         JOIN learning.lessons l ON l.unit_id = u.id
         LEFT JOIN learning.lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = $2
         WHERE u.course_id = $1
         ORDER BY u.position, l.position`,
        [params.id, auth.auth.userId]
      )

      const units = new Map<string, { id: string; course_id: string; position: number; title: string; lessons: unknown[] }>()
      let previousPassed = true
      for (const lesson of lessons.rows) {
        let unit = units.get(lesson.unit_id)
        if (!unit) {
          unit = {
            id: lesson.unit_id,
            course_id: params.id,
            position: lesson.unit_position,
            title: lesson.unit_title,
            lessons: [],
          }
          units.set(lesson.unit_id, unit)
        }
        const passed = lesson.passed_at !== null
        unit.lessons.push({
          id: lesson.id,
          unit_id: lesson.unit_id,
          position: lesson.position,
          title: lesson.title,
          status: passed ? 'passed' : previousPassed ? 'available' : 'locked',
        })
        previousPassed = passed
      }
      return [...units.values()]
    }
  )
  // POST /courses - admin crear curso (borrador)
  .post(
    '',
    async ({ headers, body, set }: any) => {
      const auth = await authenticate(headers)
      if (!auth.ok) {
        set.status = auth.status
        return auth.body
      }
      if (!['admin'].includes(auth.auth.role)) {
        set.status = 403
        return errorResponse('INSUFFICIENT_ROLE', 'Solo administradores pueden crear cursos', 403)
      }

      const { slug, version, title, description, language = 'es' } = body as {
        slug: string; version?: number; title: string; description: string; language?: string
      }
      const fields: Record<string, string> = {}
      if (!slug || slug.length < 1) fields.slug = 'Slug requerido'
      if (!title || title.length < 1) fields.title = 'Título requerido'
      if (!description || description.length < 1) fields.description = 'Descripción requerida'
      if (Object.keys(fields).length > 0) {
        set.status = 422
        return errorResponse('VALIDATION_ERROR', 'Datos inválidos', 422, fields)
      }

      const client = await db()
      const res = await client.query<{ id: string }>(
        `INSERT INTO learning.courses (slug, version, title, description, language, status)
         VALUES ($1, $2, $3, $4, $5, 'draft')
         RETURNING id`,
        [slug, version ?? 1, title, description, language]
      )
      set.status = 201
      return { id: res.rows[0].id }
    },
    { body: t.Object({ slug: t.String(), title: t.String(), description: t.String(), version: t.Optional(t.Number()), language: t.Optional(t.String()) }) }
  )
