/**
 * src/modules/lessons/routes.ts
 * Endpoints: GET /lessons/:id (teoría, sin respuestas), admin CRUD de lecciones.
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

export const lessonsRoutes = new Elysia({ prefix: '/lessons' })
  // GET /lessons/:id - teoría y preguntas públicas (sin answer_key ni explanation)
  .get(
    '/:id',
    async ({ params, set }: any) => {
      const client = await db()
      const lesson = await client.query<{
        id: string; unit_id: string; position: number; title: string; theory: string; question_count: number
      }>(
        `SELECT l.id, l.unit_id, l.position, l.title, l.theory,
                COUNT(q.id) AS question_count
         FROM learning.lessons l
         LEFT JOIN learning.questions q ON q.lesson_id = l.id
         WHERE l.id = $1
         GROUP BY l.id, l.unit_id, l.position, l.title, l.theory`,
        [params.id]
      )
      if (lesson.rows.length === 0) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Lección no encontrada', 404)
      }
      return lesson.rows[0]
    }
  )
  // POST /lessons - admin crear lección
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
        return errorResponse('INSUFFICIENT_ROLE', 'Solo administradores pueden crear lecciones', 403)
      }

      const { unit_id, position, title, theory } = body as { unit_id: string; position: number; title: string; theory: string }
      const fields: Record<string, string> = {}
      if (!unit_id) fields.unit_id = 'Unidad requerida'
      if (!position || position < 1) fields.position = 'Posición debe ser > 0'
      if (!title) fields.title = 'Título requerido'
      if (!theory || theory.length < 100 || theory.length > 250) {
        fields.theory = 'La teoría debe tener entre 100 y 250 palabras'
      }
      if (Object.keys(fields).length > 0) {
        set.status = 422
        return errorResponse('VALIDATION_ERROR', 'Datos inválidos', 422, fields)
      }

      const client = await db()
      const res = await client.query<{ id: string }>(
        `INSERT INTO learning.lessons (unit_id, position, title, theory) VALUES ($1, $2, $3, $4) RETURNING id`,
        [unit_id, position, title, theory]
      )
      set.status = 201
      return { id: res.rows[0].id }
    },
    { body: t.Object({ unit_id: t.String(), position: t.Number(), title: t.String(), theory: t.String() }) }
  )
