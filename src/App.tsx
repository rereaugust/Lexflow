import { useEffect, useMemo, useState } from 'react'
import type { ChangeEvent } from 'react'
import './App.css'
import { downloadAbntDocx, downloadAbntPdf } from './lib/abntExport'
import {
  CF88_SAMPLE,
  findNodeById,
  parseLaw,
} from './lib/lawParser'
import type { ParsedLaw } from './lib/lawParser'

type TabId = 'parser' | 'export' | 'spike'
type CopyStatus = 'idle' | 'copied' | 'error'
type ExportPhase = 'idle' | 'docx' | 'pdf' | 'success' | 'error'
type SpikeMode = 'embedding' | 'json' | 'ocr'
type SpikePhase = 'idle' | 'loading' | 'success' | 'error'

interface ParseSnapshot {
  parsed: ParsedLaw
  elapsedMs: number
}

interface ExportStatus {
  phase: ExportPhase
  message: string
}

interface SpikeSuccess {
  ok: true
  mode: SpikeMode
  model: string
  elapsedMs: number
  dimensions?: number
  expectedDimensions?: number
  dimensionsMatch?: boolean
  sample?: number[]
  json?: unknown
  raw?: string
  text?: string
  mimeType?: string
  imageBytes?: number
}

interface SpikeFailure {
  ok: false
  error: string
  details?: string
}

type SpikeApiResponse = SpikeSuccess | SpikeFailure

interface SpikeStatus {
  phase: SpikePhase
  mode: SpikeMode | null
  message: string
  elapsedSeconds?: number
  result?: SpikeSuccess
}

interface OcrImage {
  name: string
  base64: string
  mimeType: string
  previewUrl: string
  bytes: number
}

const STAT_ITEMS = [
  ['Títulos', 'titles'],
  ['Capítulos', 'chapters'],
  ['Seções', 'sections'],
  ['Subseções', 'subsections'],
  ['Artigos', 'articles'],
  ['Parágrafos', 'paragraphs'],
  ['Incisos', 'incisos'],
  ['Alíneas', 'alineas'],
] as const

const EMBEDDING_SAMPLE =
  'Art. 145, § 3º, da Constituição Federal: O Sistema Tributário Nacional deve observar os princípios da simplicidade, da transparência, da justiça tributária, da cooperação e da defesa do meio ambiente.'

const JSON_SAMPLE = [
  'Art. 5º, LXXVIII, da Constituição Federal: a todos, no âmbito judicial e administrativo, são assegurados a razoável duração do processo e os meios que garantam a celeridade de sua tramitação.',
  'Art. 145, § 3º: O Sistema Tributário Nacional deve observar os princípios da simplicidade, da transparência, da justiça tributária, da cooperação e da defesa do meio ambiente.',
  'Art. 150, II: é vedado instituir tratamento desigual entre contribuintes que se encontrem em situação equivalente.',
].join('\n')

const MAX_IMAGE_EDGE = 1800
const MAX_IMAGE_BYTES = 2.8 * 1024 * 1024
const SPIKE_TIMEOUT_MS = 60_000

const SPIKE_LOADING_MESSAGE: Record<SpikeMode, string> = {
  embedding: 'Gerando o embedding de 768 dimensões…',
  json: 'Solicitando o resumo jurídico em JSON estrito…',
  ocr: 'Transcrevendo a imagem com o Gemini…',
}

function formatMilliseconds(value: number): string {
  return `${value.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ms`
}

