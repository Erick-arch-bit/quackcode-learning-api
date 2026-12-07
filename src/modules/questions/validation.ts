type QuestionRecord = {
  type: string
  prompt: string
  payload: unknown
  answer_key: unknown
  explanation: string
}

const supportedTypes = new Set([
  'single_choice', 'true_false', 'fill_choice', 'order_code',
  'predict_output', 'find_error', 'match_pairs', 'multiple_choice',
])

const stringAnswerTypes = new Set([
  'single_choice', 'fill_choice', 'predict_output', 'find_error',
])

/** pg decodes JSONB values before returning them; in particular, JSON strings
 * arrive as plain JS strings and must not be JSON.parse'd a second time. */
export function parseAnswerKey(value: unknown, type: string): unknown {
  if (typeof value !== 'string' || stringAnswerTypes.has(type)) return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function idsFrom(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const ids = value.map((item) => isRecord(item) ? item.id : undefined)
  if (!ids.every((id) => typeof id === 'string' && id.trim().length > 0)) return null
  if (new Set(ids).size !== ids.length) return null
  if (!value.every((item) => typeof item.text === 'string' && item.text.trim().length > 0)) return null
  return ids
}

export function validateQuestionRecord(question: QuestionRecord): string | null {
  if (!supportedTypes.has(question.type)) return 'Tipo de pregunta no compatible'
  if (!question.prompt?.trim() || !question.explanation?.trim()) return 'Enunciado y explicación son obligatorios'
  if (/<\s*(script|iframe|object|embed)\b|\bon\w+\s*=|javascript:/i.test(`${question.prompt}\n${question.explanation}`)) {
    return 'El contenido no puede incluir HTML activo'
  }
  if (!isRecord(question.payload)) return 'payload debe ser un objeto JSON'

  const key = question.answer_key
  if (question.type === 'true_false') {
    return typeof key === 'boolean' && Object.keys(question.payload).length === 0
      ? null
      : 'true_false requiere payload vacío y answer_key booleano'
  }

  if (question.type === 'order_code') {
    const ids = idsFrom(question.payload.blocks)
    if (!ids || ids.length < 2 || ids.length > 6) return 'order_code requiere de 2 a 6 bloques únicos'
    if (!Array.isArray(key) || key.length !== ids.length || new Set(key).size !== ids.length || !key.every((id) => ids.includes(id))) {
      return 'answer_key debe ordenar todos los bloques una sola vez'
    }
    return null
  }

  if (question.type === 'match_pairs') {
    const left = idsFrom(question.payload.left)
    const right = idsFrom(question.payload.right)
    if (!left || !right || left.length < 2 || left.length > 6 || right.length !== left.length) {
      return 'match_pairs requiere de 2 a 6 pares con identificadores únicos'
    }
    if (!isRecord(key)) return 'answer_key debe ser un objeto de pares'
    const values = Object.values(key)
    if (Object.keys(key).length !== left.length || !left.every((id) => typeof key[id] === 'string' && right.includes(key[id])) || new Set(values).size !== right.length) {
      return 'answer_key debe emparejar cada elemento una sola vez'
    }
    return null
  }

  const ids = idsFrom(question.payload.options)
  if (!ids || ids.length < 2 || ids.length > 6) return 'La pregunta requiere de 2 a 6 opciones únicas'
  if (question.type === 'multiple_choice') {
    if (!Array.isArray(key) || key.length < 1 || key.length >= ids.length || new Set(key).size !== key.length || !key.every((id) => ids.includes(id))) {
      return 'multiple_choice requiere respuestas correctas e incorrectas distintas'
    }
    return null
  }
  return typeof key === 'string' && ids.includes(key)
    ? null
    : 'answer_key debe identificar una opción disponible'
}
