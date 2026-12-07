/**
 * src/modules/attempts/routes.ts
 * Endpoints de intentos: iniciar, responder, finalizar, abandonar.
 * Contrato: docs/API_SPEC.md, EXERCISE_ENGINE.md, GAMIFICATION.md
 */

import { Elysia, t } from 'elysia'
import { db } from '../../db'
import { authenticate } from '../../middleware/introspect'
import { parseAnswerKey } from '../questions/validation'

function errorResponse(code: string, message: string, status: number, fields?: Record<string, string>) {
  return new Response(
    JSON.stringify({ error: { code, message, ...(fields ? { fields } : {}) }, request_id: crypto.randomUUID() }),
    { status, headers: { 'content-type': 'application/json; charset=utf-8' } }
  )
}

const validTypes = ['single_choice', 'true_false', 'fill_choice', 'order_code', 'predict_output', 'find_error', 'match_pairs', 'multiple_choice']

export const attemptsRoutes = new Elysia({ prefix: '/attempts' })
  // POST /attempts - iniciar intento
  .post(
    '',
    async ({ body, headers, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body
      }
      const auth = authResult.auth

      const { lesson_id, mode = 'lesson' } = body as { lesson_id: string; mode?: string }
      if (!['lesson', 'review'].includes(mode)) {
        set.status = 422
        return errorResponse('VALIDATION_ERROR', 'Modo de intento inválido', 422, { mode: 'Usa lesson o review' })
      }
      if (!lesson_id) {
        set.status = 422
        return errorResponse('VALIDATION_ERROR', 'lesson_id requerido', 422, { lesson_id: 'Requerido' })
      }

      const client = await db()
      await client.query('BEGIN')
      try {
        await lockStatsAndRecoverLives(client, auth.userId)
        const access: any = await client.query(
          `SELECT l.id
           FROM learning.lessons l
           JOIN learning.units u ON u.id = l.unit_id
           JOIN learning.courses c ON c.id = u.course_id
           JOIN learning.enrollments e ON e.course_id = c.id AND e.user_id = $2
           WHERE l.id = $1 AND c.status IN ('published', 'archived')`,
          [lesson_id, auth.userId]
        )
        if (access.rows.length === 0) {
          await client.query('ROLLBACK')
          set.status = 404
          return errorResponse('LESSON_UNAVAILABLE', 'Lección no disponible para este usuario', 404)
        }

        if (mode === 'lesson') {
          const locked: any = await client.query(
            `SELECT previous.id
             FROM learning.lessons target
             JOIN learning.units target_unit ON target_unit.id = target.unit_id
             JOIN learning.units previous_unit ON previous_unit.course_id = target_unit.course_id
             JOIN learning.lessons previous ON previous.unit_id = previous_unit.id
             LEFT JOIN learning.lesson_progress progress
               ON progress.lesson_id = previous.id AND progress.user_id = $2
             WHERE target.id = $1
               AND (previous_unit.position < target_unit.position
                 OR (previous_unit.position = target_unit.position AND previous.position < target.position))
               AND progress.passed_at IS NULL
             LIMIT 1`,
            [lesson_id, auth.userId]
          )
          if (locked.rows.length > 0) {
            await client.query('ROLLBACK')
            set.status = 403
            return errorResponse('LESSON_LOCKED', 'Completa las lecciones anteriores para continuar', 403)
          }
        }

        const active: any = await client.query(
          `SELECT id, lesson_id, mode, question_ids FROM learning.attempts WHERE user_id = $1 AND status = 'active'`,
          [auth.userId]
        )
        if (active.rows.length > 0) {
          const existing = active.rows[0]
          if (existing.lesson_id === lesson_id && existing.mode === mode) {
            await client.query('COMMIT')
            const frozenIds: string[] = typeof existing.question_ids === 'string'
              ? JSON.parse(existing.question_ids)
              : existing.question_ids
            const questions = await getPublicQuestionsByIds(client, frozenIds)
            const lives = await getLives(client, auth.userId)
            return { attempt_id: existing.id, status: existing.status, questions, lives }
          }
          await client.query('ROLLBACK')
          set.status = 409
          return errorResponse('ACTIVE_ATTEMPT', `Ya existe un intento activo de la lección ${existing.lesson_id} (modo ${existing.mode})`, 409, {
            active_attempt_id: existing.id,
            active_lesson_id: existing.lesson_id,
            active_mode: existing.mode,
          })
        }

        let questionIds: string[] = []
        if (mode === 'review') {
          const reviewRes: any = await client.query(
            `SELECT ri.question_id FROM learning.review_items ri
             JOIN learning.questions q ON q.id = ri.question_id
             WHERE ri.user_id = $1 AND ri.resolved_at IS NULL AND q.lesson_id = $2
             ORDER BY ri.missed_at ASC LIMIT 5`,
            [auth.userId, lesson_id]
          )
          questionIds = reviewRes.rows.map((r: any) => r.question_id)
          if (questionIds.length === 0) {
            await client.query('ROLLBACK')
            set.status = 409
            return errorResponse('NO_REVIEW_ITEMS', 'No hay preguntas pendientes de repaso para esta lección', 409)
          }
        } else {
          const qRes: any = await client.query(
            `SELECT id FROM learning.questions WHERE lesson_id = $1 ORDER BY position`,
            [lesson_id]
          )
          questionIds = qRes.rows.map((r: any) => r.id)
          if (questionIds.length === 0) {
            await client.query('ROLLBACK')
            set.status = 404
            return errorResponse('NO_QUESTIONS', 'La lección no tiene preguntas', 404)
          }
        }

        if (mode === 'lesson') {
          const lives = await getLives(client, auth.userId)
          if (lives <= 0) {
            await client.query('ROLLBACK')
            set.status = 403
            return errorResponse('NO_LIVES', 'No tienes vidas disponibles. Recuperas 1 vida cada 30 minutos.', 403)
          }
        }

        const now = new Date()
        const attemptRes: any = await client.query(
          `INSERT INTO learning.attempts (user_id, lesson_id, mode, status, started_at, question_ids)
           VALUES ($1, $2, $3, 'active', $4, $5) RETURNING id`,
          [auth.userId, lesson_id, mode, now, JSON.stringify(questionIds)]
        )

        await client.query('COMMIT')

        const questions = await getPublicQuestionsByIds(client, questionIds)
        const lives = await getLives(client, auth.userId)

        return { attempt_id: attemptRes.rows[0].id, status: 'active', questions, lives }
      } catch (err) {
        await client.query('ROLLBACK')
        throw err
      }
    },
    { body: t.Object({ lesson_id: t.String(), mode: t.Optional(t.String()) }) }
  )
  // GET /attempts/:id
  .get(
    '/:id',
    async ({ params, headers, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body
      }
      const auth = authResult.auth

      const client = await db()
      const attempt: any = await client.query(
        `SELECT id, user_id, status, mode, question_ids FROM learning.attempts WHERE id = $1`,
        [params.id]
      )
      if (attempt.rows.length === 0) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Intento no encontrado', 404)
      }
      const att = attempt.rows[0]
      if (att.user_id !== auth.userId) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Intento no encontrado', 404)
      }

      const questionIds: string[] = typeof att.question_ids === 'string' ? JSON.parse(att.question_ids) : att.question_ids
      const questions = await getPublicQuestionsByIds(client, questionIds)

      const answers: any = await client.query(
        `SELECT question_id, correct, response FROM learning.user_answers WHERE attempt_id = $1`,
        [params.id]
      )
      const answeredMap = new Map(answers.rows.map((r: any) => [r.question_id, { correct: r.correct, response: r.response }]))

      const lives = await getLives(client, auth.userId)

      return {
        attempt_id: att.id,
        status: att.status,
        mode: att.mode,
        questions: questions.map((q: any) => ({
          ...q,
          answered: answeredMap.has(q.id),
          ...(answeredMap.has(q.id) ? (answeredMap.get(q.id) as any) : {}),
        })),
        lives,
      }
    }
  )
  // POST /attempts/:id/answers
  .post(
    '/:id/answers',
    async ({ params, headers, body, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body
      }
      const auth = authResult.auth

      const { question_id, response } = body as { question_id: string; response: any }
      if (!question_id) {
        set.status = 422
        return errorResponse('VALIDATION_ERROR', 'question_id requerido', 422, { question_id: 'Requerido' })
      }

      const client = await db()
      await client.query('BEGIN')
      try {
        await lockStatsAndRecoverLives(client, auth.userId)
        const attempt: any = await client.query(
          `SELECT id, user_id, status, question_ids, mode FROM learning.attempts WHERE id = $1 FOR UPDATE`,
          [params.id]
        )
        if (attempt.rows.length === 0) {
          await client.query('ROLLBACK')
          set.status = 404
          return errorResponse('NOT_FOUND', 'Intento no encontrado', 404)
        }
        const att = attempt.rows[0]
        if (att.user_id !== auth.userId) {
          await client.query('ROLLBACK')
          set.status = 404
          return errorResponse('NOT_FOUND', 'Intento no encontrado', 404)
        }
        const questionIds: string[] = typeof att.question_ids === 'string' ? JSON.parse(att.question_ids) : att.question_ids
        if (!questionIds.includes(question_id)) {
          await client.query('ROLLBACK')
          set.status = 404
          return errorResponse('NOT_FOUND', 'Pregunta no pertenece a este intento', 404)
        }

        const answered: any = await client.query(
          `SELECT question_id FROM learning.user_answers WHERE attempt_id = $1`,
          [params.id]
        )
        const answeredSet = new Set(answered.rows.map((row: any) => row.question_id))
        const nextQuestionId = questionIds.find((id) => !answeredSet.has(id))
        if (question_id !== nextQuestionId && !answeredSet.has(question_id)) {
          await client.query('ROLLBACK')
          set.status = 409
          return errorResponse('ANSWER_OUT_OF_ORDER', 'Responde las preguntas en el orden presentado', 409)
        }

        const existingAnswer: any = await client.query(
          `SELECT correct, response FROM learning.user_answers WHERE attempt_id = $1 AND question_id = $2`,
          [params.id, question_id]
        )
        if (existingAnswer.rows.length > 0) {
          if (!jsonEqual(existingAnswer.rows[0].response, response)) {
            await client.query('ROLLBACK')
            set.status = 409
            return errorResponse('ANSWER_CONFLICT', 'La pregunta ya fue respondida con una respuesta diferente', 409)
          }
          await client.query('ROLLBACK')
          const question = await getQuestionById(client, question_id)
          const lives = await getLives(client, auth.userId)
          return {
            correct: existingAnswer.rows[0].correct,
            correct_response: question ? question.answer_key : null,
            explanation: question ? question.explanation : null,
            lives,
            answered_count: await countAnswers(client, params.id),
            status: att.status,
            attempt_status: att.status,
          }
        }

        if (att.status !== 'active') {
          await client.query('ROLLBACK')
          set.status = 409
          return errorResponse('ATTEMPT_NOT_ACTIVE', 'El intento no está activo', 409)
        }

        const question = await getQuestionById(client, question_id)
        if (!question) {
          await client.query('ROLLBACK')
          set.status = 404
          return errorResponse('NOT_FOUND', 'Pregunta no encontrada', 404)
        }

        if (!isResponseValid(question, response)) {
          await client.query('ROLLBACK')
          set.status = 422
          return errorResponse('VALIDATION_ERROR', 'Formato de respuesta inválido', 422, { response: 'La respuesta no coincide con el tipo y opciones de la pregunta' })
        }

        const correct = evaluateResponse(question, response)

        let livesChange = 0
        if (!correct && att.mode === 'lesson') {
          livesChange = -1
        }

        await client.query(
          `INSERT INTO learning.user_answers (attempt_id, question_id, response, correct) VALUES ($1, $2, $3, $4)`,
          [params.id, question_id, JSON.stringify(response), correct]
        )

        if (livesChange !== 0) {
          await client.query(
            `UPDATE learning.user_stats
             SET lives = GREATEST(0, lives + $1),
                 lives_updated_at = CASE WHEN lives = 5 THEN now() ELSE lives_updated_at END
             WHERE user_id = $2`,
            [livesChange, auth.userId]
          )
        }

        const lives = await getLives(client, auth.userId)
        const answeredCount = await countAnswers(client, params.id)
        let attemptStatus = 'active'
        if (att.mode === 'lesson' && lives === 0 && answeredCount < questionIds.length) {
          const scoreResult: any = await client.query(
            `SELECT count(*) FILTER (WHERE correct)::int AS correct_count FROM learning.user_answers WHERE attempt_id = $1`,
            [params.id]
          )
          const score = Math.round((scoreResult.rows[0].correct_count / questionIds.length) * 100)
          await client.query(
            `UPDATE learning.attempts SET status = 'failed', finished_at = now(), score = $1, xp_awarded = 0 WHERE id = $2`,
            [score, params.id]
          )
          attemptStatus = 'failed'
        }
        await client.query('COMMIT')

        return {
          correct,
          correct_response: question.answer_key,
          explanation: question.explanation,
          lives,
          answered_count: answeredCount,
          status: attemptStatus,
          attempt_status: attemptStatus,
        }
      } catch (err) {
        await client.query('ROLLBACK')
        throw err
      }
    },
    { body: t.Object({ question_id: t.String(), response: t.Any() }) }
  )
  // POST /attempts/:id/finish
  .post(
    '/:id/finish',
    async ({ headers, params, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body
      }
      const auth = authResult.auth

      const client = await db()
      await client.query('BEGIN')
      try {
        await lockStatsAndRecoverLives(client, auth.userId)
        const attempt: any = await client.query(
          `SELECT id, user_id, lesson_id, status, mode, score, xp_awarded
           FROM learning.attempts WHERE id = $1 FOR UPDATE`,
          [params.id]
        )
        if (attempt.rows.length === 0) {
          await client.query('ROLLBACK')
          set.status = 404
          return errorResponse('NOT_FOUND', 'Intento no encontrado', 404)
        }
        const att = attempt.rows[0]
        if (att.user_id !== auth.userId) {
          await client.query('ROLLBACK')
          set.status = 404
          return errorResponse('NOT_FOUND', 'Intento no encontrado', 404)
        }

        if (att.status !== 'active') {
          if (att.status === 'abandoned') {
            await client.query('ROLLBACK')
            set.status = 409
            return errorResponse('ATTEMPT_NOT_ACTIVE', 'El intento fue abandonado', 409)
          }
          let unlockedLessonId: string | null = null
          if (att.status === 'passed' && att.mode === 'lesson') {
            const next: any = await client.query(
              `SELECT next_lesson.id
               FROM learning.lessons current_lesson
               JOIN learning.units current_unit ON current_unit.id = current_lesson.unit_id
               JOIN learning.lessons next_lesson ON TRUE
               JOIN learning.units next_unit ON next_unit.id = next_lesson.unit_id
               WHERE current_lesson.id = $1 AND next_unit.course_id = current_unit.course_id
                 AND (next_unit.position, next_lesson.position) > (current_unit.position, current_lesson.position)
               ORDER BY next_unit.position, next_lesson.position
               LIMIT 1`,
              [att.lesson_id]
            )
            unlockedLessonId = next.rows[0]?.id ?? null
          }
          await client.query('COMMIT')
          return {
            status: att.status,
            score: att.score,
            xp_awarded: att.xp_awarded,
            lives: await getLives(client, auth.userId),
            unlocked_lesson_id: unlockedLessonId,
          }
        }

        const lessonId = att.lesson_id

        const questionIdsRes: any = await client.query(
          `SELECT question_ids FROM learning.attempts WHERE id = $1`,
          [params.id]
        )
        const questionIds: string[] = typeof questionIdsRes.rows[0].question_ids === 'string'
          ? JSON.parse(questionIdsRes.rows[0].question_ids)
          : questionIdsRes.rows[0].question_ids

        const answers: any = await client.query(
          `SELECT question_id, correct FROM learning.user_answers WHERE attempt_id = $1`,
          [params.id]
        )
        const answeredIds = new Set(answers.rows.map((r: any) => r.question_id))
        const allAnswered = questionIds.every((id: string) => answeredIds.has(id))
        const correctCount = answers.rows.filter((r: any) => r.correct).length
        const livesNow = await getLives(client, auth.userId)
        if (!allAnswered && (att.mode === 'review' || livesNow > 0)) {
          await client.query('ROLLBACK')
          set.status = 409
          return errorResponse('ATTEMPT_INCOMPLETE', 'Responde todas las preguntas o agota tus vidas antes de finalizar', 409)
        }

        let status = att.status
        let score: number | null = null
        let xpAwarded = 0
        let unlockedLessonId: string | null = null

        if (att.mode === 'lesson') {
          const total = questionIds.length
          const passed = allAnswered && correctCount >= Math.ceil(total * 0.8)
          score = Math.round((correctCount / total) * 100)
          status = passed ? 'passed' : 'failed'

          if (passed) {
            const prog: any = await client.query(
              `SELECT best_score, passed_at FROM learning.lesson_progress WHERE user_id = $1 AND lesson_id = $2`,
              [auth.userId, lessonId]
            )
            const firstPass = prog.rows.length === 0 || prog.rows[0].passed_at === null
            if (firstPass) {
              xpAwarded = score
              await client.query(
                `INSERT INTO learning.lesson_progress (user_id, lesson_id, best_score, passed_at, updated_at)
                 VALUES ($1, $2, $3, now(), now())
                 ON CONFLICT (user_id, lesson_id) DO UPDATE SET
                   best_score = GREATEST(learning.lesson_progress.best_score, $3),
                   passed_at = CASE WHEN learning.lesson_progress.passed_at IS NULL THEN now() ELSE learning.lesson_progress.passed_at END,
                   updated_at = now()`,
                [auth.userId, lessonId, score]
              )
            }
            const nextLesson: any = await client.query(
              `SELECT l.id FROM learning.lessons l
               JOIN learning.units u ON u.id = l.unit_id
               JOIN learning.lessons current_lesson ON current_lesson.id = $1
               JOIN learning.units current_unit ON current_unit.id = current_lesson.unit_id
               WHERE u.course_id = current_unit.course_id
                 AND (u.position, l.position) > (current_unit.position, current_lesson.position)
               ORDER BY u.position, l.position LIMIT 1`,
              [lessonId]
            )
            if (nextLesson.rows.length > 0) unlockedLessonId = nextLesson.rows[0].id
          }

          if (passed) {
            await updateStreak(client, auth.userId, auth.timezone)
          }
        } else {
          status = 'passed'
          for (const ans of answers.rows) {
            if ((ans as any).correct) {
              await client.query(
                `UPDATE learning.review_items SET resolved_at = now() WHERE user_id = $1 AND question_id = $2 AND resolved_at IS NULL`,
                [auth.userId, (ans as any).question_id]
              )
            }
          }
        }

        const finishedAt = new Date()
        await client.query(
          `UPDATE learning.attempts SET status = $1, finished_at = $2, score = $3, xp_awarded = $4 WHERE id = $5`,
          [status, finishedAt, score, xpAwarded, params.id]
        )

        if (xpAwarded > 0) {
          await client.query(
            `INSERT INTO learning.user_stats (user_id, xp, lives, lives_updated_at, streak, coins)
             VALUES ($1, $2, 5, now(), 0, 0)
             ON CONFLICT (user_id) DO UPDATE SET xp = learning.user_stats.xp + $2`,
            [auth.userId, xpAwarded]
          )
        }

        await client.query('COMMIT')

        return {
          status,
          score,
          xp_awarded: xpAwarded,
          lives: await getLives(client, auth.userId),
          unlocked_lesson_id: unlockedLessonId,
        }
      } catch (err) {
        await client.query('ROLLBACK')
        throw err
      }
    }
  )
  // POST /attempts/:id/abandon
  .post(
    '/:id/abandon',
    async ({ headers, params, set }: any) => {
      const authResult = await authenticate(headers)
      if (!authResult.ok) {
        set.status = authResult.status
        return authResult.body
      }
      const auth = authResult.auth

      const client = await db()
      const attempt: any = await client.query(
        `SELECT user_id, status FROM learning.attempts WHERE id = $1`,
        [params.id]
      )
      if (attempt.rows.length === 0) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Intento no encontrado', 404)
      }
      if (attempt.rows[0].user_id !== auth.userId) {
        set.status = 404
        return errorResponse('NOT_FOUND', 'Intento no encontrado', 404)
      }
      if (attempt.rows[0].status !== 'active') {
        set.status = 409
        return errorResponse('ATTEMPT_NOT_ACTIVE', 'El intento no está activo', 409)
      }

      await client.query(
        `UPDATE learning.attempts SET status = 'abandoned', finished_at = now() WHERE id = $1`,
        [params.id]
      )
      set.status = 204
      return ''
    }
  )

