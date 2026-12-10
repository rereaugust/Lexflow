/**
 * Spike 7.7 — Gemini (REST v1beta, sem SDK).
 * Modos: embedding (768d), json (saída estruturada) e ocr (imagem inline).
 * A chave fica apenas no servidor (process.env.GEMINI_API_KEY).
 *
 * O formato das respostas é o que o src/App.tsx já espera
 * (SpikeSuccess / SpikeFailure), então o front não precisa mudar.
 */

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

// Podem ser trocados na Vercel sem novo deploy de código.
const TEXT_MODEL = process.env.GEMINI_TEXT_MODEL || 'gemini-3.5-flash-lite';
const EMBED_MODEL = process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-001';
const EMBED_DIMENSIONS = 768;

// O navegador aborta em 60 s; a função precisa terminar antes disso.
const GEMINI_TIMEOUT_MS = 45_000;
const MAX_TEXT_CHARS = 12_000;
const MAX_IMAGE_BASE64_CHARS = 4_000_000; // ~3 MB de imagem; o corpo da Vercel aceita até 4,5 MB
const ALLOWED_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

// Tipos mínimos (evita depender de @vercel/node).
interface ApiRequest {
  method?: string;
  body?: unknown;
}
interface ApiResponse {
  status(code: number): ApiResponse;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
}

type SpikeMode = 'embedding' | 'json' | 'ocr';

interface GeminiPart {
  text?: string;
  thought?: boolean;
}
interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
  embedding?: { values?: number[] };
  error?: { message?: string; status?: string };
}

