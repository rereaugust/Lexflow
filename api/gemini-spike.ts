/**
 * Spike 7.7 — validação da API do Gemini no plano gratuito.
 *
 * POST /api/gemini-spike
 * { mode: 'embedding' | 'json' | 'ocr', text?, imageBase64?, mimeType? }
 *
 * Usa fetch nativo; nenhum SDK do Gemini é instalado.
 */

export const maxDuration = 60

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta'
const CHAT_MODEL = 'gemini-3.5-flash-lite'
const EMBEDDING_MODELS = ['gemini-embedding-001', 'text-embedding-004'] as const
const EMBEDDILENGTH = 20_000
const MAX_IMAGE_BYTES = 3 * 1024 * 1024
const GEMINI_TIMEONG_DIMENSIONS = 768
const MAX_TEXT_UT_MS = 55_000

type SpikeMode = 'embedding' | 'json' | 'ocr'

interface SpikeRequest {
  method?: string
  body?: unknown
}

interface SpikeResponse {
  status(code: number): SpikeResponse
  setHeader(name: string, value: string): unknown
  json(body: unknown): void
}

interface SpikePayload {
  mode?: unknown
  text?: unknown
  imageBase64?: unknown
  mimeType?: unknown
}

interface GeminiError {
  code?: number
  message?: string
  status?: string
}

interface GeminiPart {
  text?: string
  thought?: boolean
  inlineData?: {
    mimeType?: string
    data?: string
  }
}

interface GeminiGenerateResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[]
    }
    finishReason?: string
  }>
  promptFeedback?: {
    blockReason?: string
  }
}

interface GeminiEmbeddingResponse {
  embedding?: {
    values?: number[]
  }
}

class HttpError extends Error {
  status: number
  details?: string

  constructor(status: number, message: string, details?: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.details = details
  }
}

function isSpikeMode(value: unknown): value is SpikeMode {
  return value === 'embedding' || value === 'json' || value === 'ocr'
}

function sendJson(res: SpikeResponse, status: number, body: unknown): void {
  res.status(status)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.json(body)
}

function readBody(req: SpikeRequest): SpikePayload {
  if (req.body && typeof req.body === 'object') {
    return req.body as SpikePayload
  }

  if (typeof req.body === 'string') {
    try {
      const parsed = JSON.parse(req.body) as unknown
      return parsed && typeof parsed === 'object' ? (parsed as SpikePayload) : {}
    } catch {
      throw new HttpError(400, 'O corpo da requisição não é um JSON válido.')
    }
  }

  return {}
}

function readApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim()
  if (!key) {
    throw new HttpError(
      500,
      'GEMINI_API_KEY não configurada. Defina a variável no projeto da Vercel.',
    )
  }
  return key
}

function requireText(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HttpError(400, 'Envie o campo "text" com o trecho a ser processado.')
  }

  const text = value.trim()
  if (text.length > MAX_TEXT_LENGTH) {
    throw new HttpError(
      413,
      `O texto excede o limite de ${MAX_TEXT_LENGTH.toLocaleString('pt-BR')} caracteres.`,
    )
  }
  return text
}

function extractCandidateText(data: GeminiGenerateResponse): string {
  const parts = data.candidates?.[0]?.content?.parts ?? []
  return parts
    .filter((part) => part.thought !== true && typeof part.text === 'string')
    .map((part) => part.text ?? '')
    .join('')
    .trim()
}

function parseStrictJson(raw: string): Record<string, unknown> {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()

  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    throw new HttpError(
      502,
      'O Gemini não retornou JSON válido no modo estrito.',
      raw.slice(0, 800),
    )
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(
      502,
      'O Gemini retornou um JSON que não é um objeto.',
      raw.slice(0, 800),
    )
  }

  const record = parsed as Record<string, unknown>
  const artigos = record.artigos_citados
  const valid =
    typeof record.resumo === 'string' &&
    Array.isArray(artigos) &&
    artigos.every((item) => typeof item === 'string') &&
    typeof record.tese_principal === 'string'

  if (!valid) {
    throw new HttpError(
      502,
      'O JSON retornado não seguiu o schema { resumo, artigos_citados, tese_principal }.',
      raw.slice(0, 800),
    )
  }

  return record
}

