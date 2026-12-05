/**
 * src/db/index.ts
 * Cliente PostgreSQL único para quackcode-learning-api.
 * Todas las consultas usan parámetros ($1, $2...) para evitar SQL injection.
 * Solo esquema learning.
 */

import { Client } from 'pg'
import { config } from '../config'

let client: Client | null = null

export async function db(): Promise<Client> {
  if (!client) {
    client = new Client({ connectionString: config.databaseUrl })
    await client.connect()
  }
  return client
}

export async function closeDb(): Promise<void> {
  if (client) {
    await client.end()
    client = null
  }
}
