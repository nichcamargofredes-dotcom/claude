import { useState } from 'react'
import { ChevronRight, FolderPlus, PanelLeft, Pencil, Search, RefreshCw, Settings2, SquarePen, Wallet } from 'lucide-react'
import type { ConversationSummary, Project } from '@shared/types'
import { nexus } from '../api'
import { attempt, useUI } from '../state'
import { AIGroups, ImportedHits, useMore } from './AIGroups'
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

/** Tudo o que foi feito no NEXUS: projetos e conversas, com o que foi mexido por último no topo. */
function NexusGroup() {
  const { conversations, projects } = useUI((s) => s.app!)
  const [open, setOpen] = useState(true)
  const byProject = new Map(projects.map((p) => [p.id, conversations.filter((c) => c.projectId === p.id)]))
  const touched = (p: Project) => Math.max(p.createdAt, ...byProject.get(p.id)!.map((c) => c.updatedAt))
  const folders = useMore([...projects].sort((a, b) => touched(b) - touched(a)))
  const recent = useMore([...conversations].sort((a, b) => b.updatedAt - a.updatedAt), 8)
  return <section aria-label="Feito no Nexus" className="nexus-group">
    <div className="row"><button className="item ai-item" aria-expanded={open} onClick={() => setOpen(!open)}><span className="mini-ball"><Mark size={13} /></span><span className="grow">Nexus</span><ChevronRight className="tw" /></button>
      <button className="icon small" aria-label="Novo projeto" title="Novo projeto" onClick={() => useUI.getState().show({ kind: 'project', id: null })}><FolderPlus /></button></div>
    {open && <div className="nest">
      <h2>Projetos</h2>
      {folders.shown.map((p) => <ProjectGroup key={p.id} p={p} items={byProject.get(p.id)!} />)}{folders.more}
      {!projects.length && <small>Nenhum projeto ainda</small>}
      <h2>Recentes</h2>
      {recent.shown.map((c) => <Item c={c} key={c.id} />)}{recent.more}
      {!conversations.length && <small>Nenhuma conversa ainda</small>}
    </div>}
  </section>
}

export function Sidebar({ onHide }: { onHide(): void }) {
  const { conversations, vault, update } = useUI((s) => s.app!)
  const { show, fresh } = useUI.getState()
  const [q, setQ] = useState('')
  const found = conversations.filter((c) => !q || norm(c.title).includes(norm(q)))
  const status = !vault.path ? 'Conectar ao Obsidian' : vault.error ? 'Obsidian: verificar' : vault.pending ? 'Salvando no Obsidian' : vault.indexing ? 'Lendo o Vault' : vault.name

  return (
    <nav className="side" aria-label="Conversas e projetos">
      <div className="brand"><Mark /><b>NEXUS</b><button className="icon" aria-label="Recolher barra lateral" onClick={onHide}><PanelLeft /></button></div>
      <button className="item new" onClick={() => void fresh()}><SquarePen />Nova conversa</button>
      <label className="find"><Search /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar conversas" aria-label="Buscar conversas" /></label>
      <div className="scroller">
        {!q && <><NexusGroup /><AIGroups /></>}
        {q && found.map((c) => <Item c={c} key={c.id} />)}
        {q && <ImportedHits q={norm(q)} none={!found.length} />}
      </div>
      {update && <button className="update" onClick={() => void attempt(() => nexus.installUpdate())}><RefreshCw /><span>Versão {update.version} pronta<small>Reiniciar e atualizar</small></span></button>}
      <footer>
        <button className="item" title={vault.error ?? vault.path ?? ''} onClick={() => show({ kind: 'settings', tab: 'obsidian' })}>
          <i className={`dot ${vault.error ? 'warn' : vault.connected ? 'ok' : ''}`} />{status}</button>
        <button className="icon" aria-label="Gastos" title="Gastos" onClick={() => show({ kind: 'settings', tab: 'gastos' })}><Wallet /></button>
        <button className="icon" aria-label="Configurações" title="Configurações" onClick={() => show({ kind: 'settings', tab: 'ias' })}><Settings2 /></button>
      </footer>
    </nav>
  )
}
