import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, BookOpen, Brain, FileText, Hand, MoreHorizontal, Paperclip, Pause, Play, Plus, RotateCcw, Square, X } from 'lucide-react'
import type { Attachment, Conversation, Message, Run } from '@shared/types'
import { nexus } from '../api'
import { attempt, liveRun, tint, useAI, useUI } from '../state'
import { CopyButton, Markdown } from './Markdown'
import { RunCard } from './RunCard'
import { Dialog, Dot, Menu } from './ui'

const openNote = (p: string) => void attempt(() => nexus.openNote(p))

const Bubble = memo(function Bubble({ m, run, convId }: { m: Message; run?: Run; convId: string }) {
  const step = run?.direct ? run.steps[0] : undefined
  const ai = useAI(m.aiId ?? step?.aiId)
  const [sources, setSources] = useState(false)
  if (m.role === 'user') return (
    <article className="msg user">
      {!!m.attachments?.length && <div className="chips">{m.attachments.map((a, i) => <span className="chip" key={i}><FileText />{a.name}</span>)}</div>}
      <div className="body">{m.content}</div>
    </article>
  )
  const live = run && ['planning', 'running'].includes(run.status)
  const text = m.content || (step?.output ?? '')
  return (
    <article className="msg ai">
      {run && <RunCard run={run} convId={convId} />}
      {(text || run?.direct) && <>
        <h3 style={{ color: ai ? tint(ai) : undefined }}>{ai?.name ?? m.aiName ?? 'IA'}{step?.note && <small>{step.note}</small>}</h3>
        {text ? <Markdown text={text} /> : live && <p className="thinking">Pensando…</p>}
      </>}
      {run?.direct && run.reason && <p className={`reason ${run.status}`}>{run.reason}</p>}
      {!!m.files?.length && <div className="chips">{m.files.map((f) => <button className="chip" key={f.path} onClick={() => openNote(f.path)} title={f.path}><FileText />{f.name}</button>)}</div>}
      {m.memorized?.map((t, i) => <p className="memorized" key={i}><Brain />Guardado na memória: {t}</p>)}
      {!live && <footer>
        {run && ['stopped', 'limit', 'error'].includes(run.status) && <button className="text" onClick={() => void attempt(() => nexus.resume(convId, run.id))}>
          <RotateCcw />{run.status === 'limit' ? 'Continuar com novos limites' : run.status === 'error' ? 'Tentar de novo' : 'Continuar de onde parou'}</button>}
        {m.content && <CopyButton text={m.content} label="Copiar resposta" />}
        {m.content && <button className="icon small" aria-label="Guardar na memória" title="Guardar na memória do Obsidian" onClick={() => {
          const sel = window.getSelection()?.toString().trim()
          void attempt(() => nexus.remember(convId, sel || m.content), 'Guardado na memória do Vault.')
        }}><Brain /></button>}
        {!!m.memory?.length && <button className="text" aria-expanded={sources} onClick={() => setSources(!sources)}><BookOpen />{m.memory.length === 1 ? '1 nota consultada' : `${m.memory.length} notas consultadas`}</button>}
      </footer>}
      {sources && <div className="chips">{m.memory!.map((r) => <button className="chip" key={r.path} title={r.path} onClick={() => openNote(r.path)}>{r.title}</button>)}</div>}
    </article>
  )
})

/** Os fios das IAs ativas descem e se encontram no campo de mensagem. */
function Threads({ chosen }: { chosen: string[] | null }) {
  const ais = useUI((s) => s.app!.settings.ais).filter((a) => a.enabled)
  const list = ais.length ? ais : [{ id: 'x', hue: 214 }, { id: 'y', hue: 214 }]
  return (
    <svg className="threads" viewBox="0 0 800 260" preserveAspectRatio="none" aria-hidden>
      {list.map((a, i) => {
        const x = list.length === 1 ? 400 : 110 + (580 * i) / (list.length - 1)
        const lit = ais.length > 0 && (!chosen || chosen.includes(a.id))
        const d = `M${x} 0C${x} 130 400 110 400 260`
        return <g key={a.id} stroke={tint(a)} fill="none" vectorEffect="non-scaling-stroke" opacity={lit ? 1 : 0.18}>
          <path d={d} strokeOpacity=".09" strokeWidth="14" vectorEffect="non-scaling-stroke" />
          <path d={d} strokeOpacity=".55" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
          {lit && <path d={d} pathLength="100" className="spark" style={{ animationDelay: `${-i * 1.7}s` }} strokeWidth="2" vectorEffect="non-scaling-stroke" />}
        </g>
      })}
    </svg>
  )
}

