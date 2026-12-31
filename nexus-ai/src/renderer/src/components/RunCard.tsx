import { memo, useMemo, useState } from 'react'
import { AlertCircle, Check, ChevronDown, Loader, Minus, Play, Trash2 } from 'lucide-react'
import type { Run, Step } from '@shared/types'
import { nexus } from '../api'
import { LIVE, attempt, tint, useUI } from '../state'
import { Markdown } from './Markdown'
import { Stage } from './Stage'

const ROW = 54
const LANE = 18
const LABEL: Record<Run['status'], string> = {
  planning: 'Planejando', awaiting: 'Plano pronto', running: 'Em andamento', paused: 'Pausado', reviewing: 'Avaliando o resultado',
  done: 'Concluído', stopped: 'Interrompido', limit: 'Limite atingido', error: 'Não concluído'
}

/** Posição de cada etapa: linha = ordem, coluna = faixa entre etapas que rodam ao mesmo tempo. */
function layout(steps: Step[]) {
  const depth = new Map<string, number>()
  const of = (s: Step): number => {
    if (!depth.has(s.id)) depth.set(s.id, Math.max(0, ...s.dependsOn.map((d) => { const p = steps.find((x) => x.id === d); return p ? of(p) + 1 : 0 })))
    return depth.get(s.id)!
  }
  steps.forEach(of)
  const rows = [...steps].sort((a, b) => depth.get(a.id)! - depth.get(b.id)!)
  const used = new Map<number, number>()
  const at = new Map(rows.map((s, i) => { const d = depth.get(s.id)!; const lane = used.get(d) ?? 0; used.set(d, lane + 1); return [s.id, { x: 11 + lane * LANE, y: i * ROW + ROW / 2 }] }))
  return { rows, at, width: 22 + (Math.max(1, ...used.values()) - 1) * LANE }
}

const money = (r: Run) => `US$ ${(r.cost < 0.01 && r.cost > 0 ? r.cost.toFixed(4) : r.cost.toFixed(2)).replace('.', ',')}${r.costPartial ? '+' : ''}`