// ----- helpers -----

async function getLives(client: any, userId: string): Promise<number> {
  const res: any = await client.query(
    `SELECT lives, lives_updated_at FROM learning.user_stats WHERE user_id = $1`,
    [userId]
  )
  if (res.rows.length === 0) return 5
  return effectiveLives(res.rows[0], new Date())
}

function effectiveLives(row: { lives: number; lives_updated_at: Date }, now: Date): number {
  const lives = Number(row.lives)
  if (lives >= 5) return 5
  const elapsed = Math.floor((now.getTime() - new Date(row.lives_updated_at).getTime()) / (30 * 60 * 1000))
  return Math.min(5, lives + Math.max(0, elapsed))
}

async function lockStatsAndRecoverLives(client: any, userId: string): Promise<number> {
  await client.query(
    `INSERT INTO learning.user_stats (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
    [userId]
  )
  const res: any = await client.query(
    `SELECT lives, lives_updated_at FROM learning.user_stats WHERE user_id = $1 FOR UPDATE`,
    [userId]
  )
  const row = res.rows[0]
  const now = new Date()
  const oldLives = Number(row.lives)
  const newLives = effectiveLives(row, now)
  if (newLives > oldLives) {
    const elapsed = newLives - oldLives
    const oldUpdatedAt = new Date(row.lives_updated_at)
    const updatedAt = newLives === 5
      ? now
      : new Date(oldUpdatedAt.getTime() + elapsed * 30 * 60 * 1000)
    await client.query(
      `UPDATE learning.user_stats SET lives = $1, lives_updated_at = $2 WHERE user_id = $3`,
      [newLives, updatedAt, userId]
    )
  }
  return newLives
}

async function getPublicQuestionsByIds(client: any, questionIds: string[]): Promise<any[]> {
  if (questionIds.length === 0) return []
  const res: any = await client.query(
    `SELECT id, type, prompt, code, payload, explanation FROM learning.questions WHERE id = ANY($1::uuid[]) ORDER BY position`,
    [questionIds]
  )
  const byId = new Map(res.rows.map((q: any) => [q.id, {
    id: q.id,
    type: q.type,
    prompt: q.prompt,
    code: q.code,
    payload: typeof q.payload === 'string' ? JSON.parse(q.payload) : q.payload,
  }]))
  return questionIds.map((id) => byId.get(id)).filter(Boolean)
}

async function getQuestionById(client: any, questionId: string): Promise<any> {
  const res: any = await client.query(
    `SELECT id, type, payload, answer_key, explanation FROM learning.questions WHERE id = $1`,
    [questionId]
  )
  if (res.rows.length === 0) return null
  const q = res.rows[0]
  return {
    id: q.id,
    type: q.type,
    payload: typeof q.payload === 'string' ? JSON.parse(q.payload) : q.payload,
    answer_key: parseAnswerKey(q.answer_key, q.type),
    explanation: q.explanation,
  }
}

async function countAnswers(client: any, attemptId: string): Promise<number> {
  const res: any = await client.query(
    `SELECT count(*) FROM learning.user_answers WHERE attempt_id = $1`,
    [attemptId]
  )
  return Number(res.rows[0].count)
}

function jsonEqual(left: unknown, right: unknown): boolean {
  const canonical = (value: any): any => {
    if (Array.isArray(value)) return value.map(canonical)
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
    }
    return value
  }
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right))
}

function isResponseValid(question: any, response: any): boolean {
  const payload = question.payload ?? {}
  const optionIds = (items: any): string[] => Array.isArray(items) ? items.map((item) => item?.id) : []
  if (question.type === 'true_false') return typeof response === 'boolean'
  if (['single_choice', 'fill_choice', 'predict_output', 'find_error'].includes(question.type)) {
    return typeof response === 'string' && optionIds(payload.options).includes(response)
  }
  if (question.type === 'multiple_choice') {
    return Array.isArray(response) && response.length > 0 && response.every((id: any) => typeof id === 'string' && optionIds(payload.options).includes(id)) && new Set(response).size === response.length
  }
  if (question.type === 'order_code') {
    const ids = optionIds(payload.blocks)
    return Array.isArray(response) && response.length === ids.length && response.every((id: any) => typeof id === 'string' && ids.includes(id)) && new Set(response).size === response.length
  }
  if (question.type === 'match_pairs') {
    if (typeof response !== 'object' || response === null || Array.isArray(response)) return false
    const left = optionIds(payload.left)
    const right = optionIds(payload.right)
    const keys = Object.keys(response)
    const values = Object.values(response)
    return keys.length === left.length && keys.every((id) => left.includes(id)) && values.length === right.length && values.every((id) => typeof id === 'string' && right.includes(id)) && new Set(values).size === right.length
  }
  return false
}

function evaluateResponse(question: any, response: any): boolean {
  const key = question.answer_key
  const type = question.type

  if (type === 'single_choice' || type === 'predict_output' || type === 'find_error' || type === 'fill_choice') {
    return response === key
  }
  if (type === 'true_false') {
    return response === key
  }
  if (type === 'multiple_choice') {
    const a = Array.isArray(response) ? response : []
    const b = Array.isArray(key) ? key : []
    if (a.length !== b.length) return false
    const sortedA = [...a].sort()
    const sortedB = [...b].sort()
    return sortedA.every((v: any, i: number) => v === sortedB[i])
  }
  if (type === 'order_code') {
    const a = Array.isArray(response) ? response : []
    const b = Array.isArray(key) ? key : []
    return a.length === b.length && a.every((v: any, i: number) => v === b[i])
  }
  if (type === 'match_pairs') {
    if (typeof response !== 'object' || response === null) return false
    const keys = Object.keys(key || {})
    return keys.every((k: string) => response[k] === key[k])
  }
  return false
}

function localDateKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function daysBetween(dateA: string, dateB: string): number {
  return Math.round((Date.parse(`${dateB}T00:00:00Z`) - Date.parse(`${dateA}T00:00:00Z`)) / 86_400_000)
}

async function updateStreak(client: any, userId: string, timezone: string): Promise<void> {
  const todayStr = localDateKey(new Date(), timezone)
  const res: any = await client.query(
    `SELECT last_study_date, streak FROM learning.user_stats WHERE user_id = $1`,
    [userId]
  )
  let streak = 1
  if (res.rows.length > 0) {
    const last = res.rows[0].last_study_date
    const prevStreak = res.rows[0].streak
    if (last) {
      const lastDate = last instanceof Date ? last.toISOString().slice(0, 10) : String(last).slice(0, 10)
      const diffDays = daysBetween(lastDate, todayStr)
      if (diffDays < 0 || diffDays === 0) return
      if (diffDays === 1) streak = prevStreak + 1
    }
  }
  await client.query(
    `UPDATE learning.user_stats SET streak = $1, last_study_date = $2 WHERE user_id = $3`,
    [streak, todayStr, userId]
  )
}
