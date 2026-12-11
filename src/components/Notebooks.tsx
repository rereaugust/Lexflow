import { useState, type ChangeEvent } from 'react'
import { supabase, addNote, api, check, message, userId, type Doc, type Note, type Notebook } from '../lib/supabase'
import { compressImage, extractPdf, uploadToR2 } from '../lib/files'

interface Props {
  notebooks: Notebook[]; notebook: Notebook | null; docs: Doc[]; notes: Note[]
  select(id: string): void; reload(): Promise<void>
}
interface Summary { resumo: string; artigos_citados: string[]; tese_principal: string }

export default function Notebooks({ notebooks, notebook, docs, notes, select, reload }: Props) {
  const [name, setName] = useState('')
  const [draft, setDraft] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  async function run(label: string, task: () => Promise<string>) {
    setBusy(true)
    setStatus(label)
    try { const done = await task(); await reload(); setStatus(done) }
    catch (e) { setStatus(message(e)) }
    setBusy(false)
  }

  const create = () => run('Criando…', async () => {
    const row = check(await supabase.from('notebooks').insert({ title: name.trim(), owner_id: await userId() }).select().single()) as Notebook
    setName('')
    select(row.id)
    return 'Caderno criado.'
  })

  const pick = (e: ChangeEvent<HTMLInputElement>, task: (f: File, id: string) => Promise<string>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file && notebook) void run('Processando. Mantenha esta aba aberta…', () => task(file, notebook.id))
  }

  const sendPdf = async (file: File, notebookId: string) => {
    const uid = await userId()
    const readProfile = async () =>
      check(await supabase.from('profiles').select('used_bytes, quota_bytes').eq('id', uid).single()) as { used_bytes: number; quota_bytes: number }
    const before = await readProfile()
    if (before.used_bytes + file.size > before.quota_bytes) throw new Error('O arquivo excede a sua cota.')
    const pdf = await extractPdf(file)
    const key = await uploadToR2(file, notebookId)
    check(await supabase.from('documents').insert({
      notebook_id: notebookId, owner_id: uid, title: pdf.scanned ? `${file.name} (revisar)` : file.name, doc_type: 'pdf', r2_key: key,
      extracted_text: pdf.text, page_count: pdf.pageCount, size_bytes: file.size,
    }))
    const now = await readProfile()
    const updated = await supabase.from('profiles').update({ used_bytes: now.used_bytes + file.size }).eq('id', uid).select('id')
    if (updated.error || !updated.data.length) return 'PDF salvo, mas a cota não foi atualizada (verifique a policy de profiles).'
    return pdf.scanned ? 'PDF salvo. Parece digitalizado: revise o texto.' : 'PDF salvo.'
  }

  const ocr = async (file: File, notebookId: string) => {
    const r = await api<{ text: string }>('/api/gemini-spike', { mode: 'ocr', imageBase64: await compressImage(file), mimeType: 'image/jpeg' })
    check(await supabase.from('documents').insert({
      notebook_id: notebookId, owner_id: await userId(), doc_type: 'ocr', title: `OCR (revisar): ${file.name}`,
      extracted_text: r.text, page_count: 1, size_bytes: 0,
    }))
    return 'Transcrição salva. Revise antes de usar.'
  }

  const summarize = (d: Doc) => run('Gerando resumo…', async () => {
    const { json } = await api<{ json: Summary }>('/api/gemini-spike', { mode: 'json', text: d.extracted_text })
    await addNote(notebook!.id, `Resumo de IA (revisar): ${d.title}\n\n${json.resumo}\n\nTese principal: ${json.tese_principal}\n\nArtigos citados: ${json.artigos_citados.join('; ')}`, { document_id: d.id })
    const saved = await supabase.from('documents').update({ summary_json: json }).eq('id', d.id).select('id')
    if (saved.error || !saved.data.length) return 'Resumo salvo nas anotações, mas não no documento (verifique a policy de documents).'
    return (d.extracted_text?.length ?? 0) > 12000 ? 'Resumo salvo. Cobre só os primeiros 12 mil caracteres.' : 'Resumo salvo nas anotações.'
  })

  return (
    <section>
      <label>Caderno
        <select value={notebook?.id ?? ''} disabled={busy} onChange={(e) => select(e.target.value)}>
          <option value="">Selecione</option>
          {notebooks.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
        </select>
      </label>
      <label>Novo caderno<input value={name} onChange={(e) => setName(e.target.value)} /></label>
      <button disabled={busy || !name.trim()} onClick={() => void create()}>Criar caderno</button>
      <p role="status">{status}</p>
      {notebook && (
        <>
          <label>Enviar PDF<input type="file" accept="application/pdf" disabled={busy} onChange={(e) => pick(e, sendPdf)} /></label>
          {notebook.is_sensitive
            ? <p>Caderno sensível: o envio à IA está bloqueado.</p>
            : <label>Transcrever manuscrito ou foto<input type="file" accept="image/*" disabled={busy} onChange={(e) => pick(e, ocr)} /></label>}
          <h2>Acervo</h2>
          {!docs.length && <p>Nenhum documento. Envie um PDF ou uma foto.</p>}
          {docs.map((d) => (
            <article key={d.id}>
              <h3>{d.title}</h3>
              {d.title.includes('(revisar)') && <strong>Revisar</strong>}
              <details><summary>Ver texto</summary><p className="law">{d.extracted_text || 'Sem texto extraído.'}</p></details>
              <button className="ghost" disabled={busy || !d.extracted_text || notebook.is_sensitive} onClick={() => void summarize(d)}>Gerar Resumo Estruturado (IA)</button>
            </article>
          ))}
          <h2>Anotações</h2>
          <label>Nova anotação<textarea rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
          <button disabled={busy || !draft.trim()} onClick={() => void run('Salvando…', async () => { await addNote(notebook.id, draft.trim()); setDraft(''); return 'Anotação salva.' })}>Salvar anotação</button>
          {notes.map((n) => <article key={n.id}><p className="law">{n.content}</p></article>)}
        </>
      )}
    </section>
  )
}
