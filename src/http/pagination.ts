export const DEFAULT_PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 50

export function parsePage(query: Record<string, unknown>): { limit: number; cursor: string | null } | null {
  const rawLimit = query.limit
  const limit = rawLimit === undefined ? DEFAULT_PAGE_SIZE : Number(rawLimit)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) return null

  const cursor = query.cursor === undefined || query.cursor === '' ? null : String(query.cursor)
  // PostgreSQL accepts the deterministic UUID identifiers used by the seed,
  // even though those identifiers do not encode RFC version/variant bits.
  if (cursor !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
    return null
  }
  return { limit, cursor }
}

export function invalidPageResponse() {
  return new Response(
    JSON.stringify({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Parámetros de paginación inválidos',
        fields: { limit: 'Usa un entero entre 1 y 50 y un cursor UUID válido' },
      },
      request_id: crypto.randomUUID(),
    }),
    { status: 422, headers: { 'content-type': 'application/json; charset=utf-8' } },
  )
}

export function pageResult<T extends { id: string }>(rows: T[], limit: number) {
  const hasMore = rows.length > limit
  const items = hasMore ? rows.slice(0, limit) : rows
  return { items, next_cursor: hasMore ? items[items.length - 1].id : null }
}
