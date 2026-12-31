import Anthropic from '@anthropic-ai/sdk'
import { type Adapter, type ChatRequest, type ChatTurn, AIError, describeStatus, withSources } from './types'

type BetaParam = Anthropic.Beta.BetaContentBlockParam

const client = (c: { apiKey: string; baseURL?: string }) =>
  new Anthropic({ apiKey: c.apiKey, authToken: null, baseURL: c.baseURL || 'https://api.anthropic.com' })

/** Modelos com classificador de segurança que aceitam alternativa automática no servidor. */
const HAS_FALLBACK = /^claude-(fable-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/
const HAS_EFFORT = /^claude-(fable-5|opus-(5|4-[678])|sonnet-(5|4-6)|haiku-5-5)/
const HAS_WEB_V2 = HAS_EFFORT

function blocks(turn: ChatTurn, cache: boolean): BetaParam[] {
  const out = turn.parts.map((p): BetaParam => {
    if (p.type === 'text') return { type: 'text', text: p.text }
    if (p.type === 'image')
      return { type: 'image', source: { type: 'base64', media_type: p.mime as 'image/png', data: p.data } }
    return { type: 'document', title: p.name, source: { type: 'base64', media_type: 'application/pdf', data: p.data } }
  })
  const last = out[out.length - 1]
  if (cache && last && last.type === 'text') last.cache_control = { type: 'ephemeral' }
  return out
}

export const anthropicAdapter: Adapter = {
  async stream(c, req: ChatRequest, onDelta, signal) {
    const api = client(c)
    // O histórico é estável entre mensagens; só o último turno muda. O ponto de cache fica antes dele.
    const messages: Anthropic.Beta.BetaMessageParam[] = req.turns.map((t, i) => ({
      role: t.role, content: blocks(t, i === req.turns.length - 2)
    }))
    const usage = { input: 0, cached: 0, cacheWrite: 0, output: 0, searches: 0 }
    const sources = new Map<string, string>()
    let text = ''
    let container: string | undefined
    const push = (s: string) => { text += s; onDelta(s) }

    try {
      // Com ferramentas do servidor a API pode pausar o turno; reenviar a resposta continua de onde parou.
      for (let resumes = 0; ; resumes++) {
        const fallback = HAS_FALLBACK.test(c.model)
        const stream = api.beta.messages.stream({
          model: c.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages,
          ...(container ? { container } : {}),
          ...(req.quick && HAS_EFFORT.test(c.model) ? { output_config: { effort: 'low' as const } } : {}),
          ...(req.web ? {
            tools: [HAS_WEB_V2.test(c.model)
              ? { type: 'web_search_20260318' as const, name: 'web_search' as const, max_uses: 6 }
              : { type: 'web_search_20250305' as const, name: 'web_search' as const, max_uses: 6 }]
          } : {}),
          ...(fallback ? { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const } : {})
        }, { signal })

        for await (const ev of stream) {
          if (ev.type !== 'content_block_delta') continue
          if (ev.delta.type === 'text_delta') push(ev.delta.text)
          else if (ev.delta.type === 'citations_delta' && ev.delta.citation.type === 'web_search_result_location')
            sources.set(ev.delta.citation.url, ev.delta.citation.title ?? ev.delta.citation.url)
        }
        const msg = await stream.finalMessage()
        usage.input += msg.usage.input_tokens
        usage.cached += msg.usage.cache_read_input_tokens ?? 0
        usage.cacheWrite += msg.usage.cache_creation_input_tokens ?? 0
        usage.output += msg.usage.output_tokens
        usage.searches += msg.usage.server_tool_use?.web_search_requests ?? 0
        container = msg.container?.id ?? container

        if (msg.stop_reason === 'pause_turn' && resumes < 5) {
          messages.push({ role: 'assistant', content: msg.content as BetaParam[] })
          continue
        }
        if (msg.stop_reason === 'refusal' && !text.trim())
          throw new AIError('O modelo recusou este pedido por política de segurança.')
        const extra = withSources(text, sources)
        if (extra) push(extra)
        return { text, usage, truncated: msg.stop_reason === 'max_tokens' }
      }
    } catch (e) {
      if (signal.aborted || e instanceof AIError) throw e
      if (e instanceof Anthropic.APIError) throw describeStatus(e.status, e.message, e.headers)
      throw describeStatus(undefined, String((e as Error).message ?? e))
    }
  },

  async models(c) {
    try {
      const ids: string[] = []
      for await (const m of client(c).models.list({ limit: 100 })) ids.push(m.id)
      return ids
    } catch (e) {
      if (e instanceof Anthropic.APIError) throw describeStatus(e.status, e.message, e.headers)
      throw e
    }
  }
}
