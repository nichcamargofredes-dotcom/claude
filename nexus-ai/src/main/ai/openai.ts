import OpenAI, { toFile } from 'openai'
import { type Adapter, type ChatTurn, AIError, describeStatus, withSources } from './types'

const client = (c: { apiKey: string; baseURL?: string }, fallbackURL?: string) =>
  new OpenAI({ apiKey: c.apiKey || 'sem-chave', baseURL: c.baseURL || fallbackURL, organization: null, project: null })

const translate = (e: unknown, signal?: AbortSignal): unknown => {
  if (signal?.aborted || e instanceof AIError) return e
  if (e instanceof OpenAI.APIError) return describeStatus(e.status, `${e.message}${e.code ? ` [${e.code}]` : ''}`, e.headers)
  return describeStatus(undefined, String((e as Error).message ?? e))
}

/** Modelos de raciocínio que aceitam esforço baixo. */
const LOW_EFFORT = (m: string) => /^(gpt-[5-9]|o\d)/.test(m) && !/chat|pro/.test(m)

/** US$ por milhão de tokens nos modelos de imagem 2.6: texto de entrada e imagem de saída. */
const IMAGE_PRICE = { in: 5, out: 30 }

/** US$ por minuto de áudio no gpt-transcribe. */
const VOICE_PRICE = 0.0045
const NO_SPEECH = '[sem fala]'

/** API oficial da OpenAI (Responses). */
export const openaiAdapter: Adapter = {
  async transcribe(c, wav, signal) {
    try {
      const r = await client(c, 'https://api.openai.com/v1').audio.transcriptions.create(
        { model: 'gpt-transcribe', file: await toFile(wav, 'fala.wav', { type: 'audio/wav' }), languages: ['pt', 'en'], response_format: 'json' }, { signal })
      return { text: r.text.trim(), cost: ((wav.length - 44) / 32_000 / 60) * VOICE_PRICE, usage: { input: 0, cached: 0, cacheWrite: 0, output: 0, searches: 0 } }
    } catch (e) { throw translate(e, signal) }
  },

  async draw(c, prompt, signal) {
    try {
      const r = await client(c, 'https://api.openai.com/v1').images.generate(
        { model: c.model, prompt: prompt.slice(0, 32_000), n: 1, size: 'auto', quality: 'medium', output_format: 'png' }, { signal })
      const b64 = r.data?.[0]?.b64_json
      if (!b64) throw new AIError('A OpenAI não devolveu a imagem.')
      const u = r.usage
      return { data: Buffer.from(b64, 'base64'), tokens: u?.total_tokens ?? 0, cost: ((u?.input_tokens ?? 0) * IMAGE_PRICE.in + (u?.output_tokens ?? 0) * IMAGE_PRICE.out) / 1e6 }
    } catch (e) { throw translate(e, signal) }
  },

  async stream(c, req, onDelta, signal) {
    const input = req.turns.map((t: ChatTurn): OpenAI.Responses.EasyInputMessage => ({
      role: t.role,
      content: t.role === 'assistant'
        ? t.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
        : t.parts.map((p): OpenAI.Responses.ResponseInputContent => {
            if (p.type === 'text') return { type: 'input_text', text: p.text }
            if (p.type === 'image') return { type: 'input_image', detail: 'auto', image_url: `data:${p.mime};base64,${p.data}` }
            return { type: 'input_file', filename: p.name, file_data: `data:application/pdf;base64,${p.data}` }
          })
    }))
    let text = ''
    let searches = 0
    const sources = new Map<string, string>()
    const push = (s: string) => { text += s; onDelta(s) }
    try {
      const stream = await client(c, 'https://api.openai.com/v1').responses.create({
        model: c.model,
        instructions: req.system,
        input,
        max_output_tokens: req.maxTokens,
        store: false,
        stream: true,
        ...(req.quick && LOW_EFFORT(c.model) ? { reasoning: { effort: 'low' as const } } : {}),
        ...(req.web ? { tools: [{ type: 'web_search' as const }] } : {})
      }, { signal })

      let final: OpenAI.Responses.Response | null = null
      for await (const ev of stream) {
        if (ev.type === 'response.output_text.delta' || ev.type === 'response.refusal.delta') push(ev.delta)
        else if (ev.type === 'response.web_search_call.completed') searches++
        else if (ev.type === 'response.output_text.annotation.added') {
          const a = ev.annotation as { type?: string; url?: string; title?: string } | null
          if (a?.type === 'url_citation' && a.url) sources.set(a.url, a.title || a.url)
        } else if (ev.type === 'response.completed' || ev.type === 'response.incomplete') final = ev.response
        else if (ev.type === 'response.failed') throw new AIError(ev.response.error?.message ?? 'A OpenAI não concluiu a resposta.')
        else if (ev.type === 'error') throw new AIError(ev.message)
      }
      signal.throwIfAborted()
      if (!final) throw new AIError('A conexão com a OpenAI caiu antes do fim da resposta.')
      const extra = withSources(text, sources)
      if (extra) push(extra)
      const cached = final.usage?.input_tokens_details?.cached_tokens ?? 0
      return {
        text,
        truncated: final.status === 'incomplete',
        usage: {
          input: (final.usage?.input_tokens ?? 0) - cached, cached, cacheWrite: 0,
          output: final.usage?.output_tokens ?? 0, searches
        }
      }
    } catch (e) {
      throw translate(e, signal)
    }
  },

  async models(c) {
    try {
      const ids: string[] = []
      for await (const m of client(c, 'https://api.openai.com/v1').models.list()) ids.push(m.id)
      return ids
        .filter((id) => /^(gpt|o\d|chatgpt)/.test(id) && !/audio|realtime|image|tts|transcribe|instruct|search|embedding/.test(id))
        .sort().reverse()
    } catch (e) { throw translate(e) }
  }
}

