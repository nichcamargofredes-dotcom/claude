import { afterEach, expect, it } from 'vitest'
import { callAI, listModels, transcribeAI } from '../src/main/ai'
import { ai } from './helpers'
import { type Reply, mockAPI } from './mock-api'

let api: Awaited<ReturnType<typeof mockAPI>>
afterEach(() => api?.close())
const start = async (r: Reply, d = 0) => (api = await mockAPI(r, d))
const req = (web = false) => ({
  system: 'sys', maxTokens: 2000, web, quick: true, turns: [
    { role: 'user' as const, parts: [{ type: 'text' as const, text: 'um' }] }, { role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'dois' }] },
    { role: 'user' as const, parts: [{ type: 'image' as const, mime: 'image/png', data: 'AAAA' }, { type: 'text' as const, text: 'três' }] }
  ]
})
const cases = [
  ['anthropic', ai('c', { catalogId: 'anthropic' }), ''], ['openai', ai('o', { catalogId: 'openai', model: 'gpt-6.2-sol' }), '/v1'], ['compat', ai('g', { catalogId: 'gemini', model: 'gem' }), '/v1']
] as const

for (const [name, base, suffix] of cases) {
  it(`${name}: transmite em partes, soma o uso e envia histórico e imagem`, async () => {
    await start(() => 'resposta em várias partes')
    const deltas: string[] = []
    const r = await callAI({ ...base, baseURL: api.url + suffix }, 'chave', req(name !== 'compat'), (t) => deltas.push(t), new AbortController().signal)
    expect(r.text).toBe('resposta em várias partes')
    expect(deltas.length).toBeGreaterThan(1)
    expect(r.usage.output).toBe(50)
    expect(r.usage.input + r.usage.cached).toBe(100)
    expect(JSON.stringify(api.seen[0].body)).toContain('dois')
    expect(JSON.stringify(api.seen[0].body)).toContain('AAAA')
  })
  it(`${name}: chave recusada vira mensagem compreensível`, async () => {
    await start(() => ({ status: 401, message: 'bad key' }))
    await expect(callAI({ ...base, baseURL: api.url + suffix }, 'x', req(), () => {}, new AbortController().signal)).rejects.toThrow(/Chave de API recusada/)
  })
  it(`${name}: interromper encerra a chamada`, async () => {
    await start(() => 'x'.repeat(5000), 20)
    const ac = new AbortController()
    const t = Date.now()
    await expect(callAI({ ...base, baseURL: api.url + suffix }, 'x', req(), () => ac.abort(), ac.signal)).rejects.toBeTruthy()
    expect(Date.now() - t).toBeLessThan(2000)
  })
}

it('anthropic: formato do pedido', async () => {
  await start(() => 'ok')
  await callAI(ai('c', { baseURL: api.url }), 'k', req(true), () => {}, new AbortController().signal)
  const b = api.seen[0].body
  expect(b.fallbacks).toBe('default')
  expect(b.tools[0].type).toBe('web_search_20260318')
  expect(b.output_config.effort).toBe('low')
  expect(b.messages[1].content[0].cache_control).toBeTruthy()
  expect(api.seen[0].headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
})

it('lista modelos e exige chave', async () => {
  await start(() => '')
  expect(await listModels(ai('o', { catalogId: 'openai', baseURL: api.url }), 'k')).toEqual(['gpt-6.2-sol'])
  expect(await listModels(ai('c', { baseURL: api.url }), 'k')).toContain('claude-opus-5-6')
  await expect(callAI(ai('c'), null, req(), () => {}, new AbortController().signal)).rejects.toThrow(/Falta a chave/)
})

it('transcreve a fala pela OpenAI (por minuto) e pelo Gemini (por token)', async () => {
  let out = 'Bom dia.'
  await start(() => out)
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(40 + 32_000 * 60)]), sig = new AbortController().signal
  const o = await transcribeAI({ ...cases[1][1], baseURL: api.url + '/v1' }, 'k', wav, sig)
  expect(o.text).toBe('Texto que eu falei.'); expect(o.cost).toBeCloseTo(0.0045)
  expect(api.seen[0].body.form).toMatch(/gpt-transcribe[\s\S]*fala\.wav|fala\.wav[\s\S]*gpt-transcribe/)
  const gem = { ...cases[2][1], baseURL: api.url + '/v1', priceIn: null, priceOut: null }
  expect(await transcribeAI(gem, 'k', wav, sig)).toEqual({ text: 'Bom dia.', cost: null, tokens: 70 })
  expect(api.seen[1].body.messages[0].content[1]).toMatchObject({ type: 'input_audio', input_audio: { format: 'wav' } })
  out = '[sem fala]'
  expect((await transcribeAI(gem, 'k', wav, sig)).text).toBe('')
  await expect(transcribeAI(cases[0][1], 'k', wav, sig)).rejects.toThrow(/não transcreve/)
})