export const RunCard = memo(function RunCard({ run, convId }: { run: Run; convId: string }) {
  const ais = useUI((s) => s.app!.settings.ais)
  const [picked, setPicked] = useState<string | null>(null)
  const [draft, setDraft] = useState<Step[] | null>(null)
  const live = LIVE.includes(run.status)
  const awaiting = run.status === 'awaiting'
  const [folded, setFolded] = useState(!live && !awaiting)
  const steps = awaiting && draft ? draft : run.steps
  const { rows, at, width } = useMemo(() => layout(steps), [steps])
  const ai = (id: string) => ais.find((a) => a.id === id)

  if (run.direct) return null
  const running = run.steps.filter((s) => s.status === 'running')
  const focus = steps.find((s) => s.id === picked) ?? (live ? running[0] : undefined)
  const edit = (id: string, p: Partial<Step>) => setDraft(steps.map((s) => (s.id === id ? { ...s, ...p } : s)))
  const doneCount = run.steps.filter((s) => s.status === 'done').length

  return (
    <section className={`run ${run.status}`} aria-label="Colaboração entre as IAs">
      <button className="run-head" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
        {live && run.status !== 'paused' && <Loader className="spin" />}
        <b>{LABEL[run.status]}</b>
        <span>{run.steps.length > 0 && !awaiting && !live && `${doneCount} de ${run.steps.length} etapas`}{run.cycle > 1 && ` · revisão ${run.cycle - 1}`}</span>
        <span className="spend">{run.calls > 0 && money(run)}</span>
        <ChevronDown className="chev" />
      </button>

      {!folded && live && <><Stage run={run} />
        {run.steps.length > 0 && <div className="tally">{([['fila', 'na fila', ['pending']], ['ativo', run.status === 'paused' ? 'terminando' : 'trabalhando', ['running']], ['feito', 'entregues', ['done']]] as const).map(([k, label, st]) =>
          <span key={k} className={k}><b>{run.steps.filter((s) => (st as readonly string[]).includes(s.status)).length}</b>{label}</span>)}</div>}</>}
      {!folded && steps.length > 0 && <>
        <div className="steps" style={{ paddingLeft: width + 8 }}>
          <svg width={width} height={rows.length * ROW} aria-hidden>
            {rows.flatMap((s) => s.dependsOn.map((d) => {
              const a = at.get(d), b = at.get(s.id)!
              if (!a) return null
              const lit = steps.find((x) => x.id === d)?.status === 'done'
              const mid = b.y - ROW / 2
              return <path key={d + s.id} d={`M${a.x} ${a.y}V${mid - 6}C${a.x} ${mid + 8} ${b.x} ${mid - 4} ${b.x} ${b.y}`} fill="none" strokeWidth="1.5"
                stroke={lit ? tint(ai(steps.find((x) => x.id === d)!.aiId)) : 'var(--line2)'} strokeOpacity={lit ? 0.6 : 1} className={s.status === 'running' ? 'flow' : ''} />
            }))}
            {rows.map((s) => { const p = at.get(s.id)!; const c = tint(ai(s.aiId)); const on = s.status !== 'pending' && s.status !== 'skipped'
              return <g key={s.id}>{s.status === 'running' && <circle cx={p.x} cy={p.y} r="9" fill={c} opacity=".22" className="pulse" />}
                <circle cx={p.x} cy={p.y} r="4.5" fill={on ? c : 'var(--bg)'} stroke={on ? c : 'var(--faint)'} strokeWidth="1.5" /></g> })}
          </svg>
          {rows.map((s) => (
            <div key={s.id} className={`step ${s.status} ${focus?.id === s.id ? 'focus' : ''}`} style={{ height: ROW }}>
              <button onClick={() => setPicked(picked === s.id ? null : s.id)} title={s.instruction}>
                <span className="t">{s.title}<small>{(!awaiting || s.status === 'done') && <b style={{ color: tint(ai(s.aiId)) }}>{ai(s.aiId)?.name ?? 'IA removida'}</b>}{s.why}</small></span>
                {s.status === 'running' && <Loader className="spin" />}{s.status === 'done' && <Check />}{s.status === 'error' && <AlertCircle />}{s.status === 'skipped' && <Minus />}
              </button>
              {awaiting && s.status !== 'done' && <>
                <select aria-label={`IA da etapa ${s.title}`} value={s.aiId} onChange={(e) => edit(s.id, { aiId: e.target.value, why: 'Escolha sua.' })}>
                  {ais.filter((a) => a.enabled || a.id === s.aiId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                <button className="icon small" aria-label={`Remover a etapa ${s.title}`} onClick={() => setDraft(steps.filter((x) => x.id !== s.id))}><Trash2 /></button>
              </>}
            </div>
          ))}
        </div>

        {focus && <div className="detail">
          {awaiting && focus.status !== 'done'
            ? <textarea aria-label="Instrução da etapa" value={focus.instruction} rows={4} onChange={(e) => edit(focus.id, { instruction: e.target.value })} />
            : <>
              {(focus.note || focus.error) && <p className="note">{focus.error ?? focus.note}</p>}
              {focus.output ? <Markdown text={focus.output} /> : <p className="note">{focus.instruction}</p>}
            </>}
        </div>}

        {run.reviews.map((r) => <p className="review" key={r.cycle}>
          <b style={{ color: tint(ai(r.aiId)) }}>{ai(r.aiId)?.name ?? 'IA'}</b> {r.done ? 'aprovou o resultado' : 'pediu correções'}. {r.verdict}
          {r.issues.length > 0 && <span>{r.issues.join(' · ')}</span>}
        </p>)}
        {run.guidance.map((g, i) => <p className="review" key={i}><b>Você orientou:</b> {g}</p>)}
      </>}

      {run.reason && run.status !== 'done' && <p className={`reason ${run.status}`}>{run.reason}</p>}
      {awaiting && <div className="actions">
        <button className="quiet" onClick={() => void attempt(() => nexus.approve(convId, run.id, []))}>{doneCount ? 'Encerrar aqui' : 'Descartar'}</button>
        <button className="primary" disabled={!steps.length} onClick={() => void attempt(async () => { await nexus.approve(convId, run.id, steps); setDraft(null); setPicked(null) })}><Play />{doneCount ? 'Continuar' : 'Executar plano'}</button>
      </div>}
    </section>
  )
})
