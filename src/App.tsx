import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import './App.css'
import { supabase, check, message, type Doc, type Note, type Notebook } from './lib/supabase'
import Login from './components/Login'
import VadeMecum from './components/VadeMecum'
import Notebooks from './components/Notebooks'
import ExportTab from './components/ExportTab'

const TABS = ['Vade Mecum', 'Cadernos', 'Exportar ABNT'] as const

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])
  if (session === undefined) return <p>Carregando…</p>
  return session ? <Workspace key={session.user.id} session={session} /> : <Login />
}

function Workspace({ session }: { session: Session }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Vade Mecum')
  const [notebooks, setNotebooks] = useState<Notebook[]>([])
  const [selected, setSelected] = useState('')
  const [content, setContent] = useState<{ id: string; docs: Doc[]; notes: Note[] }>({ id: '', docs: [], notes: [] })
  const [quota, setQuota] = useState({ used: 0, total: 500 * 1024 * 1024 })
  const [error, setError] = useState('')
  const uid = session.user.id

  const reload = useCallback(async () => {
    try {
      const profile = check(await supabase.from('profiles').select('used_bytes, quota_bytes').eq('id', uid).single()) as { used_bytes: number; quota_bytes: number }
      setQuota({ used: profile.used_bytes, total: profile.quota_bytes })
      setNotebooks(check(await supabase.from('notebooks').select('*').order('title')) as Notebook[])
      if (selected) {
        const docs = check(await supabase.from('documents').select('*').eq('notebook_id', selected).order('created_at')) as Doc[]
        const notes = check(await supabase.from('annotations').select('*').eq('notebook_id', selected).order('created_at')) as Note[]
        setContent({ id: selected, docs, notes })
      }
      setError('')
    } catch (e) { setError(message(e)) }
  }, [uid, selected])

  useEffect(() => { void reload() }, [reload, tab])

  const notebook = notebooks.find((n) => n.id === selected) ?? null
  const current = content.id === selected ? content : { docs: [], notes: [] }
  const mb = (b: number) => (b / 1048576).toFixed(1)

  return (
    <>
      <header>
        <strong>LexFlow</strong>
        <span>{session.user.email}</span>
        <button className="ghost" onClick={() => void supabase.auth.signOut()}>Sair</button>
        <label className="quota">{mb(quota.used)} de {mb(quota.total)} MB usados<progress value={quota.used} max={quota.total} /></label>
      </header>
      <nav>{TABS.map((t) => <button key={t} aria-current={t === tab ? 'page' : undefined} onClick={() => setTab(t)}>{t}</button>)}</nav>
      <main>
        {error && <p role="alert" className="error">{error}</p>}
        {tab === 'Vade Mecum' && <VadeMecum notebook={notebook} />}
        {/* Mantida montada para não perder o status de um envio em andamento. */}
        <div hidden={tab !== 'Cadernos'}>
          <Notebooks notebooks={notebooks} notebook={notebook} docs={current.docs} notes={current.notes} select={setSelected} reload={reload} />
        </div>
        {tab === 'Exportar ABNT' && <ExportTab key={selected} notebook={notebook} notes={current.notes} />}
      </main>
    </>
  )
}
