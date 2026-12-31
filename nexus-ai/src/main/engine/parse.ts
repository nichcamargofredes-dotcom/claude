import type { AIConfig, Step, StepKind } from '@shared/types'

const KINDS: StepKind[] = ['pesquisa', 'analise', 'criacao', 'codigo', 'imagem', 'revisao', 'correcao', 'sintese']

/** Extrai o primeiro objeto JSON equilibrado de um texto. */
export function extractJSON(text: string): Record<string, unknown> | null {
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    let depth = 0
    let inString = false
    for (let i = start; i < text.length; i++) {
      const ch = text[i]
      if (inString) {
        if (ch === '\\') i++
        else if (ch === '"') inString = false
      } else if (ch === '"') inString = true
      else if (ch === '{') depth++
      else if (ch === '}' && --depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)) } catch { break }
      }
    }
  }
  return null
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** Converte as etapas propostas pela IA em etapas válidas: sem IAs inexistentes, ciclos ou dependências soltas. */
export function parseSteps(raw: unknown, ais: AIConfig[], cycle: number, max: number): Step[] {
  if (!Array.isArray(raw)) return []
  const ids = new Map<string, string>()
  const steps: Step[] = []
  for (const r of raw.slice(0, max) as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue
    const instruction = str(r.instrucao) || str(r.titulo)
    if (!instruction) continue
    const ai = ais[Number(/\d+/.exec(str(r.ia))?.[0] ?? 0) - 1] ?? ais[steps.length % ais.length]
    const id = `c${cycle}e${steps.length + 1}`
    // Só vale depender de etapas anteriores, o que também impede ciclos.
    const deps = (Array.isArray(r.depende) ? r.depende : []).map((d) => ids.get(String(d))).filter((d): d is string => !!d)
    ids.set(String(r.id ?? `e${steps.length + 1}`), id)
    steps.push({
      id, title: str(r.titulo) || instruction.slice(0, 50), instruction, aiId: ai.id,
      dependsOn: [...new Set(deps)], kind: KINDS.includes(r.tipo as StepKind) ? (r.tipo as StepKind) : 'criacao',
      ...(str(r.motivo) ? { why: str(r.motivo).slice(0, 120) } : {}),
      web: r.web === true && ai.web, status: 'pending', output: '', cycle
    })
  }
  return steps
}

/** Etapas das quais nenhuma outra depende. */
export const leaves = (steps: Step[]) => steps.filter((s) => !steps.some((o) => o.dependsOn.includes(s.id)))

/** Garante uma única etapa final, criando uma síntese quando o plano termina em vários ramos. */
export function ensureSingleFinal(steps: Step[], synthesizerId: string, cycle: number): Step[] {
  const known = new Set(steps.map((s) => s.id))
  const clean = steps.map((s) => ({ ...s, dependsOn: s.dependsOn.filter((d) => known.has(d)) }))
  const ends = leaves(clean)
  if (ends.length <= 1) return clean
  let n = clean.length + 1
  while (known.has(`c${cycle}e${n}`)) n++
  return [...clean, {
    id: `c${cycle}e${n}`, title: 'Reunir os resultados', kind: 'sintese',
    instruction: 'Reúna os resultados da equipe em uma única resposta final, coerente e sem repetições. Resolva contradições entre eles.',
    aiId: synthesizerId, dependsOn: ends.map((s) => s.id), web: false, status: 'pending', output: '', cycle
  }]
}

export interface Extracted { text: string; memories: string[]; files: { name: string; content: string }[] }

const FILE_BLOCK = /^(`{3,})arquivo=([^\n`]+)\n([\s\S]*?)\n\1[ \t]*$/gm

/** Separa da resposta os itens de memória; os blocos de arquivo continuam no texto. */
export function extractOutput(raw: string): Extracted {
  const memories: string[] = []
  const text = raw.replace(/<memoria>([\s\S]*?)<\/memoria>/g, (_, m: string) => {
    const item = m.replace(/\s+/g, ' ').trim()
    if (item) memories.push(item)
    return ''
  }).replace(/\n{3,}/g, '\n\n').trim()
  const files = [...text.matchAll(FILE_BLOCK)].map((m) => ({ name: m[2].trim(), content: m[3] + '\n' }))
  return { text, memories, files }
}
