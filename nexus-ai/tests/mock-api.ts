import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Seen { provider: 'openai' | 'anthropic' | 'compat'; body: Record<string, any>; prompt: string; headers: Record<string, unknown> }
export type Reply = (r: Seen) => string | { status: number; message: string }

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/** Servidor local que fala os protocolos reais (SSE) da OpenAI e da Anthropic. */
export async function mockAPI(reply: Reply, delay = 0): Promise<{ url: string; seen: Seen[]; close(): void; server: Server }> {
  const seen: Seen[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    const url = req.url ?? ''
    if (req.method === 'GET') {
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ object: 'list', has_more: false, first_id: null, last_id: null, data: [{ id: 'gpt-6.2-sol', object: 'model', type: 'model' }, { id: 'claude-opus-5-6', object: 'model', type: 'model' }] }))
    }
    if (url.includes('/audio/transcriptions')) {
      seen.push({ provider: 'openai', body: { form: Buffer.concat(chunks).toString('latin1') }, prompt: 'VOZ', headers: req.headers })
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ text: 'Texto que eu falei.', usage: { type: 'duration', seconds: 2 } }))
    }
    const body = JSON.parse(raw)
    if (url.includes('/images/generations')) {
      seen.push({ provider: 'openai', body, prompt: body.prompt, headers: req.headers })
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ created: 1, data: [{ b64_json: PNG }], usage: { input_tokens: 20, output_tokens: 1600, total_tokens: 1620, input_tokens_details: { image_tokens: 0, text_tokens: 20 } } }))
    }
    const provider = url.includes('/messages') ? 'anthropic' : url.includes('/responses') ? 'openai' : 'compat'
    const list = provider === 'openai' ? body.input : body.messages
    const last = list[list.length - 1].content
    const prompt = typeof last === 'string' ? last : last.map((p: any) => p.text ?? '').join('\n')
    const s: Seen = { provider, body, prompt, headers: req.headers }
    seen.push(s)
    const out = reply(s)
    if (typeof out !== 'string') {
      res.writeHead(out.status, { 'content-type': 'application/json', 'x-should-retry': 'false' })
      return res.end(JSON.stringify({ type: 'error', error: { type: 'error', message: out.message } }))
    }
    if (provider === 'compat' && !body.stream) {
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ id: 'c', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: out } }], usage: { prompt_tokens: 60, completion_tokens: 10, total_tokens: 70 } }))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (event: string | null, data: unknown) => res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`)
    const parts = out.match(/[\s\S]{1,12}/g) ?? []
    const wait = () => (delay ? new Promise((r) => setTimeout(r, delay)) : Promise.resolve())
    if (provider === 'anthropic') {
      send('message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } })
      send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      for (const p of parts) { if (res.destroyed) return; send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p } }); await wait() }
      send('content_block_stop', { type: 'content_block_stop', index: 0 })
      send('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 50 } })
      send('message_stop', { type: 'message_stop' })
    } else if (provider === 'openai') {
      const item = { type: 'message', role: 'assistant', id: 'i', status: 'completed', content: [{ type: 'output_text', text: out, annotations: [] }] }
      send('response.created', { type: 'response.created', response: { id: 'r' } })
      for (const p of parts) { if (res.destroyed) return; send('response.output_text.delta', { type: 'response.output_text.delta', delta: p, item_id: 'i', output_index: 0, content_index: 0 }); await wait() }
      send('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item })
      send('response.completed', { type: 'response.completed', response: { id: 'r', status: 'completed', output: [], usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 20 }, output_tokens: 50, total_tokens: 150 } } })
    } else {
      for (const p of parts) { send(null, { choices: [{ index: 0, delta: { content: p } }] }); await wait() }
      send(null, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      send(null, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 50 } })
      res.write('data: [DONE]\n\n')
    }
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, server, close: () => { server.closeAllConnections(); server.close() } }
}
