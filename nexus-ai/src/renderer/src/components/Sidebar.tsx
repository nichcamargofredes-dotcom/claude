import { useState } from 'react'
import { ChevronRight, FolderPlus, PanelLeft, Pencil, Search, Settings2, SquarePen } from 'lucide-react'
import type { ConversationSummary, Project } from '@shared/types'
import { useUI } from '../state'
import { AIGroups, ImportedHits } from './AIGroups'
import { Mark } from './ui'

const Item = ({ c }: { c: ConversationSummary }) => {
  const current = useUI((s) => s.conv?.id === c.id)
  return <button className="item" aria-current={current || undefined} onClick={() => void useUI.getState().open(c.id)}>{c.title}</button>
}

function ProjectGroup({ p, items }: { p: Project; items: ConversationSummary[] }) {
  const active = useUI((s) => s.conv?.projectId === p.id)
  const [open, setOpen] = useState(active)
  const { fresh, show } = useUI.getState()
  return <div className="project">
    <div className="row"><button className="item" aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight className="tw" />{p.name}</button>
      <button className="icon small" aria-label={`Editar ${p.name}`} title="Editar projeto" onClick={() => show({ kind: 'project', id: p.id })}><Pencil /></button>
      <button className="icon small" aria-label={`Nova conversa em ${p.name}`} title="Nova conversa neste projeto" onClick={() => { setOpen(true); void fresh(p.id) }}><SquarePen /></button></div>
    {open && <div className="nest">{items.length ? items.map((c) => <Item c={c} key={c.id} />) : <small>Nenhuma conversa ainda</small>}</div>}
  </div>
}

export const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const DAY = 864e5
const group = (at: number) => { const start = new Date().setHours(0, 0, 0, 0); return at >= start ? 'Hoje' : at >= start - DAY ? 'Ontem' : at >= start - 7 * DAY ? 'Últimos 7 dias' : 'Anteriores' }

export function Sidebar({ onHide }: { onHide(): void }) {
  const { conversations, projects, vault } = useUI((s) => s.app!)
  const { show, fresh } = useUI.getState()
  const [q, setQ] = useState('')
  const found = conversations.filter((c) => !q || norm(c.title).includes(norm(q)))
  const known = new Set(projects.map((p) => p.id))
  const loose = q ? found : found.filter((c) => !c.projectId || !known.has(c.projectId))
  const status = !vault.path ? 'Conectar ao Obsidian' : vault.error ? 'Obsidian: verificar' : vault.pending ? 'Salvando no Obsidian' : vault.indexing ? 'Lendo o Vault' : vault.name

  return (
    <nav className="side" aria-label="Conversas e projetos">
      <div className="brand"><Mark /><b>NEXUS</b><button className="icon" aria-label="Recolher barra lateral" onClick={onHide}><PanelLeft /></button></div>
      <button className="item new" onClick={() => void fresh()}><SquarePen />Nova conversa</button>
      <label className="find"><Search /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar conversas" aria-label="Buscar conversas" /></label>
      <div className="scroller">
        {!q && <><AIGroups /><div className="row head"><h2>Projetos</h2><button className="icon small" aria-label="Novo projeto" title="Novo projeto" onClick={() => show({ kind: 'project', id: null })}><FolderPlus /></button></div>
          {projects.map((p) => <ProjectGroup key={p.id} p={p} items={conversations.filter((c) => c.projectId === p.id)} />)}</>}
        {loose.map((c, i) => <div key={c.id}>{!q && (i === 0 || group(loose[i - 1].updatedAt) !== group(c.updatedAt)) && <h2>{group(c.updatedAt)}</h2>}<Item c={c} /></div>)}
        {q && <ImportedHits q={norm(q)} none={!loose.length} />}
      </div>
      <footer>
        <button className="item" title={vault.error ?? vault.path ?? ''} onClick={() => show({ kind: 'settings', tab: 'obsidian' })}>
          <i className={`dot ${vault.error ? 'warn' : vault.connected ? 'ok' : ''}`} />{status}</button>
        <button className="icon" aria-label="Configurações" title="Configurações" onClick={() => show({ kind: 'settings', tab: 'ias' })}><Settings2 /></button>
      </footer>
    </nav>
  )
}