function normalizeBase64(value: unknown): {
  data: string
  dataUrlMimeType: string | null
} {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HttpError(400, 'Envie o campo "imageBase64" no modo OCR.')
  }

  const trimmed = value.trim()
  const dataUrlMatch = /^data:([^;,]+);base64,(.*)$/s.exec(trimmed)
  const data = (dataUrlMatch?.[2] ?? trimmed).replace(/\s+/g, '')

  if (
    data.length === 0 ||
    data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  ) {
    throw new HttpError(400, 'O campo "imageBase64" não contém base64 válido.')
  }

  return {
    data,
    dataUrlMimeType: dataUrlMatch?.[1]?.toLowerCase() ?? null,
  }
}

function resolveMimeType(value: unknown, dataUrlMimeType: string | null): string {
  const mimeType =
    typeof value === 'string' && value.trim()
      ? value.trim().toLowerCase()
      : (dataUrlMimeType ?? 'image/jpeg')

  const allowed = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/heic',
    'image/heif',
  ])

  if (!allowed.has(mimeType)) {
    throw new HttpError(
      400,
      `mimeType "${mimeType}" não suportado. Use image/jpeg, image/png, image/webp, image/heic ou image/heif.`,
    )
  }

  return mimeType
}

async function callGemini<T>(
  path: string,
  apiKey: string,
  body: unknown,
): Promise<{ data: T; elapsedMs: number }> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS)
  const startedAt = Date.now()

  try {
    const response = await fetch(`${GEMINI_API_BASE}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const elapsedMs = Date.now() - startedAt
    const responseText = await response.text()

    let data: unknown
    try {
      data = responseText ? JSON.parse(responseText) : {}
    } catch {
      throw new HttpError(
        502,
        `O Gemini retornou uma resposta não JSON (HTTP ${response.status}).`,
      )
    }

    if (!response.ok) {
      const error = (data as { error?: GeminiError }).error
      throw new HttpError(
        502,
        error?.message ?? `Falha do Gemini (HTTP ${response.status}).`,
        error?.status,
      )
    }

    return { data: data as T, elapsedMs }
  } catch (caught) {
    if (caught instanceof HttpError) throw caught
    if (caught instanceof Error && caught.name === 'AbortError') {
      throw new HttpError(
        504,
        'O Gemini excedeu o tempo limite de 55 segundos.',
      )
    }
    throw new HttpError(
      502,
      caught instanceof Error
        ? caught.message
        : 'Falha de rede ao chamar o Gemini.',
    )
  } finally {
    clearTimeout(timeout)
  }
}

async function runEmbedding(payload: SpikePayload, apiKey: string) {
  const text = requireText(payload.text)
  let lastError: HttpError | null = null

  for (const model of EMBEDDING_MODELS) {
    try {
      const { data, elapsedMs } = await callGemini<GeminiEmbeddingResponse>(
        `/models/${model}:embedContent`,
        apiKey,
        {
          model: `models/${model}`,
          content: {
            parts: [{ text }],
          },
          taskType: 'RETRIEVAL_DOCUMENT',
          outputDimensionality: EMBEDDING_DIMENSIONS,
        },
      )

      const values = data.embedding?.values ?? []
      if (values.length === 0) {
        throw new HttpError(
          502,
          `O modelo ${model} não retornou valores de embedding.`,
        )
      }

      return {
        mode: 'embedding' as const,
        model,
        elapsedMs,
        dimensions: values.length,
        expectedDimensions: EMBEDDING_DIMENSIONS,
        dimensionsMatch: values.length === EMBEDDING_DIMENSIONS,
        sample: values.slice(0, 5),
      }
    } catch (caught) {
      if (!(caught instanceof HttpError)) throw caught
      lastError = caught

      const canTryNextModel =
        caught.status === 404 ||
        /not found|not supported|does not exist|unsupported/i.test(caught.message)

      if (!canTryNextModel) break
    }
  }

  throw (
    lastError ??
    new HttpError(502, 'Não foi possível gerar o embedding com os modelos disponíveis.')
  )
}

async function runJson(payload: SpikePayload, apiKey: string) {
  const text = requireText(payload.text)
  const prompt = [
    'Você é um assistente jurídico. Analise o trecho abaixo e responda SOMENTE com JSON estrito.',
    'O JSON deve seguir exatamente este formato:',
    '{ "resumo": string, "artigos_citados": string[], "tese_principal": string }',
    'Não use markdown, comentários, cercas de código ou texto fora do JSON.',
    '',
    'TRECHO JURÍDICO:',
    text,
  ].join('\n')

  const { data, elapsedMs } = await callGemini<GeminiGenerateResponse>(
    `/models/${CHAT_MODEL}:generateContent`,
    apiKey,
    {
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 1400,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            resumo: { type: 'STRING' },
            artigos_citados: {
              type: 'ARRAY',
              items: { type: 'STRING' },
            },
            tese_principal: { type: 'STRING' },
          },
          required: ['resumo', 'artigos_citados', 'tese_principal'],
        },
        thinkingConfig: {
          thinkingBudget: 0,
        },
      },
    },
  )

  const blockReason = data.promptFeedback?.blockReason
  if (blockReason) {
    throw new HttpError(
      422,
      `O Gemini bloqueou a análise do trecho (${blockReason}).`,
    )
  }

  const raw = extractCandidateText(data)
  if (!raw) {
    throw new HttpError(
      502,
      'O Gemini não retornou texto para o resumo jurídico.',
    )
  }

  return {
    mode: 'json' as const,
    model: CHAT_MODEL,
    elapsedMs,
    json: parseStrictJson(raw),
    raw,
  }
}

async function runOcr(payload: SpikePayload, apiKey: string) {
  const normalized = normalizeBase64(payload.imageBase64)
  const mimeType = resolveMimeType(payload.mimeType, normalized.dataUrlMimeType)
  const imageBytes = Buffer.byteLength(normalized.data, 'base64')

  if (imageBytes === 0) {
    throw new HttpError(400, 'A imagem enviada está vazia.')
  }

  if (imageBytes > MAX_IMAGE_BYTES) {
    throw new HttpError(
      413,
      `A imagem tem ${(imageBytes / 1024 / 1024).toFixed(2)} MB e excede o limite de 3 MB.`,
    )
  }

  const { data, elapsedMs } = await callGemini<GeminiGenerateResponse>(
    `/models/${CHAT_MODEL}:generateContent`,
    apiKey,
    {
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                'Transcreva integralmente o texto presente na imagem.',
                'Se houver anotação manuscrita, preserve a ordem, as abreviações e os sinais legíveis.',
                'Não resuma, não interprete e não invente trechos.',
                'Se alguma passagem estiver ilegível, indique [ilegível] no ponto correspondente.',
                'Retorne apenas a transcrição.',
              ].join(' '),
            },
            {
              inlineData: {
                mimeType,
                data: normalized.data,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 4096,
        thinkingConfig: {
          thinkingBudget: 0,
        },
      },
    },
  )

  const blockReason = data.promptFeedback?.blockReason
  if (blockReason) {
    throw new HttpError(
      422,
      `O Gemini bloqueou a análise da imagem (${blockReason}).`,
    )
  }

  const text = extractCandidateText(data)
  if (!text) {
    throw new HttpError(502, 'O Gemini não retornou texto para a imagem.')
  }

  return {
    mode: 'ocr' as const,
    model: CHAT_MODEL,
    elapsedMs,
    text,
    mimeType,
    imageBytes,
  }
}
const GEMINI_TIMEOUT_MS = 25000;

export default async function handler(
  req: SpikeRequest,
  res: SpikeResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    sendJson(res, 405, {
      ok: false,
      error: 'Use POST para chamar este endpoint.',
    })
    return
  }

  try {
    const payload = readBody(req)
    const mode = payload.mode

    if (!isSpikeMode(mode)) {
      throw new HttpError(
        400,
        'O campo "mode" deve ser "embedding", "json" ou "ocr".',
      )
    }

    const apiKey = readApiKey()
    const result =
      mode === 'embedding'
        ? await runEmbedding(payload, apiKey)
        : mode === 'json'
          ? await runJson(payload, apiKey)
          : await runOcr(payload, apiKey)

    sendJson(res, 200, { ok: true, ...result })
  } catch (caught) {
    const error =
      caught instanceof HttpError
        ? caught
        : new HttpError(
            500,
            caught instanceof Error ? caught.message : 'Erro inesperado.',
          )

    console.error('gemini-spike:', error.message)

    sendJson(res, error.status, {
      ok: false,
      error: error.message,
      details: error.details,
    })
  }
}
