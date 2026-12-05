/**
 * src/modules/admin/routes.ts
 * Administración de contenido: CRUD de cursos, unidades, lecciones, preguntas, conceptos.
 * Publicación y archivo de cursos.
 * Contrato: docs/API_SPEC.md, SPEC.md F12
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

function requireAdmin(auth: { role: string }, set: any): boolean {
  if (!['admin'].includes(auth.role)) {
    set.status = 403
    return false
  }
  return true
}

export const adminRoutes = new Elysia({ prefix: '/admin' })

// ----- Cursos -----
adminRoutes.get(
  '/courses',
  async ({ headers, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query<{
      id: string; slug: string; version: number; title: string; description: string; status: string; created_at: Date
    }>('SELECT id, slug, version, title, description, status, created_at FROM learning.courses ORDER BY created_at DESC')
    return res.rows
  }
)

adminRoutes.post(
  '/courses',
  async ({ headers, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { slug, version, title, description, language = 'es' } = body as { slug: string; version?: number; title: string; description: string; language?: string }
    const client = await db()
    const res = await client.query<{ id: string }>(
      `INSERT INTO learning.courses (slug, version, title, description, language, status) VALUES ($1, $2, $3, $4, $5, 'draft') RETURNING id`,
      [slug, version ?? 1, title, description, language]
    )
    set.status = 201
    return { id: res.rows[0].id }
  },
  { body: t.Object({ slug: t.String(), title: t.String(), description: t.String(), version: t.Optional(t.Number()), language: t.Optional(t.String()) }) }
)

adminRoutes.get(
  '/courses/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query('SELECT * FROM learning.courses WHERE id = $1', [params.id])
    if (res.rows.length === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Curso no encontrado', 404) }
    return res.rows[0]
  }
)

adminRoutes.patch(
  '/courses/:id',
  async ({ headers, params, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { slug, version, title, description, language, status } = body as any
    const parts: string[] = []
    const vals: any[] = []
    let idx = 1
    if (slug !== undefined) { parts.push(`slug = $${idx++}`); vals.push(slug) }
    if (version !== undefined) { parts.push(`version = $${idx++}`); vals.push(version) }
    if (title !== undefined) { parts.push(`title = $${idx++}`); vals.push(title) }
    if (description !== undefined) { parts.push(`description = $${idx++}`); vals.push(description) }
    if (language !== undefined) { parts.push(`language = $${idx++}`); vals.push(language) }
    if (status !== undefined) { parts.push(`status = $${idx++}`); vals.push(status) }
    if (parts.length === 0) { set.status = 400; return errorResponse('BAD_REQUEST', 'No hay campos para actualizar', 400) }
    parts.push(`updated_at = now()`)
    vals.push(params.id)

    const client = await db()
    const res = await client.query(`UPDATE learning.courses SET ${parts.join(', ')} WHERE id = $${idx} RETURNING *`, vals)
    if (res.rows.length === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Curso no encontrado', 404) }
    return res.rows[0]
  }
)

adminRoutes.delete(
  '/courses/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    // Solo borrar borradores no referenciados
    const res = await client.query(
      `DELETE FROM learning.courses WHERE id = $1 AND status = 'draft'
       AND NOT EXISTS (SELECT 1 FROM learning.units WHERE course_id = $1)
       RETURNING id`,
      [params.id]
    )
    if (res.rowCount === 0) { set.status = 409; return errorResponse('CANNOT_DELETE', 'Solo se pueden borrar borradores sin unidades', 409) }
    set.status = 204
    return ''
  }
)

// ----- Publicar / Archivar curso -----
adminRoutes.post(
  '/courses/:id/publish',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const course = await client.query<{ status: string }>('SELECT status FROM learning.courses WHERE id = $1', [params.id])
    if (course.rows.length === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Curso no encontrado', 404) }

    // Validar árbol completo: al menos 1 unidad, cada unidad al menos 1 lección, cada lección al menos 5 preguntas
    const units = await client.query<{ id: string }>('SELECT id FROM learning.units WHERE course_id = $1', [params.id])
    if (units.rows.length === 0) { set.status = 422; return errorResponse('INCOMPLETE', 'El curso debe tener al menos una unidad', 422) }

    for (const u of units.rows) {
      const lessons = await client.query<{ id: string }>('SELECT id FROM learning.lessons WHERE unit_id = $1', [u.id])
      if (lessons.rows.length === 0) { set.status = 422; return errorResponse('INCOMPLETE', 'Cada unidad debe tener al menos una lección', 422) }
      for (const l of lessons.rows) {
        const questions = await client.query<{ id: string }>('SELECT id FROM learning.questions WHERE lesson_id = $1', [l.id])
        if (questions.rows.length < 5) { set.status = 422; return errorResponse('INCOMPLETE', 'Cada lección debe tener al menos 5 preguntas publicadas', 422) }
      }
    }

    await client.query('UPDATE learning.courses SET status = $1, updated_at = now() WHERE id = $2', ['published', params.id])
    return { status: 'published' }
  }
)

adminRoutes.post(
  '/courses/:id/archive',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    await client.query('UPDATE learning.courses SET status = $1, updated_at = now() WHERE id = $2', ['archived', params.id])
    return { status: 'archived' }
  }
)

// ----- Unidades -----
adminRoutes.get(
  '/units',
  async ({ headers, query, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query('SELECT * FROM learning.units ORDER BY course_id, position')
    return res.rows
  }
)

adminRoutes.post(
  '/units',
  async ({ headers, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { course_id, position, title } = body as { course_id: string; position: number; title: string }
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

adminRoutes.get(
  '/units/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query('SELECT * FROM learning.units WHERE id = $1', [params.id])
    if (res.rows.length === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Unidad no encontrada', 404) }
    return res.rows[0]
  }
)

adminRoutes.patch(
  '/units/:id',
  async ({ headers, params, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { position, title } = body as any
    const client = await db()
    const res = await client.query(
      `UPDATE learning.units SET position = $1, title = $2, updated_at = now() WHERE id = $3 RETURNING id`,
      [position, title, params.id]
    )
    if (res.rowCount === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Unidad no encontrada', 404) }
    return { id: params.id }
  }
)

adminRoutes.delete(
  '/units/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query(
      `DELETE FROM learning.units WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM learning.lessons WHERE unit_id = $1) RETURNING id`,
      [params.id]
    )
    if (res.rowCount === 0) { set.status = 409; return errorResponse('CANNOT_DELETE', 'Solo se pueden borrar unidades sin lecciones', 409) }
    set.status = 204
    return ''
  }
)

// ----- Lecciones -----
adminRoutes.get(
  '/lessons',
  async ({ headers, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query('SELECT * FROM learning.lessons ORDER BY unit_id, position')
    return res.rows
  }
)

adminRoutes.post(
  '/lessons',
  async ({ headers, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { unit_id, position, title, theory } = body as { unit_id: string; position: number; title: string; theory: string }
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

adminRoutes.get(
  '/lessons/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query('SELECT * FROM learning.lessons WHERE id = $1', [params.id])
    if (res.rows.length === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Lección no encontrada', 404) }
    return res.rows[0]
  }
)

adminRoutes.patch(
  '/lessons/:id',
  async ({ headers, params, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { position, title, theory } = body as any
    const client = await db()
    const res = await client.query(
      `UPDATE learning.lessons SET position = $1, title = $2, theory = $3, updated_at = now() WHERE id = $4 RETURNING id`,
      [position, title, theory, params.id]
    )
    if (res.rowCount === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Lección no encontrada', 404) }
    return { id: params.id }
  }
)

adminRoutes.delete(
  '/lessons/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query(
      `DELETE FROM learning.lessons WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM learning.questions WHERE lesson_id = $1) RETURNING id`,
      [params.id]
    )
    if (res.rowCount === 0) { set.status = 409; return errorResponse('CANNOT_DELETE', 'Solo se pueden borrar lecciones sin preguntas', 409) }
    set.status = 204
    return ''
  }
)

// ----- Preguntas -----
adminRoutes.get(
  '/questions',
  async ({ headers, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query('SELECT * FROM learning.questions ORDER BY lesson_id, position')
    return res.rows
  }
)

adminRoutes.post(
  '/questions',
  async ({ headers, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { lesson_id, position, type, prompt, code, payload, answer_key, explanation } = body as any
    const client = await db()
    const res = await client.query<{ id: string }>(
      `INSERT INTO learning.questions (lesson_id, position, type, prompt, code, payload, answer_key, explanation)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [lesson_id, position, type, prompt, code ?? null, JSON.stringify(payload), JSON.stringify(answer_key), explanation]
    )
    set.status = 201
    return { id: res.rows[0].id }
  },
  { body: t.Any() }
)

adminRoutes.get(
  '/questions/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query('SELECT * FROM learning.questions WHERE id = $1', [params.id])
    if (res.rows.length === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Pregunta no encontrada', 404) }
    return res.rows[0]
  }
)

adminRoutes.patch(
  '/questions/:id',
  async ({ headers, params, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { position, type, prompt, code, payload, answer_key, explanation } = body as any
    const client = await db()
    const res = await client.query(
      `UPDATE learning.questions SET position = $1, type = $2, prompt = $3, code = $4, payload = $5, answer_key = $6, explanation = $7, updated_at = now() WHERE id = $8 RETURNING id`,
      [position, type, prompt, code ?? null, JSON.stringify(payload), JSON.stringify(answer_key), explanation, params.id]
    )
    if (res.rowCount === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Pregunta no encontrada', 404) }
    return { id: params.id }
  }
)

adminRoutes.delete(
  '/questions/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    await client.query('DELETE FROM learning.questions WHERE id = $1', [params.id])
    set.status = 204
    return ''
  }
)

// ----- Conceptos -----
adminRoutes.get(
  '/concepts',
  async ({ headers, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query('SELECT * FROM learning.concepts ORDER BY course_id, title')
    return res.rows
  }
)

adminRoutes.post(
  '/concepts',
  async ({ headers, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { course_id, title, definition, example } = body as { course_id: string; title: string; definition: string; example?: string }
    const client = await db()
    const res = await client.query<{ id: string }>(
      `INSERT INTO learning.concepts (course_id, title, definition, example) VALUES ($1, $2, $3, $4) RETURNING id`,
      [course_id, title, definition, example ?? null]
    )
    set.status = 201
    return { id: res.rows[0].id }
  },
  { body: t.Object({ course_id: t.String(), title: t.String(), definition: t.String(), example: t.Optional(t.String()) }) }
)

adminRoutes.get(
  '/concepts/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    const res = await client.query('SELECT * FROM learning.concepts WHERE id = $1', [params.id])
    if (res.rows.length === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Concepto no encontrado', 404) }
    return res.rows[0]
  }
)

adminRoutes.patch(
  '/concepts/:id',
  async ({ headers, params, body, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const { title, definition, example } = body as any
    const client = await db()
    const res = await client.query(
      `UPDATE learning.concepts SET title = $1, definition = $2, example = $3 WHERE id = $4 RETURNING id`,
      [title, definition, example, params.id]
    )
    if (res.rowCount === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Concepto no encontrado', 404) }
    return { id: params.id }
  }
)

adminRoutes.delete(
  '/concepts/:id',
  async ({ headers, params, set }: any) => {
    const authResult = await authenticate(headers)
    if (!authResult.ok) { set.status = authResult.status; return authResult.body as any }
    const auth = authResult.auth
    if (!requireAdmin(auth, set)) return authResult.body as any

    const client = await db()
    await client.query('DELETE FROM learning.concepts WHERE id = $1', [params.id])
    set.status = 204
    return ''
  }
)
