/**
 * src/modules/questions/routes.ts
 * Endpoints admin: CRUD de preguntas. Las preguntas públicas se devuelven sin answer_key.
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

export const questionsRoutes = new Elysia({ prefix: '/questions' })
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
        return errorResponse('INSUFFICIENT_ROLE', 'Solo administradores pueden crear preguntas', 403)
      }

      const { lesson_id, position, type, prompt, code, payload, answer_key, explanation } = body as {
        lesson_id: string; position: number; type: string; prompt: string; code?: string;
        payload: any; answer_key: any; explanation: string
      }
      const validTypes = ['single_choice', 'true_false', 'fill_choice', 'order_code', 'predict_output', 'find_error', 'match_pairs', 'multiple_choice']
      const fields: Record<string, string> = {}
      if (!lesson_id) fields.lesson_id = 'Lección requerida'
      if (!position || position < 1) fields.position = 'Posición debe ser > 0'
      if (!type || !validTypes.includes(type)) fields.type = 'Tipo de pregunta inválido'
      if (!prompt) fields.prompt = 'Prompt requerido'
      if (!explanation) fields.explanation = 'Explicación requerida'
      if (!payload) fields.payload = 'Payload requerido'
      if (Object.keys(fields).length > 0) {
        set.status = 422
        return errorResponse('VALIDATION_ERROR', 'Datos inválidos', 422, fields)
      }

      const client = await db()
      const res = await client.query<{ id: string }>(
        `INSERT INTO learning.questions (lesson_id, position, type, prompt, code, payload, answer_key, explanation)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [lesson_id, position, type, prompt, code ?? null, JSON.stringify(payload), JSON.stringify(answer_key), explanation]
      )
      set.status = 201
      return { id: res.rows[0].id }
    },
    { body: t.Object({ lesson_id: t.String(), position: t.Number(), type: t.String(), prompt: t.String(), code: t.Optional(t.String()), payload: t.Any(), answer_key: t.Any(), explanation: t.String() }) }
  )
