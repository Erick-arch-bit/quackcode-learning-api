/**
 * src/clients/auth.ts
 * Cliente HTTP para introspección de tokens contra Auth API.
 * Learning valida cada solicitud mediante introspección con secreto de servicio,
 * timeout de 3 s y fallo cerrado (503).
 */

import { config } from '../config'

export type IntrospectResult =
  | { active: false }
  | {
  active: true
  sub: string // user_id
  role: string
  sid: string
  timezone: string
}

export async function introspectToken(token: string): Promise<IntrospectResult> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), config.introspectTimeoutMs)
  const authBaseUrl = config.authInternalUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '')

  try {
    const res = await fetch(`${authBaseUrl}/v1/auth/internal/introspect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-service-secret': config.serviceSecret,
      },
      body: JSON.stringify({ token }),
      signal: controller.signal,
    })

    if (res.status === 401) {
      const errorBody = await res.json().catch(() => null) as {
        error?: { code?: string }
      } | null

      // Un access token inválido/expirado es un rechazo normal de autenticación.
      // Learning lo traduce a 401 para que Flutter pueda rotar el refresh token.
      if (['INVALID_TOKEN', 'SESSION_REVOKED'].includes(errorBody?.error?.code ?? '')) {
        return { active: false }
      }

      // INVALID_SECRET u otro 401 indican un problema de configuración del servicio.
      throw new Error(`Auth introspection HTTP 401 (${errorBody?.error?.code ?? 'unknown'})`)
    }

    if (!res.ok) {
      throw new Error(`Auth introspection HTTP ${res.status}`)
    }

    const data = (await res.json()) as IntrospectResult
    return data
  } catch (err) {
    clearTimeout(timeoutId)
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Auth introspection timeout')
    }
    throw err
  } finally {
    clearTimeout(timeoutId)
  }
}
