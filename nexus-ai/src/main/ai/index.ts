import type { AdapterKind, AIConfig } from '@shared/types'
import { catalogOf } from '@shared/catalog'
import { claudeAccount, codexAccount } from './accounts'
import { anthropicAdapter } from './anthropic'
import { compatAdapter, openaiAdapter } from './openai'
import { costOf } from '../engine/cost'
import { type Drawing, type Adapter, type ChatRequest, type ChatResult, AIError } from './types'

const ADAPTERS: Record<AdapterKind, Adapter> = {
  openai: openaiAdapter, anthropic: anthropicAdapter, compat: compatAdapter, claude: claudeAccount, codex: codexAccount
}

const resolve = (ai: AIConfig, key: string | null) => {
  const entry = catalogOf(ai.catalogId)
  if (entry.needsKey && !key) throw new AIError(`Falta a chave de API de ${ai.name}.`)
  return {
    adapter: ADAPTERS[entry.adapter],
    conn: {
      apiKey: key ?? '', baseURL: ai.baseURL || entry.baseURL, model: ai.model,
      usageOption: entry.id !== 'mistral'
    }
  }
}

export async function callAI(
  ai: AIConfig, key: string | null, req: ChatRequest, onDelta: (t: string) => void, signal: AbortSignal
): Promise<ChatResult> {
  const { adapter, conn } = resolve(ai, key)
  return adapter.stream(conn, req, onDelta, signal)
}

export async function drawAI(ai: AIConfig, key: string | null, prompt: string, signal: AbortSignal): Promise<Drawing> {
  const { adapter, conn } = resolve(ai, key)
  if (!adapter.draw || !ai.imageModel) throw new AIError(`${ai.name} não gera imagens.`)
  return adapter.draw({ ...conn, model: ai.imageModel }, prompt, signal)
}

export async function transcribeAI(ai: AIConfig, key: string | null, wav: Buffer, signal: AbortSignal) {
  const { adapter, conn } = resolve(ai, key)
  if (!adapter.transcribe) throw new AIError(`${ai.name} não transcreve áudio.`)
  const r = await adapter.transcribe(conn, wav, signal)
  return { text: r.text, cost: r.cost ?? costOf(ai, r.usage), tokens: r.usage.input + r.usage.output }
}

export const listModels = async (ai: AIConfig, key: string | null): Promise<string[]> => {
  const { adapter, conn } = resolve(ai, key)
  return adapter.models(conn)
}

/** Faz uma chamada real e curta: valida chave, modelo e saldo de uma vez. */
export async function testAI(ai: AIConfig, key: string | null): Promise<{ ms: number }> {
  if (!ai.model.trim()) throw new AIError('Escolha um modelo.')
  const start = Date.now()
  await callAI(ai, key, {
    system: 'Responda em uma palavra.', maxTokens: 200, quick: true,
    turns: [{ role: 'user', parts: [{ type: 'text', text: 'Responda apenas: ok' }] }]
  }, () => {}, AbortSignal.timeout(catalogOf(ai.catalogId).account ? 90_000 : 45_000))
  return { ms: Date.now() - start }
}