function formatSeconds(value: number): string {
  return `${value.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} s`
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(2)} MB`
}

function base64ByteLength(value: string): number {
  const base64 = value.includes(',') ? (value.split(',')[1] ?? '') : value
  return Math.round((base64.length * 3) / 4)
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () =>
      reject(new Error('Não foi possível ler o arquivo de imagem.'))
    reader.readAsDataURL(file)
  })
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () =>
      reject(new Error('O navegador não conseguiu abrir esta imagem.'))
    image.src = dataUrl
  })
}

async function prepareOcrImage(file: File): Promise<OcrImage> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Selecione um arquivo de imagem (JPG, PNG ou WEBP).')
  }

  const sourceDataUrl = await readFileAsDataUrl(file)
  const image = await loadImage(sourceDataUrl)
  const scale = Math.min(
    1,
    MAX_IMAGE_EDGE / Math.max(image.naturalWidth, image.naturalHeight),
  )
  const width = Math.max(1, Math.round(image.naturalWidth * scale))
  const height = Math.max(1, Math.round(image.naturalHeight * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('O canvas não está disponível para preparar a imagem.')
  }

  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)

  let quality = 0.9
  let previewUrl = canvas.toDataURL('image/jpeg', quality)
  while (base64ByteLength(previewUrl) > MAX_IMAGE_BYTES && quality > 0.5) {
    quality -= 0.08
    previewUrl = canvas.toDataURL('image/jpeg', quality)
  }

  const bytes = base64ByteLength(previewUrl)
  if (bytes > MAX_IMAGE_BYTES) {
    throw new Error(
      'A imagem continua acima de 2,8 MB após a compressão. Tente uma foto menor.',
    )
  }

  const base64 = previewUrl.split(',')[1] ?? ''
  if (!base64) {
    throw new Error('Não foi possível converter a imagem para base64.')
  }

  return {
    name: file.name,
    base64,
    mimeType: 'image/jpeg',
    previewUrl,
    bytes,
  }
}

function downloadTextFile(content: string, fileName: string, type: string): void {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function App() {
  const [tab, setTab] = useState<TabId>('parser')
  const [rawText, setRawText] = useState(CF88_SAMPLE)
  const [snapshot, setSnapshot] = useState<ParseSnapshot>(() => {
    const startedAt = performance.now()
    const parsed = parseLaw(CF88_SAMPLE)
    return { parsed, elapsedMs: performance.now() - startedAt }
  })
  const [selectedArticleId, setSelectedArticleId] = useState('all')
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle')
  const [exportStatus, setExportStatus] = useState<ExportStatus>({
    phase: 'idle',
    message: '',
  })
  const [spikeStatus, setSpikeStatus] = useState<SpikeStatus>({
    phase: 'idle',
    mode: null,
    message: '',
  })
  const [ocrImage, setOcrImage] = useState<OcrImage | null>(null)

  const parsed = snapshot.parsed

  useEffect(() => {
    if (copyStatus === 'idle') return
    const timer = window.setTimeout(() => setCopyStatus('idle'), 2000)
    return () => window.clearTimeout(timer)
  }, [copyStatus])

  const selectedArticle = useMemo(
    () =>
      parsed.articles.find((article) => article.id === selectedArticleId) ??
      null,
    [parsed, selectedArticleId],
  )

  const jsonView = useMemo(() => {
    if (!selectedArticle) return JSON.stringify(parsed, null, 2)

    return JSON.stringify(
      {
        path: selectedArticle.path,
        article: findNodeById(parsed, selectedArticle.id),
      },
      null,
      2,
    )
  }, [parsed, selectedArticle])

  const exportBusy =
    exportStatus.phase === 'docx' || exportStatus.phase === 'pdf'

  function analyze(text: string): void {
    const startedAt = performance.now()
    const nextParsed = parseLaw(text)
    setSnapshot({
      parsed: nextParsed,
      elapsedMs: performance.now() - startedAt,
    })
    setSelectedArticleId('all')
    setCopyStatus('idle')
    setExportStatus({ phase: 'idle', message: '' })
  }

  function handleLoadSample(): void {
    setRawText(CF88_SAMPLE)
    analyze(CF88_SAMPLE)
  }

  function handleClear(): void {
    setRawText('')
    analyze('')
  }

  function handleArticleChange(event: ChangeEvent<HTMLSelectElement>): void {
    setSelectedArticleId(event.currentTarget.value)
    setCopyStatus('idle')
  }

  async function handleCopyJson(): Promise<void> {
    try {
      await navigator.clipboard.writeText(jsonView)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('error')
    }
  }

  function handleDownloadJson(): void {
    const fileName = selectedArticle
      ? `lexflow-${selectedArticle.id}.json`
      : 'lexflow-texto-estruturado.json'
    downloadTextFile(jsonView, fileName, 'application/json;charset=utf-8')
  }

  async function handleExport(format: 'docx' | 'pdf'): Promise<void> {
    setExportStatus({
      phase: format,
      message:
        format === 'docx'
          ? 'Gerando o arquivo .docx editável…'
          : 'Compilando o arquivo .pdf com pdfmake…',
    })

    try {
      const fileName =
        format === 'docx'
          ? await downloadAbntDocx(parsed)
          : await downloadAbntPdf(parsed)

      setExportStatus({
        phase: 'success',
        message: `${fileName} foi gerado e enviado para a pasta de downloads.`,
      })
    } catch (caught) {
      setExportStatus({
        phase: 'error',
        message:
          caught instanceof Error
            ? caught.message
            : 'Não foi possível gerar o arquivo. Tente novamente.',
      })
    }
  }

  const spikeBusy = spikeStatus.phase === 'loading'
  const spikeResult = spikeStatus.result

  async function callSpike(
    mode: SpikeMode,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const startedAt = performance.now()
    setSpikeStatus({
      phase: 'loading',
      mode,
      message: SPIKE_LOADING_MESSAGE[mode],
    })

    const controller = new AbortController()
    const timeout = window.setTimeout(
      () => controller.abort(),
      SPIKE_TIMEOUT_MS,
    )

    try {
      const response = await fetch('/api/gemini-spike', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, ...payload }),
        signal: controller.signal,
      })
      const bodyText = await response.text()

      let data: SpikeApiResponse
      try {
        data = JSON.parse(bodyText) as SpikeApiResponse
      } catch {
        throw new Error(
          `A rota /api/gemini-spike não retornou JSON (HTTP ${response.status}). Para testar localmente, use "vercel dev".`,
        )
      }

      if (!response.ok || !data.ok) {
        throw new Error(
          !data.ok && data.error
            ? data.error
            : `Falha HTTP ${response.status} ao chamar a função.`,
        )
      }

      setSpikeStatus({
        phase: 'success',
        mode,
        message: 'Resposta recebida do Gemini.',
        elapsedSeconds: (performance.now() - startedAt) / 1000,
        result: data,
      })
    } catch (caught) {
      const message =
        caught instanceof Error && caught.name === 'AbortError'
          ? 'Tempo limite de 60 s excedido no navegador.'
          : caught instanceof Error
            ? caught.message
            : 'Falha ao chamar a API do Gemini.'

      setSpikeStatus({
        phase: 'error',
        mode,
        message,
        elapsedSeconds: (performance.now() - startedAt) / 1000,
      })
    } finally {
      window.clearTimeout(timeout)
    }
  }

  function handleEmbeddingTest(): void {
    const excerpt = rawText.trim().slice(0, 4000) || EMBEDDING_SAMPLE
    void callSpike('embedding', { text: excerpt })
  }

  function handleJsonTest(): void {
    const excerpt = rawText.trim().slice(0, 12000) || JSON_SAMPLE
    void callSpike('json', { text: excerpt })
  }

  function handleOcrTest(): void {
    if (!ocrImage) {
      setSpikeStatus({
        phase: 'error',
        mode: 'ocr',
        message: 'Selecione uma foto ou print antes de testar o OCR.',
      })
      return
    }

    void callSpike('ocr', {
      imageBase64: ocrImage.base64,
      mimeType: ocrImage.mimeType,
    })
  }

  async function handleOcrFileChange(
    event: ChangeEvent<HTMLInputElement>,
  ): Promise<void> {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    setOcrImage(null)
    setSpikeStatus({ phase: 'idle', mode: null, message: '' })

    try {
      const prepared = await prepareOcrImage(file)
      setOcrImage(prepared)
    } catch (caught) {
      setSpikeStatus({
        phase: 'error',
        mode: 'ocr',
        message:
          caught instanceof Error
            ? caught.message
            : 'Não foi possível preparar a imagem.',
      })
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">
            LF
          </span>
          <div>
            <p className="brand__name">LexFlow</p>
            <p className="brand__context">Parser de leis &amp; exportação ABNT</p>
          </div>
        </div>
        <span className="spike-badge">Spikes 7.9b · 7.4 · 7.7</span>
      </header>

      <main>
        <section className="hero">
          <p className="eyebrow">Validação técnica · Sprint 0</p>
          <h1>Da lei em texto puro ao documento ABNT</h1>
          <p className="hero__lead">
            Estruture a Constituição Federal em uma árvore JSON navegável por
            artigo e gere os mesmos dados em <strong>.docx</strong> editável ou{' '}
            <strong>.pdf</strong> compilado. Parser e exportação rodam no
            navegador; a nova aba de IA valida embeddings, JSON estrito e OCR do
            Gemini por uma Vercel Function.
          </p>
        </section>

        <div className="tabs" role="tablist" aria-label="Spikes disponíveis">
          <button
            type="button"
            role="tab"
            id="tab-parser"
            aria-controls="panel-parser"
            aria-selected={tab === 'parser'}
            className={tab === 'parser' ? 'tab tab--active' : 'tab'}
            onClick={() => setTab('parser')}
          >
            Parser CF/88
            <span className="tab__tag">7.9b</span>
          </button>
          <button
            type="button"
            role="tab"
            id="tab-export"
            aria-controls="panel-export"
            aria-selected={tab === 'export'}
            className={tab === 'export' ? 'tab tab--active' : 'tab'}
            onClick={() => setTab('export')}
          >
            Exportação ABNT
            <span className="tab__tag">7.4</span>
          </button>
          <button
            type="button"
            role="tab"
            id="tab-spike"
            aria-controls="panel-spike"
            aria-selected={tab === 'spike'}
            className={tab === 'spike' ? 'tab tab--active' : 'tab'}
            onClick={() => setTab('spike')}
          >
            Spike 7.7 — IA &amp; Manuscrito (OCR)
            <span className="tab__tag">7.7</span>
          </button>
        </div>

        <section
          id="panel-parser"
          role="tabpanel"
          aria-labelledby="tab-parser"
          hidden={tab !== 'parser'}
          className="tab-panel"
        >
          <div className="parser-grid">
            <section className="card input-card">
              <div className="card__head">
                <div>
                  <p className="eyebrow">Entrada</p>
                  <h2>Texto bruto da lei</h2>
                  <p>
                    Títulos, capítulos, seções, artigos, parágrafos, incisos e
                    alíneas são reconhecidos por linhas.
                  </p>
                </div>
              </div>

              <label className="field-label" htmlFor="law-input">
                Conteúdo para análise
              </label>
              <textarea
                id="law-input"
                className="law-input"
                value={rawText}
                onChange={(event) => setRawText(event.currentTarget.value)}
                spellCheck={false}
                rows={20}
                placeholder="Cole aqui o texto de uma lei…"
              />

              <div className="input-card__actions">
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => analyze(rawText)}
                >
                  Analisar texto
                </button>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={handleLoadSample}
                >
                  Carregar amostra CF/88
                </button>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={handleClear}
                >
                  Limpar
                </button>
              </div>

              <p className="input-card__hint">
                A amostra traz os Arts. 1º a 5º e 145 a 150, com incisos e
                alíneas reais. Um clique carrega e analisa.
              </p>
            </section>

            <div className="results-column">
              <section className="card stats-card">
                <div className="card__head card__head--row">
                  <div>
                    <p className="eyebrow">Saída</p>
                    <h2>Estrutura reconhecida</h2>
                  </div>
                  <span className="pill pill--ok">
                    {parsed.stats.totalNodes.toLocaleString('pt-BR')} nós ·{' '}
                    {formatMilliseconds(snapshot.elapsedMs)}
                  </span>
                </div>

                <div className="stats-grid">
                  {STAT_ITEMS.map(([label, key]) => (
                    <div className="stat" key={key}>
                      <span className="stat__label">{label}</span>
                      <span className="stat__value">
                        {parsed.stats[key].toLocaleString('pt-BR')}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              {parsed.warnings.length > 0 && (
                <section className="alert alert--warning" role="alert">
                  <span className="alert__icon" aria-hidden="true">
                    !
                  </span>
                  <div>
                    <h2>Avisos do parser</h2>
                    <ul className="alert__list">
                      {parsed.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  </div>
                </section>
              )}

              <section className="card json-card">
                <div className="card__head card__head--row">
                  <div>
                    <p className="eyebrow">Resultado</p>
                    <h2>Árvore JSON</h2>
                    <p>
                      Selecione um artigo para inspecionar apenas o ramo dele, ou
                      veja o documento inteiro.
                    </p>
                  </div>
                  <span className="pill">
                    {parsed.articles.length.toLocaleString('pt-BR')} artigos
                  </span>
                </div>

                <div className="json-toolbar">
                  <label className="field-label" htmlFor="article-select">
                    Navegar por artigo
                  </label>
                  <select
                    id="article-select"
                    className="select"
                    value={selectedArticleId}
                    onChange={handleArticleChange}
                    disabled={parsed.articles.length === 0}
                  >
                    <option value="all">Documento completo</option>
                    {parsed.articles.map((article) => (
                      <option key={article.id} value={article.id}>
                        {article.label} · {article.incisoCount} incisos
                      </option>
                    ))}
                  </select>
                  <div className="json-actions">
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      onClick={() => void handleCopyJson()}
                    >
                      {copyStatus === 'copied'
                        ? 'Copiado'
                        : copyStatus === 'error'
                          ? 'Falha ao copiar'
                          : 'Copiar JSON'}
                    </button>
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      onClick={handleDownloadJson}
                    >
                      Baixar .json
                    </button>
                  </div>
                </div>

                {selectedArticle && (
                  <div className="article-summary">
                    <div className="article-summary__title">
                      <span className="pill pill--ok">{selectedArticle.label}</span>
                      <span>{selectedArticle.path.join(' / ') || 'Sem estrutura superior'}</span>
                    </div>
                    <p>
                      {selectedArticle.paragraphCount} parágrafos ·{' '}
                      {selectedArticle.incisoCount} incisos ·{' '}
                      {selectedArticle.alineaCount} alíneas · linha{' '}
                      {selectedArticle.line}
                    </p>
                  </div>
                )}

                <pre className="json-view">{jsonView}</pre>
              </section>
            </div>
          </div>
        </section>

        <section
          id="panel-export"
          role="tabpanel"
          aria-labelledby="tab-export"
          hidden={tab !== 'export'}
          className="tab-panel"
        >
          <div className="export-grid">
            <section className="card export-card">
              <div className="card__head">
                <div>
                  <p className="eyebrow">Documento de teste</p>
                  <h2>Exportação ABNT</h2>
                  <p>
                    O último resultado analisado é convertido em dois arquivos
                    reais, baixados diretamente pelo navegador.
                  </p>
                </div>
              </div>

              <dl className="export-summary">
                <div>
                  <dt>Documento</dt>
                  <dd>{parsed.title ?? 'Sem título identificado'}</dd>
                </div>
                <div>
                  <dt>Artigos</dt>
                  <dd>{parsed.articles.length.toLocaleString('pt-BR')}</dd>
                </div>
                <div>
                  <dt>Nós estruturados</dt>
                  <dd>{parsed.stats.totalNodes.toLocaleString('pt-BR')}</dd>
                </div>
              </dl>

              <div className="export-actions">
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => void handleExport('docx')}
                  disabled={exportBusy}
                >
                  {exportStatus.phase === 'docx'
                    ? 'Gerando .docx…'
                    : 'Baixar .docx editável'}
                </button>
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => void handleExport('pdf')}
                  disabled={exportBusy}
                >
                  {exportStatus.phase === 'pdf'
                    ? 'Gerando .pdf…'
                    : 'Baixar .pdf compilado'}
                </button>
              </div>

              {exportStatus.phase !== 'idle' && (
                <div
                  className={
                    exportStatus.phase === 'error'
                      ? 'alert alert--error export-status'
                      : exportStatus.phase === 'success'
                        ? 'alert alert--success export-status'
                        : 'export-status export-status--busy'
                  }
                  role={exportStatus.phase === 'error' ? 'alert' : 'status'}
                  aria-live="polite"
                >
                  {exportStatus.phase === 'error' && (
                    <span className="alert__icon" aria-hidden="true">
                      !
                    </span>
                  )}
                  <div>
                    <h2>
                      {exportStatus.phase === 'error'
                        ? 'Falha na geração'
                        : exportStatus.phase === 'success'
                          ? 'Arquivo pronto'
                          : 'Processando no navegador'}
                    </h2>
                    <p>{exportStatus.message}</p>
                  </div>
                </div>
              )}
            </section>

            <aside className="card rules-card">
              <p className="eyebrow">Regras aplicadas</p>
              <h2>Checklist ABNT</h2>
              <ul className="rules-list">
                <li>Papel A4 com margens de 3 cm (superior/esquerda) e 2 cm (inferior/direita).</li>
                <li>Times New Roman 12 pt com entrelinha de 1,5 e texto justificado.</li>
                <li>Citação direta longa com recuo de 4 cm, fonte 10 pt e espaço simples.</li>
                <li>Paginação no canto superior direito.</li>
                <li>DOCX editável no Word e PDF compilado com pdfmake.</li>
              </ul>

              <div className="rules-note">
                <strong>Como testar.</strong> Abra o .docx no Word e confira as
                margens e a régua. No PDF, valide a citação longa e a paginação.
                A exportação usa o último texto analisado na aba Parser.
              </div>
            </aside>
          </div>
        </section>

        <section
          id="panel-spike"
          role="tabpanel"
          aria-labelledby="tab-spike"
          hidden={tab !== 'spike'}
          className="tab-panel"
        >
          <div className="spike-grid">
            <section className="card spike-card">
              <div className="card__head">
                <p className="eyebrow">Embedding</p>
                <h2>Vetor de 768 dimensões</h2>
                <p>
                  Gera o embedding do trecho atual do parser e confere o tamanho
                  exato do vetor retornado pelo Gemini.
                </p>
              </div>

              <div className="spike-card__footer">
                <button
                  type="button"
                  className="button button--primary"
                  onClick={handleEmbeddingTest}
                  disabled={spikeBusy}
                >
                  {spikeStatus.phase === 'loading' &&
                  spikeStatus.mode === 'embedding'
                    ? 'Consultando…'
                    : 'Testar Embedding (768 dimensões)'}
                </button>
                <p className="input-card__hint">
                  Usa <code>gemini-embedding-001</code> com fallback para{' '}
                  <code>text-embedding-004</code> e{' '}
                  <code>outputDimensionality: 768</code>.
                </p>
              </div>
            </section>

            <section className="card spike-card">
              <div className="card__head">
                <p className="eyebrow">JSON estrito</p>
                <h2>Resumo jurídico</h2>
                <p>
                  Envia um trecho jurídico ao <code>gemini-2.5-flash</code> e
                  exige um objeto JSON com resumo, artigos citados e tese
                  principal.
                </p>
              </div>

              <div className="spike-card__footer">
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={handleJsonTest}
                  disabled={spikeBusy}
                >
                  {spikeStatus.phase === 'loading' && spikeStatus.mode === 'json'
                    ? 'Consultando…'
                    : 'Testar Resumo Jurídico em JSON Estrito'}
                </button>
                <p className="input-card__hint">
                  A resposta é validada contra o schema{' '}
                  <code>{'{ resumo, artigos_citados, tese_principal }'}</code>.
                </p>
              </div>
            </section>

            <section className="card spike-card">
              <div className="card__head">
                <p className="eyebrow">OCR</p>
                <h2>Manuscrito ou página escaneada</h2>
                <p>
                  Selecione uma foto de anotação ou um print de texto. A imagem é
                  comprimida no navegador antes de ser enviada ao Gemini.
                </p>
              </div>

              <div className="spike-card__footer">
                <label className="field-label" htmlFor="ocr-file">
                  Foto ou print
                </label>
                <input
                  id="ocr-file"
                  className="file-input"
                  type="file"
                  accept="image/*"
                  onChange={(event) => void handleOcrFileChange(event)}
                  disabled={spikeBusy}
                />

                {ocrImage && (
                  <div className="ocr-preview-wrap">
                    <img
                      className="ocr-preview"
                      src={ocrImage.previewUrl}
                      alt="Prévia da imagem selecionada para OCR"
                    />
                    <span>
                      {ocrImage.name} · {formatBytes(ocrImage.bytes)}
                    </span>
                  </div>
                )}

                <button
                  type="button"
                  className="button button--secondary"
                  onClick={handleOcrTest}
                  disabled={spikeBusy || !ocrImage}
                >
                  {spikeStatus.phase === 'loading' && spikeStatus.mode === 'ocr'
                    ? 'Transcrevendo…'
                    : 'Testar OCR da imagem'}
                </button>
                <p className="input-card__hint">
                  Limite de 3 MB após a compressão. Usa{' '}
                  <code>gemini-2.5-flash</code> com imagem inline.
                </p>
              </div>
            </section>

            <section
              className="card spike-result-card"
              aria-live="polite"
              aria-busy={spikeBusy}
            >
              <div className="card__head card__head--row">
                <div>
                  <p className="eyebrow">Saída</p>
                  <h2>Resposta do Gemini</h2>
                  <p>
                    O tempo é medido no navegador, do clique até o recebimento do
                    JSON da função.
                  </p>
                </div>
                {spikeStatus.phase === 'success' &&
                  spikeStatus.elapsedSeconds !== undefined && (
                    <span className="pill pill--ok">
                      {formatSeconds(spikeStatus.elapsedSeconds)}
                    </span>
                  )}
              </div>

              {spikeStatus.phase === 'idle' && (
                <p className="spike-result__empty">
                  Execute um dos três testes acima. A resposta, o modelo usado e
                  o tempo de resposta aparecerão aqui.
                </p>
              )}

              {spikeStatus.phase === 'loading' && (
                <div className="spike-loading" role="status">
                  <span className="spinner" aria-hidden="true" />
                  <p>{spikeStatus.message}</p>
                </div>
              )}

              {spikeStatus.phase === 'error' && (
                <div className="alert alert--error" role="alert">
                  <span className="alert__icon" aria-hidden="true">
                    !
                  </span>
                  <div>
                    <h2>Falha no teste</h2>
                    <p>{spikeStatus.message}</p>
                  </div>
                </div>
              )}

              {spikeStatus.phase === 'success' && spikeResult && (
                <>
                  <div className="spike-result__meta">
                    <span className="pill pill--ok">
                      {formatSeconds(spikeStatus.elapsedSeconds ?? 0)} no
                      navegador
                    </span>
                    <span className="pill">{spikeResult.model}</span>
                    <span className="pill">
                      Gemini: {formatSeconds(spikeResult.elapsedMs / 1000)}
                    </span>
                    {spikeResult.mode === 'embedding' && (
                      <span
                        className={
                          spikeResult.dimensionsMatch
                            ? 'pill pill--ok'
                            : 'pill pill--warning'
                        }
                      >
                        {spikeResult.dimensions ?? 0} dimensões
                      </span>
                    )}
                  </div>

                  {spikeResult.mode === 'embedding' && (
                    <>
                      {!spikeResult.dimensionsMatch && (
                        <p className="spike-result__warning">
                          Esperado: {spikeResult.expectedDimensions} dimensões.
                        </p>
                      )}
                      <div className="spike-vector">
                        {(spikeResult.sample ?? []).map((value, index) => (
                          <span key={index}>{value.toFixed(6)}</span>
                        ))}
                      </div>
                    </>
                  )}

                  {spikeResult.mode === 'json' && (
                    <pre className="json-view spike-result__pre">
                      {JSON.stringify(spikeResult.json, null, 2)}
                    </pre>
                  )}

                  {spikeResult.mode === 'ocr' && (
                    <pre className="spike-transcript">{spikeResult.text}</pre>
                  )}
                </>
              )}
            </section>
          </div>
        </section>

        <aside className="spike-note">
          <strong>Critérios dos Spikes 7.9b, 7.4 e 7.7.</strong> O parser precisa
          ser determinístico, sem inferência por IA, e manter a hierarquia do
          texto legal. A exportação deve gerar arquivos válidos, com as regras
          básicas da ABNT. O Spike 7.7 valida embeddings, JSON estrito e OCR do
          Gemini via Vercel Function, sem SDK e com a chave apenas no servidor.
        </aside>
      </main>
    </div>
  )
}

export default App
