import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'
import {
  GlobalWorkerOptions,
  InvalidPDFException,
  PasswordException,
  getDocument,
} from 'pdfjs-dist'
import type {
  PDFDocumentLoadingTask,
  PDFPageProxy,
} from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import './App.css'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

type PageTextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>

const LOW_TEXT_THRESHOLD = 30
const SCANNED_SHARE_THRESHOLD = 0.7
const PREVIEW_FIRST_COUNT = 3
const PREVIEW_LAST_COUNT = 2
const PAGE_PANEL_ID = 'page-preview-panel'

type Phase = 'idle' | 'working' | 'done' | 'error'

interface PageResult {
  pageNumber: number
  text: string
  charCount: number
}

interface ExtractionReport {
  fileName: string
  fileSizeBytes: number
  totalPages: number
  elapsedMs: number
  pagesPerSecond: number
  pages: PageResult[]
  lowTextPages: number
  lowTextShare: number
  probablyScanned: boolean
}

interface ProgressState {
  current: number
  total: number
  label: string
}

interface FriendlyError {
  title: string
  message: string
  detail?: string
}

class ExtractionCancelled extends Error {}

const yieldQueue: Array<() => void> = []
const yieldChannel = new MessageChannel()

yieldChannel.port1.onmessage = () => {
  yieldQueue.shift()?.()
}

function yieldToRenderer(): Promise<void> {
  return new Promise((resolve) => {
    yieldQueue.push(resolve)
    yieldChannel.port2.postMessage(null)
  })
}

function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
}

function formatMegabytes(bytes: number): string {
  const megabytes = bytes / (1024 * 1024)
  return `${megabytes.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} MB`
}

function formatSeconds(milliseconds: number): string {
  const seconds = milliseconds / 1000
  return `${seconds.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} s`
}

