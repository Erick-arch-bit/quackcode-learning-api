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