function Composer({ conv }: { conv: Conversation }) {
  const { settings, vault } = useUI((s) => s.app!)
  const show = useUI((s) => s.show)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<Attachment[]>([])
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const run = liveRun(conv)
  const team = run && !run.direct
  const chosen = conv.participants

  useEffect(() => { box.current?.focus() }, [conv.id])
  useLayoutEffect(() => { const t = box.current; if (t) { t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 220)}px` } }, [text])

  const send = async () => {
    const t = text.trim()
    if (busy || (run && !team) || (!t && !files.length)) return
    setBusy(true)
    const ok = await attempt(() => (team ? nexus.guide(conv.id, t) : nexus.send(conv.id, t, files)))
    setBusy(false)
    if (ok) { setText(''); if (!team) setFiles([]) }
  }
  const attach = (get: () => Promise<Attachment[]>) => void attempt(async () => { const a = await get(); setFiles((f) => [...f, ...a]) })
  const toggle = (id: string) => {
    const next = !chosen ? [id] : chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]
    void attempt(() => nexus.updateConversation(conv.id, { participants: next.length ? next : null }))
  }

  return (
    <div className="composer" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = [...e.dataTransfer.files]; if (f.length && !run) attach(() => nexus.attachFiles(f)) }}>
      {files.length > 0 && <div className="chips">{files.map((f) => <span className="chip" key={f.id}><FileText />{f.name}<button aria-label={`Remover ${f.name}`} onClick={() => setFiles(files.filter((x) => x !== f))}><X /></button></span>)}</div>}
      <textarea ref={box} rows={1} value={text} aria-label="Mensagem" spellCheck
        placeholder={team ? 'Oriente as IAs durante a execução' : settings.ais.length ? 'Descreva o que você quer alcançar' : 'Adicione uma IA no botão + para começar'}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} />
      <div className="bar">
        {run ? <>
          {team && (run.status === 'paused'
            ? <button className="text" onClick={() => void attempt(() => nexus.resume(conv.id, run.id))}><Play />Retomar</button>
            : <button className="text" onClick={() => void attempt(() => nexus.pause(conv.id))}><Pause />Pausar</button>)}
          {team && run.steps.length > 0 && <button className="text" title="Interrompe as etapas em andamento e devolve o plano para você editar" onClick={() => void attempt(() => nexus.takeOver(conv.id))}><Hand />Assumir o controle</button>}
        </> : <>
          <button className="icon" aria-label="Anexar arquivos" title="Anexar arquivos" onClick={() => attach(() => nexus.pickAttachments())}><Paperclip /></button>
          <div className="ais" role="group" aria-label="IAs desta conversa">
            {settings.ais.filter((a) => a.enabled).map((a) => {
              const on = !chosen || chosen.includes(a.id)
              return <button key={a.id} className="aichip" aria-pressed={!!chosen?.includes(a.id)} data-on={on} style={{ '--c': tint(a) } as React.CSSProperties}
                title={chosen ? (on ? `Remover ${a.name}` : `Incluir ${a.name}`) : `Usar somente ${a.name}`} onClick={() => toggle(a.id)}><Dot ai={a} on={on} />{a.name}</button>
            })}
            <button className="icon" aria-label="Adicionar IA" title="Adicionar IA" onClick={() => show({ kind: 'settings', tab: 'ias', edit: 'new' })}><Plus /></button>
          </div>
        </>}
        <span className="grow" />
        {!run && <div className="modes" role="radiogroup" aria-label="Modo de funcionamento">
          {([['manual', 'Manual', 'As IAs propõem um plano e você acompanha'], ['auto', 'Automático', `As IAs trabalham e se revisam até concluir, com limite de US$ ${settings.limits.maxCostUSD.toFixed(2)}`]] as const).map(([m, label, hint]) =>
            <button key={m} role="radio" aria-checked={conv.mode === m} title={hint} onClick={() => void attempt(() => nexus.updateConversation(conv.id, { mode: m }))}>{label}</button>)}
        </div>}
        {run && <button className="round stop" aria-label="Interromper" title="Interromper" onClick={() => void attempt(() => nexus.stop(conv.id))}><Square /></button>}
        {(!run || team) && <button className="round" aria-label={team ? 'Enviar orientação' : 'Enviar'} disabled={busy || (!text.trim() && !files.length) || !settings.ais.length} onClick={() => void send()}><ArrowUp /></button>}
      </div>
      {!vault.connected && conv.messages.length === 0 && <button className="hint" onClick={() => show({ kind: 'settings', tab: 'obsidian' })}>Conecte seu Vault do Obsidian para guardar e reaproveitar o que for produzido aqui.</button>}
    </div>
  )
}

function DeleteDialog({ conv, onClose }: { conv: Conversation; onClose(): void }) {
  const [trash, setTrash] = useState(false)
  const connected = useUI((s) => s.app!.vault.connected)
  return <Dialog title="Excluir conversa" onClose={onClose} className="mini">
    <p>“{conv.title}” sai do histórico do NEXUS AI.</p>
    {conv.vaultPath && connected && <label className="check"><input type="checkbox" checked={trash} onChange={(e) => setTrash(e.target.checked)} />Mover também a nota do Obsidian para a Lixeira</label>}
    <div className="actions"><button className="quiet" onClick={onClose}>Cancelar</button>
      <button className="primary danger" onClick={() => void attempt(async () => { await nexus.deleteConversation(conv.id, trash); useUI.setState({ conv: null }); await useUI.getState().fresh(); onClose() })}>Excluir</button></div>
  </Dialog>
}

export function Chat() {
  const conv = useUI((s) => s.conv)
  const projects = useUI((s) => s.app!.projects)
  const list = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [away, setAway] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useLayoutEffect(() => { stick.current = true; setRenaming(false) }, [conv?.id])
  useLayoutEffect(() => { const l = list.current; if (l && stick.current) l.scrollTop = l.scrollHeight })
  if (!conv) return <main className="chat" />
  const empty = !conv.messages.length
  const project = projects.find((p) => p.id === conv.projectId)
  const toEnd = () => { const l = list.current; if (l) { stick.current = true; l.scrollTop = l.scrollHeight; setAway(false) } }

  return (
    <main className={`chat ${empty ? 'empty' : ''}`}>
      <header className="top">
        {!empty && (renaming
          ? <input autoFocus defaultValue={conv.title} aria-label="Título da conversa" onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = conv.title; e.currentTarget.blur() } }}
              onBlur={(e) => { setRenaming(false); const t = e.target.value.trim(); if (t && t !== conv.title) void attempt(() => nexus.updateConversation(conv.id, { title: t })) }} />
          : <h1 onDoubleClick={() => setRenaming(true)}>{project && <span>{project.name} / </span>}{conv.title}</h1>)}
        {!empty && <Menu label="Opções da conversa" button={<MoreHorizontal />} items={[
          ...(conv.vaultPath ? [{ text: 'Abrir no Obsidian', run: () => openNote(conv.vaultPath!) }] : []),
          { text: 'Renomear', run: () => setRenaming(true) },
          { text: 'Excluir', bad: true, run: () => setDeleting(true) }
        ]} />}
      </header>
      {empty ? <div className="hero"><Threads chosen={conv.participants} /><h1>{project ? project.name : 'Qual é o objetivo?'}</h1></div>
        : <div className="list" ref={list} onScroll={(e) => { const l = e.currentTarget; stick.current = l.scrollHeight - l.scrollTop - l.clientHeight < 60; setAway(!stick.current) }}>
          <div className="column">{conv.messages.map((m) => <Bubble key={m.id} m={m} run={m.runId ? conv.runs[m.runId] : undefined} convId={conv.id} />)}</div>
        </div>}
      <div className="dock">{away && !empty && <button className="round jump" aria-label="Ir para o fim" onClick={toEnd}><ArrowDown /></button>}<Composer key={conv.id} conv={conv} /></div>
      {deleting && <DeleteDialog conv={conv} onClose={() => setDeleting(false)} />}
    </main>
  )
}
