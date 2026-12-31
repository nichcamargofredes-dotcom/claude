import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Download, ExternalLink, Folder } from 'lucide-react'
import type { AIView, ImportSource } from '@shared/types'
import { importedId } from '@shared/types'
import { nexus } from '../api'
import { attempt, tint, useUI } from '../state'
import { norm } from './Sidebar'
import { Glyph } from './Stage'
import { Dialog, Mark } from './ui'

const sourceOf = (a: AIView): ImportSource | null => (a.catalogId === 'openai' || a.catalogId === 'anthropic' ? a.catalogId : null)
const openChat = (s: ImportSource, id: string, ai: string) => void attempt(async () => useUI.getState().open(await nexus.openImported(s, id, ai)))
const PAGE = 5

function useMore<T>(items: T[]) {
  const [n, setN] = useState(PAGE)
  const left = items.length - n
  return { shown: items.slice(0, n), more: left > 0 && <button className="item more-items" onClick={() => setN(n + (n < 20 ? 10 : 30))}>Mostrar mais ({left})</button> }
}

function AIGroup({ ai }: { ai: AIView }) {
  const { conversations, imports, projects } = useUI((s) => s.app!)
  const current = useUI((s) => s.conv?.id)
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const source = sourceOf(ai)
  const brought = source ? imports[source] : undefined
  const have = new Set(conversations.map((c) => c.id))
  const chats = [
    ...conversations.filter((c) => c.ais?.includes(ai.id)).map((c) => ({ id: c.id, title: c.title, at: c.updatedAt, go: () => void useUI.getState().open(c.id) })),
    ...(source && brought ? brought.chats.filter((c) => !have.has(importedId(source, c.id))).map((c) => ({ id: importedId(source, c.id), title: c.title, at: c.updatedAt, go: () => openChat(source, c.id, ai.id) })) : [])
  ].sort((a, b) => b.at - a.at)
  const list = useMore(chats)
  const folders = useMore(brought?.projects ?? [])
  const bring = (id: string) => void attempt(async () => {
    const existed = projects.some((p) => p.id === importedId(source!, id))
    const pid = await nexus.bringProject(source!, id)
    await useUI.getState().fresh(pid)
    if (!existed) useUI.getState().say('Projeto trazido com as instruções e os documentos.')
  })
  return <div className="ai-group" style={{ '--c': tint(ai) } as React.CSSProperties}>
    <button className="item ai-item" aria-expanded={open} onClick={() => setOpen(!open)}><span className="mini-ball"><Glyph id={ai.catalogId} /></span><span className="grow">{ai.name}</span><ChevronRight className="tw" /></button>
    {open && <div className="nest">
      {folders.shown.map((p) => <button className="item" key={p.id} title="Continuar este projeto no NEXUS" onClick={() => bring(p.id)}><Folder className="fold" />{p.name}</button>)}{folders.more}
      {list.shown.map((c) => <button className="item" key={c.id} aria-current={current === c.id || undefined} onClick={c.go}>{c.title}</button>)}{list.more}
      {!chats.length && !brought && <small>Nenhuma conversa no NEXUS ainda</small>}
      {source && <button className="item bring" onClick={() => setAsking(true)}><Download className="fold" />{brought ? 'Atualizar conversas' : `Trazer do ${source === 'openai' ? 'ChatGPT' : 'Claude'}`}</button>}
    </div>}
    {asking && source && createPortal(<ImportDialog source={source} onClose={() => setAsking(false)} />, document.body)}
  </div>
}

export function AIGroups() {
  const ais = useUI((s) => s.app!.settings.ais).filter((a) => a.enabled)
  if (!ais.length) return null
  return <section aria-label="Conversas por IA"><h2 className="with-mark"><Mark size={14} />Nexus</h2>{ais.map((a) => <AIGroup key={a.id} ai={a} />)}</section>
}

/** A busca da barra lateral também alcança o que foi trazido e ainda não foi aberto. */
export function ImportedHits({ q, none }: { q: string; none: boolean }) {
  const { settings, imports, conversations } = useUI((s) => s.app!)
  const have = new Set(conversations.map((c) => c.id))
  const hits = (['openai', 'anthropic'] as const).flatMap((s) => {
    const ai = settings.ais.find((a) => a.enabled && a.catalogId === s)
    return ai ? (imports[s]?.chats ?? []).filter((c) => norm(c.title).includes(q) && !have.has(importedId(s, c.id))).slice(0, 30).map((c) => ({ ...c, s, ai })) : []
  })
  if (!hits.length) return none ? <small>Nada encontrado</small> : null
  return <><h2>Trazidas de fora</h2>{hits.map((c) => <button className="item" key={c.s + c.id} onClick={() => openChat(c.s, c.id, c.ai.id)}>{c.title}</button>)}</>
}

const HOW: Record<ImportSource, { name: string; url: string; steps: string[] }> = {
  anthropic: { name: 'Claude', url: 'https://claude.ai/settings/data-privacy-controls', steps: ['Abra as configurações de privacidade do Claude.', 'Clique em exportar dados e confirme.', 'Baixe o .zip pelo link que chega no seu e-mail.'] },
  openai: { name: 'ChatGPT', url: 'https://chatgpt.com/#settings/DataControls', steps: ['Abra os controles de dados do ChatGPT.', 'Clique em exportar dados e confirme.', 'Baixe o .zip pelo link que chega no seu e-mail.'] }
}

function ImportDialog({ source, onClose }: { source: ImportSource; onClose(): void }) {
  const has = useUI((s) => !!s.app!.imports[source])
  const [busy, setBusy] = useState(false)
  const how = HOW[source]
  const choose = () => { setBusy(true); void attempt(async () => {
    const r = await nexus.importChats()
    if (r) { useUI.getState().say(`Trazido do ${HOW[r.source].name}: ${r.chats} ${r.chats === 1 ? 'conversa' : 'conversas'}${r.projects ? ` e ${r.projects} ${r.projects === 1 ? 'projeto' : 'projetos'}` : ''}.`); onClose() }
  }).finally(() => setBusy(false)) }
  return <Dialog title={`Trazer conversas do ${how.name}`} className="mini" onClose={onClose}>
    <p>O {how.name} não deixa outros programas abrirem sua conta. O caminho oficial é o arquivo de exportação:</p>
    <ol className="how">{how.steps.map((s) => <li key={s}>{s}</li>)}</ol>
    <button className="text" onClick={() => void nexus.openExternal(how.url)}><ExternalLink />Abrir o {how.name}</button>
    <p className="sub">As conversas ficam neste computador. Uma conversa só vai para o Obsidian quando você a continua. O que você escrever aqui não aparece no {how.name}.</p>
    <div className="actions">{has && <button className="quiet bad" onClick={() => void attempt(() => nexus.removeImport(source), 'Lista removida.').then((ok) => ok && onClose())}>Remover a lista</button>}<span className="grow" />
      <button className="primary" disabled={busy} onClick={choose}>{busy ? 'Lendo…' : 'Escolher o arquivo'}</button></div>
  </Dialog>
}
