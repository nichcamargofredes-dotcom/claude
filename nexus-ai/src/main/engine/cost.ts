import type { AIConfig, Usage } from '@shared/types'
import type { ChatRequest } from '../ai/types'

/** Preço por pesquisa cobrado pelos provedores (US$ 10 por mil). */
const SEARCH = 0.01

export const costOf = (ai: AIConfig, u: Usage): number | null => {
  if (ai.priceIn === null || ai.priceOut === null) return null
  return ((u.input + u.cached * 0.1 + u.cacheWrite * 1.25) * ai.priceIn + u.output * ai.priceOut) / 1e6 + u.searches * SEARCH
}

/** Estimativa propositalmente conservadora: ~3,5 caracteres por token em português. */
export const estimateTokens = (chars: number) => Math.ceil(chars / 3.5)

export function estimateRequest(req: ChatRequest): number {
  let tokens = estimateTokens(req.system.length)
  for (const t of req.turns) for (const p of t.parts) {
    if (p.type === 'text') tokens += estimateTokens(p.text.length)
    else if (p.type === 'image') tokens += 1600
    else tokens += Math.min(300_000, Math.ceil(p.data.length / 40))
  }
  return tokens + (req.web ? 15_000 : 0)
}
