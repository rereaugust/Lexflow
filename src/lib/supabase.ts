/// <reference types="vite/client" />
import { createClient } from '@supabase/supabase-js'

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL as string,
  import.meta.env.VITE_SUPABASE_ANON_KEY as string,
)

export interface Law { id: string; title: string }
export interface Article {
  id: string; law_id: string; label: string; article_number: string
  full_text: string; hierarchy_path: string | string[] | null
}
export interface Notebook { id: string; title: string; is_sensitive?: boolean }
export interface Doc { id: string; title: string; extracted_text: string | null }
export interface Note { id: string; content: string }

export const message = (e: unknown): string =>
  e instanceof Error ? e.message : (e as { message?: string })?.message ?? 'Falha inesperada.'

export function check<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message)
  return r.data
}

export async function userId(): Promise<string> {
  const id = (await supabase.auth.getSession()).data.session?.user.id
  if (!id) throw new Error('Sessão expirada. Entre novamente.')
  return id
}

export async function addNote(notebookId: string, content: string, extra: { document_id?: string; citation_ref?: string } = {}): Promise<void> {
  check(await supabase.from('annotations').insert({ notebook_id: notebookId, author_id: await userId(), content, ...extra }))
}

export async function api<T>(url: string, body: unknown): Promise<T> {
  const token = (await supabase.auth.getSession()).data.session?.access_token
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token ?? ''}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null
  if (!res.ok || !data) throw new Error(data?.error ?? `Erro HTTP ${res.status} em ${url}`)
  return data
}
