/**
 * src/middleware/introspect.ts
 * Middleware de autenticación vía introspección HTTP a Auth API.
 * Extrae Bearer token, llama a introspect, valida familia no revocada.
 * Falla cerrado (503) si Auth no responde.
 */

import { introspectToken } from '../clients/auth'

export interface AuthContext {
  userId: string
  sessionId: string
  role: string
  timezone: string
}

type HeaderBag = Headers | Record<string, string | undefined>

function readHeader(headers: HeaderBag, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())
  return entry?.[1]
}

export async function authenticate(headers: HeaderBag): Promise<{ ok: true; auth: AuthContext; body?: never } | { ok: false; status: number; body: unknown }> {
  const authHeader = readHeader(headers, 'authorization')
  if (!authHeader?.startsWith('Bearer ')) {
    return {
      ok: false,
      status: 401,
      body: { error: { code: 'INVALID_TOKEN', message: 'Token de acceso requerido' }, request_id: crypto.randomUUID() },
    }
  }
  const token = authHeader.slice(7)

  let result
  try {
    result = await introspectToken(token)
  } catch (err) {
    // Falla cerrado: Auth no disponible
    console.error(
      '[learning-api] Auth introspection failed:',
      err instanceof Error ? err.message : 'unknown error'
    )
    return {
      ok: false,
      status: 503,
      body: { error: { code: 'AUTH_UNAVAILABLE', message: 'Servicio de autenticación no disponible' }, request_id: crypto.randomUUID() },
    }
  }

  if (!result.active) {
    return {
      ok: false,
      status: 401,
      body: { error: { code: 'INVALID_TOKEN', message: 'Token inválido o expirado' }, request_id: crypto.randomUUID() },
    }
  }

  return { ok: true, auth: { userId: result.sub, sessionId: result.sid, role: result.role, timezone: result.timezone } }
}

export function requireRole(auth: AuthContext, allowed: string[]): boolean {
  return allowed.includes(auth.role)
}
