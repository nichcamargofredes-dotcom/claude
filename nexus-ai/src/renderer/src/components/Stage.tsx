import { catalogOf } from '@shared/catalog'
import type { AIConfig, AIUsage, AIView, Run, Step } from '@shared/types'
import { tint, useUI } from '../state'

/** Sinal de cada IA: pétalas ou raios em quantidades diferentes, para reconhecer sem ler. */
const GLYPH: Record<string, [petals: number, width: number]> = { openai: [6, 7], anthropic: [10, 2.6], gemini: [4, 8], deepseek: [3, 9], mistral: [5, 6], xai: [4, 3], openrouter: [8, 4], ollama: [2, 9], custom: [7, 4] }
export const Glyph = ({ id }: { id: string }) => {
  const [n, w] = GLYPH[catalogOf(id).family ?? id] ?? GLYPH.custom
  return <svg viewBox="-20 -20 40 40" aria-hidden>{Array.from({ length: n }, (_, i) =>
    <ellipse key={i} cx="0" cy="-9" rx={w / 2} ry="7" transform={`rotate(${(360 / n) * i})`} fill={w > 5 ? 'none' : 'currentColor'} stroke="currentColor" strokeWidth={w > 5 ? 2 : 0} />)}</svg>
}

const CORE = { x: 50, y: 74 }
const place = (i: number, n: number) => {
  const a = ((n === 1 ? 90 : 162 - (144 * i) / (n - 1)) * Math.PI) / 180
  return { x: CORE.x + 37 * Math.cos(a), y: CORE.y - 50 * Math.sin(a) - (n === 2 ? 16 * (1 - i) : 0) }
}
const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')} mi` : n >= 1000 ? `${Math.round(n / 1000)} mil` : String(n))
export const usageText = (a: AIConfig, u: AIUsage) =>
  u.level === 'out' ? 'limite de hoje atingido' : u.level === 'blocked' ? 'no limite do provedor'
    : `${short(u.tokens)}${a.dailyTokens ? ` de ${short(a.dailyTokens)}` : ''} tokens hoje${u.images ? ` · ${u.images}${a.dailyImages ? ` de ${a.dailyImages}` : ''} imagens` : ''}`
const USE = { livre: 'uso livre', normal: 'pronta', poupar: 'poupando' }

/** As IAs em volta do núcleo. Tudo o que se move aqui corresponde a uma etapa real da execução. */
export function Stage({ run, chosen }: { run?: Run; chosen?: string[] | null }) {
  const all = useUI((s) => s.app!.settings.ais)
  const usage = useUI((s) => s.app!.usage)
  const list: AIView[] = all.filter((a) => (run ? run.participants.includes(a.id) || run.steps.some((s) => s.aiId === a.id) : a.enabled)).slice(0, 6)
  const thinking = run && ['planning', 'reviewing'].includes(run.status)
  const mine = (id: string): Step[] => run?.steps.filter((s) => s.aiId === id) ?? []
  return (
    <div className={`stage ${run ? 'live' : ''}`} aria-hidden>
      <svg className="beams" viewBox="0 0 100 100" preserveAspectRatio="none">
        {list.map((a, i) => {
          const p = place(i, list.length)
          const busy = mine(a.id).some((s) => s.status === 'running')
          const on = run ? busy : !chosen || chosen.includes(a.id)
          const d = `M${CORE.x} ${CORE.y}Q${(CORE.x + p.x) / 2} ${p.y + 4} ${p.x} ${p.y}`
          return <g key={a.id} fill="none" stroke={tint(a)}>
            <path d={d} strokeWidth="1.2" strokeOpacity={on ? 0.5 : 0.16} vectorEffect="non-scaling-stroke" />
            {on && <path d={d} pathLength="100" className="spark" strokeWidth="2.4" style={{ animationDuration: busy ? '1.8s' : '6s', animationDelay: `${-i * 1.7}s` }} vectorEffect="non-scaling-stroke" />}
          </g>
        })}
      </svg>
      <i className={`core ${thinking ? 'busy' : ''}`} style={{ left: `${CORE.x}%`, top: `${CORE.y}%` }} />
      {list.map((a, i) => {
        const p = place(i, list.length)
        const steps = mine(a.id)
        const busy = steps.some((s) => s.status === 'running')
        const on = run ? busy || steps.length > 0 : !chosen || chosen.includes(a.id)
        const shown = steps.slice(-7)
        const u = usage[a.id]
        const part = a.dailyTokens && u ? Math.min(100, (u.tokens / a.dailyTokens) * 100) : 0
        return <div key={a.id} className={`orb ${on ? '' : 'off'} ${busy ? 'busy' : ''}`} style={{ left: `${p.x}%`, top: `${p.y}%`, '--c': tint(a) } as React.CSSProperties}>
          <span className="ball"><Glyph id={a.catalogId} /></span>
          {a.dailyTokens && <svg className="quota" viewBox="0 0 80 80"><circle cx="40" cy="40" r="38" pathLength="100" strokeDasharray={`${part} 100`} /></svg>}
          {shown.map((s, k) => {
            const t = ((90 + (k - (shown.length - 1) / 2) * 30) * Math.PI) / 180
            return <i key={s.id} className={`sat ${s.status}`} style={{ transform: `translate(${Math.cos(t) * 47}px, ${-Math.sin(t) * 47}px)` }} />
          })}
          <span className="tag"><b>{a.name}</b><small>{!run ? (u && (a.dailyTokens || u.level === 'blocked') ? usageText(a, u) : USE[a.use]) : busy ? 'trabalhando' : steps.length ? (steps.length === 1 ? '1 etapa' : `${steps.length} etapas`) : 'à espera'}</small></span>
        </div>
      })}
    </div>
  )
}
