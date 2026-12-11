import { useState } from 'react'
import { downloadAbntDocx, downloadAbntPdf } from '../lib/abntExport'
import type { LawNode, ParsedLaw } from '../lib/lawParser'
import { message, type Note, type Notebook } from '../lib/supabase'

export default function ExportTab({ notebook, notes }: { notebook: Notebook | null; notes: Note[] }) {
  const [ids, setIds] = useState<string[]>([])
  const [status, setStatus] = useState('')
  const chosen = notes.filter((n) => ids.includes(n.id))

  async function download(fn: typeof downloadAbntPdf) {
    const root: LawNode[] = chosen.flatMap((n) => n.content.split(/\n+/).filter(Boolean).map((text, i): LawNode => (
      { id: `${n.id}-${i}`, kind: 'paragraph', label: '', number: null, heading: null, text, line: i, children: [] }
    )))
    const parsed: ParsedLaw = {
      title: notebook!.title, preamble: [], lineCount: root.length, root, articles: [], warnings: [],
      stats: { titles: 0, chapters: 0, sections: 0, subsections: 0, articles: 0, paragraphs: root.length, incisos: 0, alineas: 0, totalNodes: root.length },
    }
    setStatus('Gerando…')
    try {
      const file = await fn(parsed, { longQuote: chosen[0].content, reference: `Fonte: caderno ${notebook!.title}.` })
      setStatus(`${file} gerado.`)
    } catch (e) { setStatus(message(e)) }
  }

  if (!notebook) return <p>Selecione um caderno na aba Cadernos para exportar.</p>
  return (
    <section>
      <h2>Exportar de {notebook.title}</h2>
      {!notes.length && <p>Crie uma anotação ou gere um resumo primeiro.</p>}
      {notes.map((n) => (
        <label key={n.id} className="check">
          <input type="checkbox" checked={ids.includes(n.id)} onChange={() => setIds(ids.includes(n.id) ? ids.filter((i) => i !== n.id) : [...ids, n.id])} />
          <span>{n.content.slice(0, 160)}</span>
        </label>
      ))}
      <button disabled={!chosen.length} onClick={() => void download(downloadAbntDocx)}>Baixar .docx</button>
      <button disabled={!chosen.length} onClick={() => void download(downloadAbntPdf)}>Baixar .pdf</button>
      <p role="status">{status}</p>
    </section>
  )
}
