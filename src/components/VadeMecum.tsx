import { useEffect, useState } from 'react'
import { supabase, addNote, message, type Article, type Law, type Notebook } from '../lib/supabase'

const path = (a: Article) => (Array.isArray(a.hierarchy_path) ? a.hierarchy_path.join(' > ') : a.hierarchy_path ?? '')

export default function VadeMecum({ notebook }: { notebook: Notebook | null }) {
  const [laws, setLaws] = useState<Law[]>([])
  const [lawId, setLawId] = useState('')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Article[]>([])
  const [status, setStatus] = useState('')

  useEffect(() => {
    void supabase.from('laws').select('*').order('sort_order').then(({ data, error }) => {
      if (error) return setStatus(error.message)
      const list = data as Law[]
      setLaws(list)
      setLawId(list.find((l) => l.id === 'cf88')?.id ?? list[0]?.id ?? '')
    })
  }, [])

  useEffect(() => {
    const q = query.trim()
    setResults([])
    setStatus('')
    if (!q || !lawId) return
    let stale = false
    const timer = setTimeout(async () => {
      const num = q.match(/^(?:art\.?\s*)?(\d+(?:-[a-z])?)\s*[º°]?$/i)?.[1]?.toUpperCase()
      const base = supabase.from('law_articles').select('*').eq('law_id', lawId)
      const { data, error } = await (num
        ? base.eq('article_number', num)
        : base.ilike('full_text', `%${q.replace(/[\\%_]/g, '\\$&')}%`)
      ).limit(50)
      if (stale) return
      setResults((data ?? []) as Article[])
      setStatus(error?.message ?? (data?.length ? (data.length === 50 ? 'Mostrando os 50 primeiros. Refine a busca.' : '') : 'Nenhum artigo encontrado.'))
    }, 250)
    return () => { stale = true; clearTimeout(timer) }
  }, [query, lawId])

  async function act(a: Article, send: boolean) {
    const title = laws.find((l) => l.id === a.law_id)?.title ?? a.law_id
    const citation = `"${a.full_text}" (${title}, ${a.label})`
    try {
      if (send && notebook) await addNote(notebook.id, citation, { citation_ref: `${title}, ${a.label}` })
      else await navigator.clipboard.writeText(citation)
      setStatus(send ? `${a.label} enviado para ${notebook?.title}.` : `Citação do ${a.label} copiada.`)
    } catch (e) { setStatus(message(e)) }
  }

  return (
    <section>
      <label>Lei<select value={lawId} onChange={(e) => setLawId(e.target.value)}>{laws.map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}</select></label>
      <label>Artigo ou palavra<input type="search" placeholder="150 ou anterioridade" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      {!notebook && <p>Para enviar artigos, selecione um caderno na aba Cadernos.</p>}
      <p role="status">{status}</p>
      {results.map((a) => (
        <article key={a.id}>
          <small>{path(a)}</small>
          <h3>{a.label}</h3>
          <p className="law">{a.full_text}</p>
          <button className="ghost" onClick={() => void act(a, false)}>Copiar Citação</button>
          <button className="ghost" disabled={!notebook} onClick={() => void act(a, true)}>Enviar para Caderno</button>
        </article>
      ))}
    </section>
  )
}
