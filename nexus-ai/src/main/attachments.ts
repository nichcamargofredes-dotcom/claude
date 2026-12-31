import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Attachment } from '@shared/types'
import type { Part } from './ai/types'
import { uid } from './engine/engine'
import type { Store } from './store'

const IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }
const MB = 1024 * 1024
const MAX = { text: 400_000, image: 5 * MB, pdf: 20 * MB }

const looksText = (b: Buffer) => !b.subarray(0, 8000).includes(0)
export const readText = (b: Buffer) => b.toString('utf8').replace(/^\ufeff/, '')

export async function importAttachment(store: Store, file: string): Promise<Attachment> {
  const name = path.basename(file)
  const st = await fs.stat(file)
  if (!st.isFile()) throw new Error(`“${name}” não é um arquivo.`)
  if (st.size > MAX.pdf) throw new Error(`“${name}” é grande demais (máximo de 20 MB).`)
  const ext = path.extname(name).toLowerCase()
  const data = await fs.readFile(file)
  const kind = IMAGES[ext] ? 'image' : ext === '.pdf' ? 'pdf' : 'text'
  if (kind === 'text' && !looksText(data)) throw new Error(`“${name}” não é um formato aceito. Use texto, código, CSV, PDF ou imagem.`)
  if (data.length > MAX[kind]) throw new Error(`“${name}” passa do limite de ${kind === 'text' ? '400 KB para texto' : '5 MB para imagens'}.`)
  const a: Attachment = { id: uid(), name, kind, mime: IMAGES[ext] ?? (kind === 'pdf' ? 'application/pdf' : 'text/plain'), size: data.length }
  await store.putBlob(a.id, data)
  return a
}

export async function loadAttachment(store: Store, a: Attachment): Promise<Part> {
  const data = await fs.readFile(store.blob(a.id)).catch(() => { throw new Error(`O anexo “${a.name}” não está mais disponível.`) })
  if (a.kind === 'image') return { type: 'image', mime: a.mime, data: data.toString('base64') }
  if (a.kind === 'pdf') return { type: 'pdf', name: a.name, data: data.toString('base64') }
  return { type: 'text', text: `<arquivo nome="${a.name}">\n${readText(data)}\n</arquivo>` }
}
