/**
 * src/modules/admin/routes.ts
 * Administración de contenido: CRUD de cursos, unidades, lecciones, preguntas, conceptos.
 * Publicación y archivo de cursos.
 * Contrato: docs/API_SPEC.md, SPEC.md F12
 */

import { Elysia, t } from 'elysia'
import { db } from '../../db'
import { authenticate } from '../../middleware/introspect'
import { validateQuestionRecord } from '../questions/validation'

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

type DraftResource = 'course' | 'unit' | 'lesson' | 'question' | 'concept'

async function requireDraftResource(client: any, resource: DraftResource, id: string, set: any) {
  const queries: Record<DraftResource, string> = {
    course: 'SELECT status FROM learning.courses WHERE id = $1',
    unit: `SELECT c.status FROM learning.units u JOIN learning.courses c ON c.id = u.course_id WHERE u.id = $1`,
    lesson: `SELECT c.status FROM learning.lessons l JOIN learning.units u ON u.id = l.unit_id JOIN learning.courses c ON c.id = u.course_id WHERE l.id = $1`,
    question: `SELECT c.status FROM learning.questions q JOIN learning.lessons l ON l.id = q.lesson_id JOIN learning.units u ON u.id = l.unit_id JOIN learning.courses c ON c.id = u.course_id WHERE q.id = $1`,
    concept: `SELECT c.status FROM learning.concepts x JOIN learning.courses c ON c.id = x.course_id WHERE x.id = $1`,
  }
  const result = await client.query(queries[resource], [id])
  if (result.rows.length === 0) {
    set.status = 404
    return errorResponse('NOT_FOUND', 'Recurso no encontrado', 404)
  }
  if (result.rows[0].status !== 'draft') {
    set.status = 409
    return errorResponse('COURSE_IMMUTABLE', 'El contenido de un curso publicado o archivado es inmutable', 409)
  }
  return null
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

    const { slug, version, title, description, language } = body as any
    const parts: string[] = []
    const vals: any[] = []
    let idx = 1
    if (slug !== undefined) { parts.push(`slug = $${idx++}`); vals.push(slug) }
    if (version !== undefined) { parts.push(`version = $${idx++}`); vals.push(version) }
    if (title !== undefined) { parts.push(`title = $${idx++}`); vals.push(title) }
    if (description !== undefined) { parts.push(`description = $${idx++}`); vals.push(description) }
    if (language !== undefined) { parts.push(`language = $${idx++}`); vals.push(language) }
    if (parts.length === 0) { set.status = 400; return errorResponse('BAD_REQUEST', 'No hay campos para actualizar', 400) }
    parts.push(`updated_at = now()`)
    vals.push(params.id)

    const client = await db()
    const blocked = await requireDraftResource(client, 'course', params.id, set)
    if (blocked) return blocked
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
    if (course.rows[0].status !== 'draft') { set.status = 409; return errorResponse('COURSE_IMMUTABLE', 'Solo se pueden publicar cursos en borrador', 409) }

    // Validar árbol completo: al menos 1 unidad, cada unidad al menos 1 lección, cada lección al menos 5 preguntas
    const units = await client.query<{ id: string }>('SELECT id FROM learning.units WHERE course_id = $1', [params.id])
    if (units.rows.length === 0) { set.status = 422; return errorResponse('INCOMPLETE', 'El curso debe tener al menos una unidad', 422) }

    for (const u of units.rows) {
      const lessons = await client.query<{ id: string; theory: string }>('SELECT id, theory FROM learning.lessons WHERE unit_id = $1', [u.id])
      if (lessons.rows.length === 0) { set.status = 422; return errorResponse('INCOMPLETE', 'Cada unidad debe tener al menos una lección', 422) }
      for (const l of lessons.rows) {
        const wordCount = l.theory.trim().split(/\s+/).length
        if (wordCount < 100 || wordCount > 250) {
          set.status = 422
          return errorResponse('INVALID_LESSON', `La lección ${l.id} debe tener teoría de 100 a 250 palabras`, 422)
        }
        const questions = await client.query<{
          id: string; type: string; prompt: string; payload: unknown; answer_key: unknown; explanation: string
        }>(
          'SELECT id, type, prompt, payload, answer_key, explanation FROM learning.questions WHERE lesson_id = $1 ORDER BY position',
          [l.id]
        )
        if (questions.rows.length !== 5) {
          set.status = 422
          return errorResponse('INVALID_LESSON', `La lección ${l.id} debe tener exactamente 5 preguntas`, 422)
        }
        for (const question of questions.rows) {
          const payload = typeof question.payload === 'string' ? JSON.parse(question.payload) : question.payload
          const answerKey = typeof question.answer_key === 'string' ? JSON.parse(question.answer_key) : question.answer_key
          const issue = validateQuestionRecord({ ...question, payload, answer_key: answerKey })
          if (issue) {
            set.status = 422
            return errorResponse('INVALID_QUESTION', `Pregunta ${question.id}: ${issue}`, 422)
          }
        }
      }
    }

    const published = await client.query(
      `UPDATE learning.courses SET status = 'published', updated_at = now()
       WHERE id = $1 AND status = 'draft'`,
      [params.id]
    )
    if (published.rowCount === 0) {
      set.status = 409
      return errorResponse('COURSE_IMMUTABLE', 'El curso cambió de estado y ya no se puede publicar', 409)
    }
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
    const course = await client.query<{ status: string }>('SELECT status FROM learning.courses WHERE id = $1', [params.id])
    if (course.rows.length === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Curso no encontrado', 404) }
    if (course.rows[0].status !== 'published') {
      set.status = 409
      return errorResponse('COURSE_STATE_CONFLICT', 'Solo se pueden archivar cursos publicados', 409)
    }
    await client.query(
      `UPDATE learning.courses SET status = 'archived', updated_at = now() WHERE id = $1 AND status = 'published'`,
      [params.id]
    )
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
    const blocked = await requireDraftResource(client, 'course', course_id, set)
    if (blocked) return blocked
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
    const blocked = await requireDraftResource(client, 'unit', params.id, set)
    if (blocked) return blocked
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
    const blocked = await requireDraftResource(client, 'unit', params.id, set)
    if (blocked) return blocked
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
    const blocked = await requireDraftResource(client, 'unit', unit_id, set)
    if (blocked) return blocked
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
    const blocked = await requireDraftResource(client, 'lesson', params.id, set)
    if (blocked) return blocked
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
    const blocked = await requireDraftResource(client, 'lesson', params.id, set)
    if (blocked) return blocked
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
    const blocked = await requireDraftResource(client, 'lesson', lesson_id, set)
    if (blocked) return blocked
    if (!Number.isInteger(position) || position < 1) {
      set.status = 422
      return errorResponse('VALIDATION_ERROR', 'Datos inválidos', 422, { position: 'Debe ser un entero mayor que cero' })
    }
    const issue = validateQuestionRecord({ type, prompt, payload, answer_key, explanation })
    if (issue) {
      set.status = 422
      return errorResponse('VALIDATION_ERROR', issue, 422)
    }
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

    const client = await db()
    const blocked = await requireDraftResource(client, 'question', params.id, set)
    if (blocked) return blocked
    const current = await client.query<any>('SELECT * FROM learning.questions WHERE id = $1', [params.id])
    if (current.rows.length === 0) { set.status = 404; return errorResponse('NOT_FOUND', 'Pregunta no encontrada', 404) }
    const values = { ...current.rows[0], ...(body as any) }
    if (!Number.isInteger(values.position) || values.position < 1) {
      set.status = 422
      return errorResponse('VALIDATION_ERROR', 'Datos inválidos', 422, { position: 'Debe ser un entero mayor que cero' })
    }
    const payload = typeof values.payload === 'string' ? JSON.parse(values.payload) : values.payload
    const answerKey = typeof values.answer_key === 'string' ? JSON.parse(values.answer_key) : values.answer_key
    const issue = validateQuestionRecord({ ...values, payload, answer_key: answerKey })
    if (issue) {
      set.status = 422
      return errorResponse('VALIDATION_ERROR', issue, 422)
    }
    const allowed = ['position', 'type', 'prompt', 'code', 'payload', 'answer_key', 'explanation'] as const
    const parts: string[] = []
    const updateValues: any[] = []
    let parameter = 1
    for (const field of allowed) {
      if (Object.prototype.hasOwnProperty.call(body, field)) {
        parts.push(`${field} = $${parameter++}`)
        const value = field === 'payload' ? JSON.stringify(payload)
          : field === 'answer_key' ? JSON.stringify(answerKey)
          : values[field]
        updateValues.push(value)
      }
    }
    if (parts.length === 0) {
      set.status = 400
      return errorResponse('BAD_REQUEST', 'No hay campos para actualizar', 400)
    }
    parts.push('updated_at = now()')
    updateValues.push(params.id)
    const res = await client.query(
      `UPDATE learning.questions SET ${parts.join(', ')} WHERE id = $${parameter} RETURNING id`,
      updateValues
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
    const blocked = await requireDraftResource(client, 'question', params.id, set)
    if (blocked) return blocked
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
    const blocked = await requireDraftResource(client, 'course', course_id, set)
    if (blocked) return blocked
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
    const blocked = await requireDraftResource(client, 'concept', params.id, set)
    if (blocked) return blocked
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
    const blocked = await requireDraftResource(client, 'concept', params.id, set)
    if (blocked) return blocked
    await client.query('DELETE FROM learning.concepts WHERE id = $1', [params.id])
    set.status = 204
    return ''
  }
)
