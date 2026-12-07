/**
 * src/modules/notes/routes.ts
 * CRUD de notas del usuario: GET/POST /notes, GET/PATCH/DELETE /notes/:id.
 * Contrato: docs/API_SPEC.md, SPEC.md F08
 */

import { Elysia, t } from 'elysia'
import { db } from '../../db'
import { authenticate } from '../../middleware/introspect'
import { invalidPageResponse, pageResult, parsePage } from '../../http/pagination'

function errorResponse(code: string, message: string, status: number, fields?: Record<string, string>) {
  return new Response(
    JSON.stringify({ error: { code, message, ...(fields ? { fields } : {}) }, request_id: crypto.randomUUID() }),
    { status, headers: { 'content-type': 'application/json; charset=utf-8' } }
  )
}

export const notesRoutes = new Elysia({ prefix: '/notes' })
  .get(
    '',
    async ({ headers, query, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body as any
      }
      const auth = authResult.auth

      const page = parsePage(query)
      if (!page) {
        set.status = 422
        return invalidPageResponse()
      }
      const client = await db()
      const res = await client.query<{
        id: string; title: string; body: string; created_at: Date; updated_at: Date
      }>(
        `SELECT id, title, body, created_at, updated_at FROM learning.notes
         WHERE user_id = $1
           AND ($2::uuid IS NULL OR (updated_at, id) < (
             SELECT cursor_note.updated_at, cursor_note.id
             FROM learning.notes cursor_note
             WHERE cursor_note.id = $2 AND cursor_note.user_id = $1
           ))
         ORDER BY updated_at DESC, id DESC
         LIMIT $3`,
        [auth.userId, page.cursor, page.limit + 1]
      )
      return pageResult(res.rows, page.limit)
    }
  )
  .post(
    '',
    async ({ headers, body, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body as any
      }
      const auth = authResult.auth

      const { title, body: bodyText } = body as { title: string; body: string }
      const fields: Record<string, string> = {}
      if (!title || title.length < 1 || title.length > 100) {
        fields.title = 'Título debe tener entre 1 y 100 caracteres'
      }
      if (!bodyText || bodyText.length < 1 || bodyText.length > 5000) {
        fields.body = 'Cuerpo debe tener entre 1 y 5000 caracteres'
      }
      if (Object.keys(fields).length > 0) {
        set.status = 422
        return errorResponse('VALIDATION_ERROR', 'Datos inválidos', 422, fields)
      }

      const client = await db()
      const res = await client.query<{ id: string }>(
        `INSERT INTO learning.notes (user_id, title, body) VALUES ($1, $2, $3) RETURNING id`,
        [auth.userId, title, bodyText]
      )
      set.status = 201
      return { id: res.rows[0].id }
    },
    { body: t.Object({ title: t.String(), body: t.String() }) }
  )
  .get(
    '/:id',
    async ({ headers, params, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body as any
      }
      const auth = authResult.auth

      const client = await db()
      const res = await client.query<{ id: string; title: string; body: string }>(
        `SELECT id, title, body FROM learning.notes WHERE id = $1 AND user_id = $2`,
        [params.id, auth.userId]
      )
      if (res.rows.length === 0) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Nota no encontrada', 404)
      }
      return res.rows[0]
    }
  )
  .patch(
    '/:id',
    async ({ headers, params, body, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body as any
      }
      const auth = authResult.auth

      const { title, body: bodyText } = body as { title?: string; body?: string }
      const fields: Record<string, string> = {}
      if (title !== undefined && (title.length < 1 || title.length > 100)) {
        fields.title = 'Título debe tener entre 1 y 100 caracteres'
      }
      if (bodyText !== undefined && (bodyText.length < 1 || bodyText.length > 5000)) {
        fields.body = 'Cuerpo debe tener entre 1 y 5000 caracteres'
      }
      if (Object.keys(fields).length > 0) {
        set.status = 422
        return errorResponse('VALIDATION_ERROR', 'Datos inválidos', 422, fields)
      }

      const client = await db()
      const updateParts: string[] = []
      const values: any[] = []
      let idx = 1
      if (title !== undefined) { updateParts.push(`title = $${idx++}`); values.push(title) }
      if (bodyText !== undefined) { updateParts.push(`body = $${idx++}`); values.push(bodyText) }
      if (updateParts.length === 0) {
        set.status = 400
        return errorResponse('BAD_REQUEST', 'No hay campos para actualizar', 400)
      }
      updateParts.push(`updated_at = now()`)
      values.push(params.id, auth.userId)

      const res = await client.query<{ id: string }>(
        `UPDATE learning.notes SET ${updateParts.join(', ')} WHERE id = $${idx} AND user_id = $${idx + 1} RETURNING id`,
        values
      )
      if (res.rows.length === 0) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Nota no encontrada', 404)
      }
      return { id: res.rows[0].id }
    },
    { body: t.Object({ title: t.Optional(t.String()), body: t.Optional(t.String()) }) }
  )
  .delete(
    '/:id',
    async ({ headers, params, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body as any
      }
      const auth = authResult.auth

      const client = await db()
      const res = await client.query(
        `DELETE FROM learning.notes WHERE id = $1 AND user_id = $2`,
        [params.id, auth.userId]
      )
      if (res.rowCount === 0) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Nota no encontrada', 404)
      }
      set.status = 204
      return ''
    }
  )
