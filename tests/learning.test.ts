/**
 * tests/learning.test.ts
 * Pruebas de integración de quackcode-learning-api contra PostgreSQL desechable.
 * Requiere DATABASE_URL y AUTH_INTERNAL_URL apuntando a servicios reales.
 */

import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import { Client } from 'pg'

describe('quackcode-learning-api', () => {
  let client: Client

  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL
    if (!databaseUrl) {
      throw new Error('DATABASE_URL no definida para pruebas')
    }
    client = new Client({ connectionString: databaseUrl })
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  it('esquema learning tiene tabla courses', async () => {
    const res = await client.query("SELECT to_regclass('learning.courses') AS tabla")
    expect(res.rows[0].tabla).toBe('learning.courses')
  })

  it('existe índice único parcial de intento activo', async () => {
    const res = await client.query(
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'learning' AND indexname = 'idx_attempts_active_unique'"
    )
    expect(res.rows.length).toBeGreaterThan(0)
  })
})
