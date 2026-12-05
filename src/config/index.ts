/**
 * src/config/index.ts
 * Configuración de quackcode-learning-api.
 * Learning no posee clave de firma JWT; valida tokens vía introspección a Auth API.
 */

export const config = {
  port: Number(process.env.PORT ?? 3002),
  databaseUrl: process.env.DATABASE_URL ?? '',
  authInternalUrl: process.env.AUTH_INTERNAL_URL ?? 'http://localhost:3001',
  serviceSecret: process.env.SERVICE_SECRET ?? '',
  introspectTimeoutMs: 3000,
} as const

export function validateConfig(): void {
  const missing: string[] = []
  if (!config.databaseUrl) missing.push('DATABASE_URL')
  if (!config.serviceSecret || config.serviceSecret.length < 32) {
    missing.push('SERVICE_SECRET (>= 32 bytes)')
  }
  if (!config.authInternalUrl) missing.push('AUTH_INTERNAL_URL')
  if (missing.length > 0) {
    throw new Error(`Faltan variables de entorno: ${missing.join(', ')}`)
  }
}
