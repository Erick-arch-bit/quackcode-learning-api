/**
 * src/clients/auth.ts
 * Cliente HTTP para introspección de tokens contra Auth API.
 * Learning valida cada solicitud mediante introspección con secreto de servicio,
 * timeout de 3 s y fallo cerrado (503).
 */

import { config } from '../config'

export interface IntrospectResult {
  active: boolean
  sub: string // user_id
  role: string
  sid: string
  timezone?: string
}

export async function introspectToken(token: string): Promise<IntrospectResult> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), config.introspectTimeoutMs)

  try {
    const res = await fetch(`${config.authInternalUrl}/v1/auth/internal/introspect`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-service-secret': config.serviceSecret,
      },
      body: JSON.stringify({ token }),
      signal: controller.signal,
    })

    if (!res.ok) {
      // Auth respondió con error (401 secreto inválido, etc.)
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