/** Provedores que falam o protocolo Chat Completions (Gemini, DeepSeek, Mistral, Ollama…). */
export const compatAdapter: Adapter = {
  async transcribe(c, wav, signal) {
    try {
      const r = await client(c).chat.completions.create({
        model: c.model,
        messages: [{ role: 'user', content: [
          { type: 'text', text: `Transcreva exatamente o que é dito no áudio, no idioma falado, com pontuação. Não responda ao que foi dito nem comente: devolva só a transcrição. Se não houver fala, devolva ${NO_SPEECH}.` },
          { type: 'input_audio', input_audio: { data: wav.toString('base64'), format: 'wav' } }
        ] }]
      }, { signal })
      const text = (r.choices?.[0]?.message?.content ?? '').trim()
      return { text: text === NO_SPEECH ? '' : text, cost: null, usage: { input: r.usage?.prompt_tokens ?? 0, cached: 0, cacheWrite: 0, output: r.usage?.completion_tokens ?? 0, searches: 0 } }
    } catch (e) { throw translate(e, signal) }
  },

  async stream(c, req, onDelta, signal) {
    if (!c.baseURL) throw new AIError('Informe o endereço da API desta IA.')
    if (req.turns.some((t) => t.parts.some((p) => p.type === 'pdf')))
      throw new AIError('Esta integração não lê PDF. Use ChatGPT ou Claude para este arquivo.')
    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'system', content: req.system },
      ...req.turns.map((t): OpenAI.ChatCompletionMessageParam => {
        const onlyText = t.parts.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n\n')
        if (t.role === 'assistant') return { role: 'assistant', content: onlyText }
        if (t.parts.every((p) => p.type === 'text')) return { role: 'user', content: onlyText }
        return {
          role: 'user',
          content: t.parts.flatMap((p): OpenAI.ChatCompletionContentPart[] =>
            p.type === 'text' ? [{ type: 'text', text: p.text }]
              : p.type === 'image' ? [{ type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}` } }] : [])
        }
      })
    ]
    try {
      const stream = await client(c).chat.completions.create({
        model: c.model, messages, max_tokens: req.maxTokens, stream: true,
        ...(c.usageOption === false ? {} : { stream_options: { include_usage: true } })
      }, { signal })
      let text = ''
      let finish: string | null = null
      let usage: OpenAI.CompletionUsage | null | undefined
      for await (const chunk of stream) {
        const choice = chunk.choices?.[0]
        if (choice?.delta?.content) { text += choice.delta.content; onDelta(choice.delta.content) }
        if (choice?.finish_reason) finish = choice.finish_reason
        if (chunk.usage) usage = chunk.usage
      }
      signal.throwIfAborted()
      if (!text && !finish) throw new AIError('O provedor encerrou a conexão sem responder.')
      const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0
      return {
        text, truncated: finish === 'length',
        usage: {
          input: (usage?.prompt_tokens ?? 0) - cached, cached, cacheWrite: 0,
          output: usage?.completion_tokens ?? 0, searches: 0
        }
      }
    } catch (e) {
      throw translate(e, signal)
    }
  },

  async models(c) {
    if (!c.baseURL) throw new AIError('Informe o endereço da API desta IA.')
    try {
      const ids: string[] = []
      for await (const m of client(c).models.list()) ids.push(m.id.replace(/^models\//, ''))
      return ids.sort()
    } catch (e) { throw translate(e) }
  }
}
