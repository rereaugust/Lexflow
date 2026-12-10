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

type TabId = 'parser' | 'export'
type CopyStatus = 'idle' | 'copied' | 'error'
type ExportPhase = 'idle' | 'docx' | 'pdf' | 'success' | 'error'

interface ParseSnapshot {
  parsed: ParsedLaw
  elapsedMs: number
}

interface ExportStatus {
  phase: ExportPhase
  message: string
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

function formatMilliseconds(value: number): string {
  return `${value.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ms`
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
        <span className="spike-badge">Spikes 7.9b · 7.4</span>
      </header>

      <main>
        <section className="hero">
          <p className="eyebrow">Validação técnica · Sprint 0</p>
          <h1>Da lei em texto puro ao documento ABNT</h1>
          <p className="hero__lead">
            Estruture a Constituição Federal em uma árvore JSON navegável por
            artigo e gere os mesmos dados em <strong>.docx</strong> editável ou{' '}
            <strong>.pdf</strong> compilado. Todo o processamento acontece no
            navegador.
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

        <aside className="spike-note">
          <strong>Critérios dos Spikes 7.9b e 7.4.</strong> O parser precisa ser
          determinístico, sem inferência por IA, e manter a hierarquia do texto
          legal. A exportação deve gerar arquivos válidos, com as regras básicas
          da ABNT, sem depender de servidor.
        </aside>
      </main>
    </div>
  )
}

export default App
