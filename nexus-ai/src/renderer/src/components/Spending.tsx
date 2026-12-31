import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { Spend } from '@shared/types'
import { nexus } from '../api'
import { useUI } from '../state'
import { Dot } from './ui'

const usd = (n: number) => (n > 0 && n < 0.01 ? 'menos de US$ 0,01' : `US$ ${n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
const many = (n: number) => n.toLocaleString('pt-BR', { notation: 'compact', maximumFractionDigits: 1 })
const key = (d: Date) => d.toLocaleDateString('sv')
const sum = (l: Spend[]) => l.reduce((t, s) => t + s.cost, 0)
const DAYS = 30

export function SpendingPane() {
  const { spending, settings, catalog } = useUI((s) => s.app!)
  const [tip, setTip] = useState<number | null>(null)
  const now = new Date()
  const today = key(now)
  const month = today.slice(0, 7)
  const day = (k: string) => Object.values(spending[k] ?? {})
  const days = Array.from({ length: DAYS }, (_, i) => { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - DAYS + 1 + i); return { label: d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' }), total: sum(day(key(d))) } })
  const top = Math.max(...days.map((d) => d.total))

  const byAI = new Map<string, Spend>()
  for (const [k, ais] of Object.entries(spending)) if (k.startsWith(month)) for (const [id, s] of Object.entries(ais)) {
    const t = byAI.get(id) ?? { name: s.name, cost: 0, tokens: 0, images: 0, unpriced: false }
    byAI.set(id, { name: s.name, cost: t.cost + s.cost, tokens: t.tokens + s.tokens, images: t.images + s.images, unpriced: t.unpriced || s.unpriced })
  }
  const rows = [...byAI].sort((a, b) => b[1].cost - a[1].cost || b[1].tokens - a[1].tokens)
  const most = Math.max(...rows.map(([, s]) => s.cost), 0)
  const bills = catalog.filter((c) => c.billingUrl && settings.ais.some((a) => a.catalogId === c.id))

  return <>
    <div className="tiles">
      <div><span>Hoje</span><b>{usd(sum(day(today)))}</b></div>
      <div><span>{now.toLocaleDateString('pt-BR', { month: 'long' }).replace(/^./, (c) => c.toUpperCase())}</span><b>{usd(sum([...byAI.values()]))}</b></div>
    </div>
    {top > 0 && <><h3>Últimos 30 dias</h3>
      <div className="days" onMouseLeave={() => setTip(null)}>
        {days.map((d, i) => <div className="day" key={d.label} onMouseEnter={() => setTip(i)}><i style={{ height: d.total ? `max(3px, ${(d.total / top) * 100}%)` : 0 }} /></div>)}
        {tip !== null && <div className="daytip" style={{ left: `clamp(70px, ${((tip + 0.5) / DAYS) * 100}%, calc(100% - 70px))` }}><b>{usd(days[tip].total)}</b> {days[tip].label}</div>}
      </div>
      <div className="axis" aria-hidden><span>{days[0].label}</span><span>hoje</span></div>
      <table className="hidden"><caption>Gasto por dia</caption><tbody>{days.filter((d) => d.total).map((d) => <tr key={d.label}><th>{d.label}</th><td>{usd(d.total)}</td></tr>)}</tbody></table></>}
    <h3>Por IA neste mês</h3>
    {rows.length ? <ul className="spend">{rows.map(([id, s]) => { const ai = settings.ais.find((a) => a.id === id); return <li key={id}>
      <div><Dot ai={ai} /><span className="grow">{ai?.name ?? s.name}</span><b>{ai && catalog.find((c) => c.id === ai.catalogId)?.account && !s.cost ? 'incluído na sua conta' : s.unpriced && !s.cost ? 'sem preço definido' : `${usd(s.cost)}${s.unpriced ? ' ou mais' : ''}`}</b></div>
      <div className="track"><i style={{ width: most ? `${(s.cost / most) * 100}%` : 0 }} /></div>
      <small>{many(s.tokens)} tokens{s.images ? ` · ${s.images} ${s.images === 1 ? 'imagem' : 'imagens'}` : ''}</small>
    </li> })}</ul> : <p className="sub">Nenhum uso neste mês ainda.</p>}
    <p className="sub">É uma estimativa feita neste computador com os preços de cada IA, a partir da versão 0.4. O valor cobrado é o que aparece na página do provedor.</p>
    <div className="links">{bills.map((c) => <button key={c.id} className="text" onClick={() => void nexus.openExternal(c.billingUrl!)}><ExternalLink />Cobrança: {c.name}</button>)}</div>
  </>
}