function formatRate(pagesPerSecond: number): string {
  return pagesPerSecond.toLocaleString('pt-BR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
}

function formatPercent(share: number): string {
  return `${(share * 100).toLocaleString('pt-BR', {
    maximumFractionDigits: 1,
  })}%`
}

function buildPageText(items: PageTextContent['items']): string {
  const lines: string[] = []
  let currentLine = ''

  for (const item of items) {
    if (!('str' in item)) continue

    const value = item.str
    if (value) {
      const needsSpace =
        currentLine.length > 0 &&
        !/\s$/.test(currentLine) &&
        !/^\s/.test(value)
      currentLine += needsSpace ? ` ${value}` : value
    }

    if (item.hasEOL) {
      lines.push(currentLine)
      currentLine = ''
    }
  }

  if (currentLine) lines.push(currentLine)

  return lines
    .join('\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function getPreviewPageNumbers(totalPages: number): number[] {
  const pages = new Set<number>()

  for (let page = 1; page <= Math.min(PREVIEW_FIRST_COUNT, totalPages); page += 1) {
    pages.add(page)
  }
  for (let page = Math.max(1, totalPages - PREVIEW_LAST_COUNT + 1); page <= totalPages; page += 1) {
    pages.add(page)
  }

  return [...pages].sort((a, b) => a - b)
}

function describeError(error: unknown): FriendlyError {
  if (error instanceof PasswordException) {
    return {
      title: 'PDF protegido por senha',
      message:
        'Este arquivo exige senha para abrir. Remova a proteção no leitor de origem e tente novamente.',
    }
  }

  if (error instanceof InvalidPDFException) {
    return {
      title: 'PDF inválido ou corrompido',
      message:
        'Não foi possível interpretar o arquivo como PDF. Confira se o download terminou e tente outro arquivo.',
    }
  }

  const detail =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error)

  return {
    title: 'Falha ao extrair o PDF',
    message:
      'Ocorreu um erro inesperado durante a leitura. Tente novamente com outro arquivo.',
    detail,
  }
}

function App() {
  const [phase, setPhase] = useState<Phase>('idle')
  const [report, setReport] = useState<ExtractionReport | null>(null)
  const [progress, setProgress] = useState<ProgressState>({
    current: 0,
    total: 0,
    label: '',
  })
  const [error, setError] = useState<FriendlyError | null>(null)
  const [activeFile, setActiveFile] = useState<File | null>(null)
  const [selectedPage, setSelectedPage] = useState<number | null>(null)
  const [isDragging, setIsDragging] = useState(false)

  const inputRef = useRef<HTMLInputElement>(null)
  const runIdRef = useRef(0)
  const loadingTaskRef = useRef<PDFDocumentLoadingTask | null>(null)

  const isWorking = phase === 'working'

  useEffect(() => {
    return () => {
      runIdRef.current += 1
      const task = loadingTaskRef.current
      loadingTaskRef.current = null
      if (task) void task.destroy().catch(() => undefined)
    }
  }, [])

  const previewPages = useMemo(
    () => (report ? getPreviewPageNumbers(report.totalPages) : []),
    [report],
  )

  const selectedPageData = useMemo(() => {
    if (!report || selectedPage === null) return null
    return report.pages[selectedPage - 1] ?? null
  }, [report, selectedPage])

  async function extractPdf(file: File): Promise<void> {
    const runId = runIdRef.current + 1
    runIdRef.current = runId

    setPhase('working')
    setReport(null)
    setError(null)
    setSelectedPage(null)
    setActiveFile(file)
    setProgress({ current: 0, total: 0, label: 'Lendo arquivo local…' })

    const startedAt = performance.now()
    let loadingTask: PDFDocumentLoadingTask | null = null

    try {
      const buffer = await file.arrayBuffer()
      if (runId !== runIdRef.current) throw new ExtractionCancelled()

      loadingTask = getDocument({
        data: new Uint8Array(buffer),
        useSystemFonts: true,
      })
      loadingTaskRef.current = loadingTask

      const pdf = await loadingTask.promise
      if (runId !== runIdRef.current) throw new ExtractionCancelled()

      const totalPages = pdf.numPages
      const pages: PageResult[] = []

      setProgress({
        current: 0,
        total: totalPages,
        label: 'Documento aberto. Iniciando extração…',
      })

      for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
        if (runId !== runIdRef.current) throw new ExtractionCancelled()

        const page = await pdf.getPage(pageNumber)
        const content = await page.getTextContent()
        const text = buildPageText(content.items)

        pages.push({ pageNumber, text, charCount: text.length })
        page.cleanup()

        if (runId !== runIdRef.current) throw new ExtractionCancelled()

        setProgress({
          current: pageNumber,
          total: totalPages,
          label:
            pageNumber === totalPages
              ? 'Finalizando processamento…'
              : `Extraindo página ${pageNumber + 1} de ${totalPages}…`,
        })
        await yieldToRenderer()
      }

      if (runId !== runIdRef.current) throw new ExtractionCancelled()

      const elapsedMs = performance.now() - startedAt
      const lowTextPages = pages.filter(
        (page) => page.charCount < LOW_TEXT_THRESHOLD,
      ).length
      const lowTextShare = totalPages > 0 ? lowTextPages / totalPages : 0
      const elapsedSeconds = Math.max(elapsedMs / 1000, 0.001)

      const nextReport: ExtractionReport = {
        fileName: file.name,
        fileSizeBytes: file.size,
        totalPages,
        elapsedMs,
        pagesPerSecond: totalPages / elapsedSeconds,
        pages,
        lowTextPages,
        lowTextShare,
        probablyScanned: lowTextShare > SCANNED_SHARE_THRESHOLD,
      }

      setReport(nextReport)
      setSelectedPage(getPreviewPageNumbers(totalPages)[0] ?? 1)
      setActiveFile(null)
      setProgress({ current: totalPages, total: totalPages, label: 'Concluído' })
      setPhase('done')
    } catch (caught) {
      if (runId !== runIdRef.current || caught instanceof ExtractionCancelled) {
        return
      }
      setError(describeError(caught))
      setActiveFile(null)
      setProgress({ current: 0, total: 0, label: '' })
      setPhase('error')
    } finally {
      if (loadingTaskRef.current === loadingTask) {
        loadingTaskRef.current = null
      }
      if (loadingTask) {
        try {
          await loadingTask.destroy()
        } catch {
          // O worker já pode ter sido encerrado pelo cancelamento.
        }
      }
    }
  }

  function handleSelectedFile(file: File): void {
    if (isWorking) return

    if (!isPdfFile(file)) {
      setReport(null)
      setSelectedPage(null)
      setError({
        title: 'Formato não suportado',
        message:
          'Selecione um arquivo com extensão .pdf. O Spike 7.3 analisa apenas PDFs.',
      })
      setPhase('error')
      return
    }

    void extractPdf(file)
  }

  function handleInputChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file) handleSelectedFile(file)
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    if (!isWorking) setIsDragging(true)
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
      return
    }
    setIsDragging(false)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault()
    setIsDragging(false)
    if (isWorking) return

    const file = event.dataTransfer.files?.[0]
    if (file) handleSelectedFile(file)
  }

  function handleCancel(): void {
    runIdRef.current += 1
    const task = loadingTaskRef.current
    loadingTaskRef.current = null
    if (task) void task.destroy().catch(() => undefined)

    setActiveFile(null)
    setProgress({ current: 0, total: 0, label: '' })
    setPhase('idle')
  }

  const progressWidth =
    progress.total > 0 ? (progress.current / progress.total) * 100 : 0
  const selectedLineCount = selectedPageData
    ? selectedPageData.text.length === 0
      ? 0
      : selectedPageData.text.split('\n').length
    : 0

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">
            LF
          </span>
          <div>
            <p className="brand__name">LexFlow</p>
            <p className="brand__context">Diagnóstico de ingestão</p>
          </div>
        </div>
        <span className="spike-badge">Spike 7.3</span>
      </header>

      <main>
        <section className="hero">
          <p className="eyebrow">Validação técnica · Sprint 0</p>
          <h1>Extração de PDFs jurídicos no navegador</h1>
          <p className="hero__lead">
            Selecione um PDF real para medir a extração página a página com
            PDF.js. O arquivo permanece no seu dispositivo — nada é enviado para
            servidores.
          </p>
        </section>

        <section
          className={[
            'dropzone',
            isDragging ? 'dropzone--active' : '',
            isWorking ? 'dropzone--busy' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onDragEnter={handleDragOver}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <span className="dropzone__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
              <path d="M14 3v5h5" />
              <path d="M12 12v5m0 0-2.2-2.2M12 17l2.2-2.2" />
            </svg>
          </span>

          <h2>
            {report ? 'Testar outro PDF' : 'Selecione um PDF do computador'}
          </h2>
          <p>
            Acórdão, capítulo em duas colunas, lei, livro extenso ou PDF
            escaneado.
          </p>

          <div className="dropzone__actions">
            <button
              type="button"
              className="button button--primary"
              onClick={() => inputRef.current?.click()}
              disabled={isWorking}
            >
              Selecionar PDF
            </button>
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={handleInputChange}
              disabled={isWorking}
              className="visually-hidden"
              aria-label="Selecionar arquivo PDF"
            />
          </div>

          <p className="dropzone__hint">ou arraste e solte o arquivo aqui</p>
        </section>

        {isWorking && (
          <section className="progress-card" aria-live="polite">
            <div className="progress-card__head">
              <div className="progress-card__file">
                <p className="eyebrow">Extraindo</p>
                <h2 title={activeFile?.name}>{activeFile?.name}</h2>
                <p>{activeFile ? formatMegabytes(activeFile.size) : ''}</p>
              </div>
              <button
                type="button"
                className="button button--ghost"
                onClick={handleCancel}
              >
                Cancelar
              </button>
            </div>

            <div
              className={[
                'progress',
                progress.total === 0 ? 'progress--indeterminate' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={progress.total || undefined}
              aria-valuenow={progress.total > 0 ? progress.current : undefined}
              aria-label="Progresso da extração"
            >
              <div
                className="progress__bar"
                style={
                  progress.total > 0 ? { width: `${progressWidth}%` } : undefined
                }
              />
            </div>

            <div className="progress-card__meta">
              <span>{progress.label}</span>
              {progress.total > 0 && (
                <span>
                  {progress.current.toLocaleString('pt-BR')} /{' '}
                  {progress.total.toLocaleString('pt-BR')} páginas
                </span>
              )}
            </div>
          </section>
        )}

        {phase === 'error' && error && (
          <section className="alert alert--error" role="alert">
            <span className="alert__icon" aria-hidden="true">
              !
            </span>
            <div>
              <h2>{error.title}</h2>
              <p>{error.message}</p>
              {error.detail && (
                <details className="alert__details">
                  <summary>Detalhe técnico</summary>
                  <code>{error.detail}</code>
                </details>
              )}
            </div>
          </section>
        )}

        {phase === 'done' && report && (
          <div className="results">
            <div className="results__head">
              <h2>Resultado da extração</h2>
              <span
                className={
                  report.probablyScanned ? 'pill pill--warning' : 'pill pill--ok'
                }
              >
                {report.probablyScanned ? 'Requer OCR' : 'PDF nativo'}
              </span>
            </div>

            <section className="metrics" aria-label="Resumo da extração">
              <article className="metric">
                <span className="metric__label">Arquivo</span>
                <span
                  className="metric__value metric__value--file"
                  title={report.fileName}
                >
                  {report.fileName}
                </span>
              </article>
              <article className="metric">
                <span className="metric__label">Tamanho</span>
                <span className="metric__value">
                  {formatMegabytes(report.fileSizeBytes)}
                </span>
              </article>
              <article className="metric">
                <span className="metric__label">Páginas</span>
                <span className="metric__value">
                  {report.totalPages.toLocaleString('pt-BR')}
                </span>
              </article>
              <article className="metric">
                <span className="metric__label">Tempo total</span>
                <span className="metric__value">
                  {formatSeconds(report.elapsedMs)}
                </span>
              </article>
              <article className="metric">
                <span className="metric__label">Velocidade média</span>
                <span className="metric__value">
                  {formatRate(report.pagesPerSecond)} páginas/s
                </span>
              </article>
            </section>

            {report.probablyScanned ? (
              <section className="alert alert--warning" role="alert">
                <span className="alert__icon" aria-hidden="true">
                  !
                </span>
                <div>
                  <h2>Possível PDF escaneado — precisa de OCR</h2>
                  <p>
                    {report.lowTextPages.toLocaleString('pt-BR')} de{' '}
                    {report.totalPages.toLocaleString('pt-BR')} páginas (
                    {formatPercent(report.lowTextShare)}) têm menos de{' '}
                    {LOW_TEXT_THRESHOLD} caracteres extraídos. O texto nativo é
                    insuficiente: este arquivo deve entrar na futura fila de OCR
                    antes da indexação.
                  </p>
                </div>
              </section>
            ) : (
              <section className="alert alert--success">
                <span className="alert__icon" aria-hidden="true">
                  ✓
                </span>
                <div>
                  <h2>Texto nativo extraído</h2>
                  <p>
                    {formatPercent(1 - report.lowTextShare)} das páginas têm
                    conteúdo textual suficiente. Confira a amostra abaixo para
                    validar quebras de linha, colunas e cabeçalhos.
                  </p>
                </div>
              </section>
            )}

            <section className="preview-card">
              <div className="preview-card__head">
                <div>
                  <h2>Amostra de texto extraído</h2>
                  <p>
                    Primeiras {PREVIEW_FIRST_COUNT} e últimas {PREVIEW_LAST_COUNT}{' '}
                    páginas, com quebras de linha preservadas.
                  </p>
                </div>
              </div>

              <div className="page-tabs" role="tablist" aria-label="Páginas da amostra">
                {previewPages.map((pageNumber) => (
                  <button
                    key={pageNumber}
                    type="button"
                    role="tab"
                    aria-selected={selectedPage === pageNumber}
                    aria-controls={PAGE_PANEL_ID}
                    className="page-tab"
                    onClick={() => setSelectedPage(pageNumber)}
                  >
                    p. {pageNumber.toLocaleString('pt-BR')}
                  </button>
                ))}
              </div>

              <div
                className="preview-panel"
                id={PAGE_PANEL_ID}
                role="tabpanel"
                aria-label={
                  selectedPageData
                    ? `Texto da página ${selectedPageData.pageNumber}`
                    : 'Texto extraído'
                }
              >
                {selectedPageData ? (
                  <>
                    <div className="preview-panel__head">
                      <h3>Página {selectedPageData.pageNumber.toLocaleString('pt-BR')}</h3>
                      <p className="preview-panel__meta">
                        {selectedPageData.charCount.toLocaleString('pt-BR')}{' '}
                        caracteres · {selectedLineCount.toLocaleString('pt-BR')}{' '}
                        linhas
                      </p>
                    </div>
                    {selectedPageData.text ? (
                      <pre className="preview-text">{selectedPageData.text}</pre>
                    ) : (
                      <p className="preview-empty">
                        Nenhum texto extraído nesta página.
                      </p>
                    )}
                  </>
                ) : (
                  <p className="preview-empty">
                    Selecione uma página para inspecionar o texto.
                  </p>
                )}
              </div>
            </section>
          </div>
        )}

        <aside className="spike-note">
          <strong>Critérios do Spike 7.3.</strong> Testar com 5 PDFs reais:
          acórdão nativo, capítulo em duas colunas com notas de rodapé, lei, livro
          com mais de 300 páginas e um escaneado. A aprovação exige nenhuma perda
          de texto nos nativos, notas de rodapé identificáveis e livro grande
          processado sem travar a interface.
        </aside>
      </main>
    </div>
  )
}

export default App