class HttpError extends Error {
  status: number;
  details?: string;
  constructor(status: number, message: string, details?: string) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function fail(res: ApiResponse, status: number, error: string, details?: string) {
  return res.status(status).json({ ok: false, error, ...(details ? { details } : {}) });
}

async function callGemini(
  endpoint: string,
  apiKey: string,
  payload: unknown,
): Promise<{ data: GeminiResponse; elapsedMs: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  const startedAt = Date.now();

  try {
    const response = await fetch(`${API_BASE}/${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const bodyText = await response.text();
    let data: GeminiResponse;
    try {
      data = JSON.parse(bodyText) as GeminiResponse;
    } catch {
      throw new HttpError(
        502,
        `O Gemini não retornou JSON (HTTP ${response.status}).`,
        bodyText.slice(0, 300),
      );
    }

    if (!response.ok) {
      throw new HttpError(
        response.status,
        data.error?.message || `Erro HTTP ${response.status} no Gemini.`,
        data.error?.status,
      );
    }

    return { data, elapsedMs: Date.now() - startedAt };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new HttpError(
        504,
        `Tempo limite de ${GEMINI_TIMEOUT_MS / 1000} s excedido ao chamar o Gemini.`,
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Junta as partes de texto da resposta, ignorando partes de "pensamento". */
function extractText(data: GeminiResponse): string {
  const blocked = data.promptFeedback?.blockReason;
  if (blocked) {
    throw new HttpError(422, `Conteúdo bloqueado pelo Gemini (${blocked}).`);
  }

  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('');

  if (!text.trim()) {
    throw new HttpError(
      502,
      'O Gemini retornou uma resposta vazia.',
      candidate?.finishReason ? `finishReason: ${candidate.finishReason}` : undefined,
    );
  }
  return text;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function readBody(req: ApiRequest): Record<string, unknown> {
  if (typeof req.body === 'string') {
    try {
      const parsed: unknown = JSON.parse(req.body);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      throw new HttpError(400, 'Corpo da requisição não é um JSON válido.');
    }
  }
  return req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

// ---------------------------------------------------------------------------
// Modos
// ---------------------------------------------------------------------------

async function runEmbedding(apiKey: string, text: string) {
  const input =
    text.trim().slice(0, MAX_TEXT_CHARS) ||
    'Princípio da anterioridade tributária na CF/88.';

  const { data, elapsedMs } = await callGemini(`models/${EMBED_MODEL}:embedContent`, apiKey, {
    model: `models/${EMBED_MODEL}`,
    content: { parts: [{ text: input }] },
    taskType: 'RETRIEVAL_DOCUMENT',
    outputDimensionality: EMBED_DIMENSIONS,
  });

  const values = data.embedding?.values;
  if (!Array.isArray(values) || values.length === 0) {
    throw new HttpError(502, 'O Gemini não retornou o vetor de embedding.');
  }

  return {
    ok: true,
    mode: 'embedding' as SpikeMode,
    model: EMBED_MODEL,
    elapsedMs: round2(elapsedMs),
    dimensions: values.length,
    expectedDimensions: EMBED_DIMENSIONS,
    dimensionsMatch: values.length === EMBED_DIMENSIONS,
    sample: values.slice(0, 5),
  };
}

const JSON_SCHEMA = {
  type: 'OBJECT',
  properties: {
    resumo: { type: 'STRING' },
    artigos_citados: { type: 'ARRAY', items: { type: 'STRING' } },
    tese_principal: { type: 'STRING' },
  },
  required: ['resumo', 'artigos_citados', 'tese_principal'],
};

function validateLegalSummary(value: unknown): {
  resumo: string;
  artigos_citados: string[];
  tese_principal: string;
} {
  const obj = value as Record<string, unknown> | null;
  const ok =
    !!obj &&
    typeof obj === 'object' &&
    typeof obj.resumo === 'string' &&
    typeof obj.tese_principal === 'string' &&
    Array.isArray(obj.artigos_citados) &&
    obj.artigos_citados.every((item) => typeof item === 'string');

  if (!ok) {
    throw new HttpError(
      502,
      'O JSON retornado não bate com o schema { resumo, artigos_citados, tese_principal }.',
      JSON.stringify(value).slice(0, 300),
    );
  }
  return obj as {
    resumo: string;
    artigos_citados: string[];
    tese_principal: string;
  };
}

async function runJson(apiKey: string, text: string) {
  const excerpt =
    text.trim().slice(0, MAX_TEXT_CHARS) ||
    'Art. 150, III, b da CF/88 veda cobrar tributos no mesmo exercício financeiro em que haja sido publicada a lei que os instituiu ou aumentou.';

  const prompt =
    'Analise o trecho jurídico abaixo e responda somente com um objeto JSON com as chaves ' +
    '"resumo" (string), "artigos_citados" (array de strings) e "tese_principal" (string). ' +
    'Use apenas o que está no texto.\n\n' +
    excerpt;

  const { data, elapsedMs } = await callGemini(`models/${TEXT_MODEL}:generateContent`, apiKey, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: JSON_SCHEMA,
      temperature: 0.2,
    },
  });

  const raw = extractText(data);
  // Defesa extra: remove cercas ```json caso o modelo as inclua.
  const cleaned = raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new HttpError(502, 'A resposta do Gemini não é um JSON válido.', raw.slice(0, 300));
  }

  return {
    ok: true,
    mode: 'json' as SpikeMode,
    model: TEXT_MODEL,
    elapsedMs: round2(elapsedMs),
    json: validateLegalSummary(parsed),
    raw,
  };
}

async function runOcr(apiKey: string, imageBase64: string, mimeType: string) {
  if (!imageBase64) {
    throw new HttpError(400, 'Nenhuma imagem enviada.');
  }

  // Remove o prefixo "data:image/...;base64," e quebras de linha, se houver.
  const dataUrlMatch = imageBase64.match(/^data:([^;,]+);base64,/i);
  const cleanBase64 = imageBase64.replace(/^data:[^;,]+;base64,/i, '').replace(/\s+/g, '');
  const effectiveMime = (mimeType || dataUrlMatch?.[1] || 'image/jpeg').toLowerCase();

  if (!ALLOWED_IMAGE_MIME.has(effectiveMime)) {
    throw new HttpError(400, `Tipo de imagem não suportado: ${effectiveMime}.`);
  }
  if (!cleanBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)) {
    throw new HttpError(400, 'A imagem enviada não é um base64 válido.');
  }
  if (cleanBase64.length > MAX_IMAGE_BASE64_CHARS) {
    throw new HttpError(413, 'Imagem grande demais para o spike (limite de ~3 MB).');
  }

  const { data, elapsedMs } = await callGemini(`models/${TEXT_MODEL}:generateContent`, apiKey, {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text:
              'Transcreva fielmente todo o texto visível nesta imagem, preservando os parágrafos. ' +
              'Não resuma nem corrija. Marque como [ilegível] o que não for possível ler.',
          },
          { inlineData: { mimeType: effectiveMime, data: cleanBase64 } },
        ],
      },
    ],
    // Sem thinkingConfig nem outros campos experimentais.
    generationConfig: { temperature: 0 },
  });

  return {
    ok: true,
    mode: 'ocr' as SpikeMode,
    model: TEXT_MODEL,
    elapsedMs: round2(elapsedMs),
    text: extractText(data),
    mimeType: effectiveMime,
    imageBytes: Math.round((cleanBase64.length * 3) / 4),
  };
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export default async function handler(req: ApiRequest, res: ApiResponse) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return fail(res, 405, 'Método não permitido. Use POST.');
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return fail(res, 500, 'GEMINI_API_KEY não configurada na Vercel.');
  }

  try {
    const body = readBody(req);
    const mode = asString(body.mode);

    if (mode === 'embedding') {
      return res.status(200).json(await runEmbedding(apiKey, asString(body.text)));
    }
    if (mode === 'json') {
      return res.status(200).json(await runJson(apiKey, asString(body.text)));
    }
    if (mode === 'ocr') {
      return res
        .status(200)
        .json(await runOcr(apiKey, asString(body.imageBase64), asString(body.mimeType)));
    }

    return fail(res, 400, 'Modo inválido. Use embedding, json ou ocr.');
  } catch (err) {
    if (err instanceof HttpError) {
      return fail(res, err.status, err.message, err.details);
    }
    const message = err instanceof Error ? err.message : 'Erro interno no servidor.';
    return fail(res, 500, message);
  }
}
