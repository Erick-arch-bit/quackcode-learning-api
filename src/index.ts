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
import { unitsRoutes } from './modules/units/routes'
import { lessonsRoutes } from './modules/lessons/routes'
import { questionsRoutes } from './modules/questions/routes'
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
  // Rutas de API (cada una con su propio prefijo)
  .use(coursesRoutes)       // /courses
  .use(unitsRoutes)         // /units
  .use(lessonsRoutes)       // /lessons
  .use(questionsRoutes)     // /questions
  .use(attemptsRoutes)      // /attempts
  .use(progressRoutes)      // /progress
  .use(gamificationRoutes)  // /stats
  .use(reviewRoutes)        // /review
  .use(notesRoutes)         // /notes
  .use(conceptsRoutes)      // /concepts
  .use(achievementsRoutes)  // /achievements
  .use(adminRoutes)         // /admin/{colección}
  // Manejo global de errores
  .onError(({ code, error, set }) => {
    if (code === 'NOT_FOUND') {
      set.status = 404
      return { error: { code: 'NOT_FOUND', message: 'Recurso no encontrado' }, request_id: crypto.randomUUID() }
    }
    console.error(error)
    set.status = 500
    return { error: { code: 'INTERNAL_ERROR', message: 'Error interno del servidor' }, request_id: crypto.randomUUID() }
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
