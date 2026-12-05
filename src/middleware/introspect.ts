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
}

export async function authenticate(headers: Headers): Promise<{ ok: true; auth: AuthContext; body?: never } | { ok: false; status: number; body: unknown }> {
  const authHeader = headers.get('authorization')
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

  return { ok: true, auth: { userId: result.sub, sessionId: result.sid, role: result.role } }
}

export function requireRole(auth: AuthContext, allowed: string[]): boolean {
  return allowed.includes(auth.role)
}
