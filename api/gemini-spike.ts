/**
 * Spike 7.7 — validação da API do Gemini no plano gratuito.
 * Spike 7.7 — Gemini REST v1beta via fetch nativo.
 *
 * POST /api/gemini-spike
 * { mode: 'embedding' | 'json' | 'ocr', text?, imageBase64?, mimeType? }
 *
 * Usa fetch nativo; nenhum SDK do Gemini é instalado.
 */

export const maxDuration = 60

const GEMINI_TIMEOUT_MS = 25000;
const TEXT_MODEL = 'gemini-3.5-flash-lite';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta'
const CHAT_MODEL = 'gemini-3.5-flash-lite'
const EMBEDDING_MODELS = ['gemini-embedding-001', 'text-embedding-004'] as const
const EMBEDDING_DIMENSIONS = 768
const MAX_TEXT_LENGTH = 20_000
const MAX_IMAGE_BYTES = 3 * 1024 * 1024
const GEMINI_TIMEOUT_MS = 55_000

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
function readOcrImage(payload: SpikePayload): {
  data: string
  dataUrlMimeType: string | null
  mimeType: string
  imageBytes: number
} {
  if (typeof value !== 'string' || value.trim().length === 0) {
  if (typeof payload.imageBase64 !== 'string' || payload.imageBase64.trim().length === 0) {
    throw new HttpError(400, 'Envie o campo "imageBase64" no modo OCR.')
  }
