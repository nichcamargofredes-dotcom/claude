import type { Usage } from '@shared/types'

export type Part =
  | { type: 'text'; text: string }
  | { type: 'image'; mime: string; data: string }
  | { type: 'pdf'; name: string; data: string }

export interface ChatTurn { role: 'user' | 'assistant'; parts: Part[] }

export interface ChatRequest {
  system: string
  turns: ChatTurn[]
  maxTokens: number
  /** Chamadas internas curtas (planejar, avaliar) pedem menos raciocínio. */
  quick?: boolean
  web?: boolean
}
export interface ChatResult { text: string; usage: Usage; truncated: boolean }

export interface Connection { apiKey: string; baseURL?: string; model: string; usageOption?: boolean }

export interface Drawing { data: Buffer; cost: number; tokens: number }

/** cost null = usa o preço por token configurado na IA. */
export interface Transcript { text: string; cost: number | null; usage: Usage }

export interface Adapter {
  /** Recebe WAV mono de 16 kHz e 16 bits. */
  transcribe?(c: Connection, wav: Buffer, signal: AbortSignal): Promise<Transcript>
  draw?(c: Connection, prompt: string, signal: AbortSignal): Promise<Drawing>
  stream(c: Connection, req: ChatRequest, onDelta: (t: string) => void, signal: AbortSignal): Promise<ChatResult>
  models(c: Omit<Connection, 'model'>): Promise<string[]>
}

/** Erro já traduzido para quem usa o app. */
export class AIError extends Error {
  constructor(message: string, readonly status?: number, /** Quanto esperar antes de usar esta IA de novo. */ readonly waitMs = 0, readonly noCredit = false) { super(message) }
}

const NO_CREDIT = /insufficient_quota|exceeded your current quota|credit balance|billing|no credits remaining|credit_balance_exhausted/i

export function describeStatus(status: number | undefined, raw: string, headers?: Headers): AIError {
  const detail = raw.length > 300 ? raw.slice(0, 300) + '…' : raw
  const known: Record<number, string> = {
    401: 'Chave de API recusada. Confira a chave desta IA nas configurações.',
    403: 'Esta chave não tem permissão para usar o modelo.',
    404: 'Modelo ou endereço não encontrado neste provedor.',
    429: 'Limite de uso ou saldo do provedor atingido. Tente de novo em instantes.'
  }
  // Durante a resposta, o provedor pode avisar sem código HTTP; por isso o crédito vem antes da conexão.
  if (status === 402 || NO_CREDIT.test(raw)) return new AIError('sem crédito de API na conta. A assinatura do aplicativo não inclui a API.', status, 900_000, true)
  if (status === undefined) return new AIError(`Sem conexão com o provedor. ${detail}`)
  const retry = Number(headers?.get('retry-after')) || 0
  const wait = status === 429 ? Math.min(3_600_000, Math.max(60_000, retry * 1000)) : 0
  if (wait) return new AIError(`${known[429]} (${detail})`, status, wait)
  if (known[status]) return new AIError(`${known[status]} (${detail})`, status)
  if (status >= 500) return new AIError(`O provedor está instável no momento (${status}).`, status)
  return new AIError(detail, status)
}

/** Acrescenta a lista de fontes quando o texto não as cita por conta própria. */
export function withSources(text: string, sources: Map<string, string>): string {
  const missing = [...sources].filter(([url]) => !text.includes(url))
  if (!missing.length) return ''
  return '\n\n**Fontes**\n' + missing.map(([url, title]) => `- [${title.replace(/[[\]]/g, '')}](${url})`).join('\n')
}
