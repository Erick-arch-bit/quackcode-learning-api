/**
 * src/modules/units/routes.ts
 * Endpoints admin: CRUD de unidades.
 */

import { Elysia, t } from 'elysia'
import { db } from '../../db'
import { authenticate } from '../../middleware/introspect'

function errorResponse(code: string, message: string, status: number, fields?: Record<string, string>) {
  return new Response(
    JSON.stringify({ error: { code, message, ...(fields ? { fields } : {}) }, request_id: crypto.randomUUID() }),
    { status, headers: { 'content-type': 'application/json; charset=utf-8' } }
  )
}

export const unitsRoutes = new Elysia({ prefix: '/units' })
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
        return errorResponse('INSUFFICIENT_ROLE', 'Solo administradores pueden crear unidades', 403)
      }

      const { course_id, position, title } = body as { course_id: string; position: number; title: string }
      const fields: Record<string, string> = {}
      if (!course_id) fields.course_id = 'Curso requerido'
      if (!position || position < 1) fields.position = 'Posición debe ser > 0'
      if (!title) fields.title = 'Título requerido'
      if (Object.keys(fields).length > 0) {
        set.status = 422
        return errorResponse('VALIDATION_ERROR', 'Datos inválidos', 422, fields)
      }

      const client = await db()
      const res = await client.query<{ id: string }>(
        `INSERT INTO learning.units (course_id, position, title) VALUES ($1, $2, $3) RETURNING id`,
        [course_id, position, title]
      )
      set.status = 201
      return { id: res.rows[0].id }
    },
    { body: t.Object({ course_id: t.String(), position: t.Number(), title: t.String() }) }
  )
  .get(
    '/:courseId',
    async ({ params, set }: any) => {
      const client = await db()
      const res = await client.query<{
        id: string; course_id: string; position: number; title: string
      }>(
        `SELECT id, course_id, position, title FROM learning.units WHERE course_id = $1 ORDER BY position`,
        [params.courseId]
      )
      return res.rows
    }
  )
