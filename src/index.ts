/**
 * src/index.ts
 * Punto de entrada de quackcode-learning-api.
 * Servidor Elysia con rutas de contenido, intentos, progreso, gamificación,
 * repaso, notas, conceptos, logros y administración.
 * Valida tokens vía introspección HTTP a Auth API (falla cerrado 503).
 */

import { Elysia } from 'elysia'
import { config, validateConfig } from './config'
import { coursesRoutes } from './modules/courses/routes'
import { lessonsRoutes } from './modules/lessons/routes'
import { attemptsRoutes } from './modules/attempts/routes'
import { progressRoutes } from './modules/progress/routes'
import { gamificationRoutes } from './modules/gamification/routes'
import { reviewRoutes } from './modules/review/routes'
import { notesRoutes } from './modules/notes/routes'
import { conceptsRoutes } from './modules/concepts/routes'
import { achievementsRoutes } from './modules/achievements/routes'
import { adminRoutes } from './modules/admin/routes'
import { closeDb } from './db'

validateConfig()

const app = new Elysia()
  // Health / Ready
  .get('/health', () => ({ status: 'ok' }))
  .get('/ready', async () => {
    try {
      const { db } = await import('./db')
      const client = await db()
      await client.query('SELECT 1')
      return { status: 'ready' }
    } catch {
      return new Response(JSON.stringify({ status: 'not ready' }), { status: 503 })
    }
  })
  // Endpoints funcionales versionados; health/ready quedan sin prefijo.
  .group('/v1', (api) => api
    .use(coursesRoutes)
    .use(lessonsRoutes)
    .use(attemptsRoutes)
    .use(progressRoutes)
    .use(gamificationRoutes)
    .use(reviewRoutes)
    .use(notesRoutes)
    .use(conceptsRoutes)
    .use(achievementsRoutes)
    .use(adminRoutes))
  // Manejo global de errores
  .onError(({ code, error, set }) => {
    if (code === 'NOT_FOUND') {
      set.status = 404
      return { error: { code: 'NOT_FOUND', message: 'Recurso no encontrado' }, request_id: crypto.randomUUID() }
    }
    if (code === 'VALIDATION') {
      set.status = 422
      const details = error as any
      const issues = Array.isArray(details.all) ? details.all : [details]
      const fields: Record<string, string> = {}
      for (const issue of issues) {
        const field = String(issue.path ?? '').split('/').filter(Boolean).pop()
        if (field) fields[field] = String(issue.message ?? 'Valor inválido')
      }
      return {
        error: { code: 'VALIDATION_ERROR', message: 'Datos inválidos', ...(Object.keys(fields).length ? { fields } : {}) },
        request_id: crypto.randomUUID(),
      }
    }
    if (code === 'PARSE') {
      set.status = 400
      return { error: { code: 'BAD_REQUEST', message: 'JSON inválido' }, request_id: crypto.randomUUID() }
    }
    const databaseCode = (error as any)?.code
    if (databaseCode === '23505') {
      set.status = 409
      return { error: { code: 'CONFLICT', message: 'El recurso ya existe' }, request_id: crypto.randomUUID() }
    }
    if (databaseCode === '23503') {
      set.status = 404
      return { error: { code: 'NOT_FOUND', message: 'El recurso relacionado no existe' }, request_id: crypto.randomUUID() }
    }
    if (databaseCode === '23514' || databaseCode === '22P02') {
      set.status = 422
      return { error: { code: 'VALIDATION_ERROR', message: 'Datos inválidos' }, request_id: crypto.randomUUID() }
    }
    if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH'].includes(databaseCode)) {
      set.status = 503
      return { error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Servicio de datos no disponible' }, request_id: crypto.randomUUID() }
    }
    const requestId = crypto.randomUUID()
    console.error(`[Learning API] request_id=${requestId} code=${String(code)}`, error)
    set.status = 500
    return { error: { code: 'INTERNAL_ERROR', message: 'Error interno del servidor' }, request_id: requestId }
  })

app.listen({ port: config.port, hostname: '0.0.0.0' })

console.log(`quackcode-learning-api escuchando en http://0.0.0.0:${config.port}`)

process.on('SIGTERM', async () => {
  await closeDb()
  process.exit(0)
})
process.on('SIGINT', async () => {
  await closeDb()
  process.exit(0)
})
