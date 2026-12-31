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

export interface Adapter {
  stream(c: Connection, req: ChatRequest, onDelta: (t: string) => void, signal: AbortSignal): Promise<ChatResult>
  models(c: Omit<Connection, 'model'>): Promise<string[]>
}

/** Erro já traduzido para quem usa o app. */
export class AIError extends Error {
  constructor(message: string, readonly status?: number) { super(message) }
}

export function describeStatus(status: number | undefined, raw: string): AIError {
  const detail = raw.length > 300 ? raw.slice(0, 300) + '…' : raw
  const known: Record<number, string> = {
    401: 'Chave de API recusada. Confira a chave desta IA nas configurações.',
    402: 'Sem saldo na conta deste provedor.',
    403: 'Esta chave não tem permissão para usar o modelo.',
    404: 'Modelo ou endereço não encontrado neste provedor.',
    429: 'Limite de uso ou saldo do provedor atingido. Tente de novo em instantes.'
  }
  if (status === undefined) return new AIError(`Sem conexão com o provedor. ${detail}`)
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
