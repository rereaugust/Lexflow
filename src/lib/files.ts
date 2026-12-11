import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { api } from './supabase'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export async function extractPdf(file: File) {
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  try {
    const pdf = await task.promise
    const pages: string[] = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const { items } = await page.getTextContent()
      pages.push(items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join(''))
      page.cleanup()
    }
    const text = pages.join('\n\n').replace(/\u0000/g, '').trim()
    // Heurística: menos de 100 caracteres por página indica digitalização.
    return { text, pageCount: pdf.numPages, scanned: text.length / pdf.numPages < 100 }
  } finally {
    await task.destroy()
  }
}

// /api/r2-presign recebe { filename, contentType } e devolve { uploadUrl, key }.
export async function uploadToR2(file: File, notebookId: string): Promise<string> {
  const r = await api<{ uploadUrl?: string; url?: string; key?: string }>('/api/r2-presign', {
    filename: file.name, contentType: 'application/pdf', size: file.size, notebookId,
  })
  const url = r.uploadUrl ?? r.url
  if (!url || !r.key) throw new Error('/api/r2-presign não devolveu uploadUrl e key.')
  const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: file })
  if (!put.ok) throw new Error(`Upload ao R2 falhou (HTTP ${put.status}).`)
  return r.key
}

export async function compressImage(file: File): Promise<string> {
  const img = await createImageBitmap(file)
  const scale = Math.min(1, 2000 / Math.max(img.width, img.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(img.width * scale)
  canvas.height = Math.round(img.height * scale)
  canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
  img.close()
  return canvas.toDataURL('image/jpeg', 0.82)
}
