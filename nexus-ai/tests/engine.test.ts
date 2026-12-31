import { expect, it } from 'vitest'
import type { Conversation, Message, Run, Settings } from '@shared/types'
import type { ChatRequest } from '../src/main/ai/types'
import { Engine } from '../src/main/engine/engine'
import { ensureSingleFinal, extractJSON, extractOutput, parseSteps } from '../src/main/engine/parse'
import { Ledger, Meter } from '../src/main/meter'
import { AIError, describeStatus } from '../src/main/ai/types'
import { ai, conv, settings } from './helpers'

type Handler = (id: string, prompt: string, signal: AbortSignal) => Promise<string> | string
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const isPlan = (p: string) => p.includes('"modo":"direto"')
const isReview = (p: string) => p.includes('"concluido":true|false')

function rig(handler: Handler, s: Partial<Settings> = {}) {
  const meter = new Meter()
  const ledger = new Ledger()
  const st = settings({ ais: [ai('a'), ai('b', { hue: 1 })], approvePlan: false, ...s })
  const calls: { id: string; prompt: string; req: ChatRequest }[] = []
  let onEnd: (v: { run: Run; msg: Message; files: unknown[] }) => void = () => {}
  const e = new Engine({
    meter, spent: (x, cost, tokens, images) => ledger.add(x, cost, tokens, images), draw: async (x, prompt) => { calls.push({ id: x.id, prompt: `DESENHO ${prompt}`, req: null as never }); return { data: Buffer.from('png'), cost: 0.05, tokens: 1000 } },
    saveImage: async (_c, name) => ({ id: 'img', name: `${name}.png`, path: `NEXUS AI/${name}.png` }),
    settings: () => st, project: () => null, recall: async () => ({ text: 'NOTA_RELEVANTE', refs: [{ path: 'x.md', title: 'x' }] }),
    userInstructions: async () => 'INSTRUCAO_FIXA', projectContext: async () => '', loadAttachment: async () => ({ type: 'text', text: 'ANEXO' }),
    changed: () => {}, delta: () => {}, finished: (_c, run, msg, files) => onEnd({ run, msg, files }),
    call: async (x, req, onDelta, signal) => {
      const prompt = req.turns.at(-1)!.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
      calls.push({ id: x.id, prompt, req })
      const text = await handler(x.id, prompt, signal)
      signal.throwIfAborted()
      onDelta(text)
      return { text, truncated: false, usage: { input: 1000, cached: 0, cacheWrite: 0, output: 1000, searches: 0 } }
    }
  })
  const ended = () => new Promise<{ run: Run; msg: Message; files: unknown[] }>((r) => { onEnd = r })
  const send = (c: Conversation, t: string) => { const p = ended(); e.send(c, t, []); return p }
  return { e, st, meter, ledger, calls, send, ended }
}
const step = (id: string, ia: string, depende: string[] = [], tipo = 'criacao') => ({ id, titulo: `T${id}`, instrucao: `FAZER_${id}`, ia, depende, tipo, web: false })
const team = (...etapas: unknown[]) => 'Claro!\n```json\n' + JSON.stringify({ modo: 'equipe', titulo: 'Título', etapas }) + '\n```'

it('mensagem simples usa uma única chamada, com memória e instruções', async () => {
  const r = rig(() => 'Oi! <memoria>Prefere café</memoria>')
  const c = conv()
  const { msg, run } = await r.send(c, 'Bom dia')
  expect(r.calls).toHaveLength(1)
  expect(r.calls[0].prompt).toContain('NOTA_RELEVANTE')
  expect(r.calls[0].req.system).toContain('INSTRUCAO_FIXA')
  expect(msg.content).toBe('Oi!')
  expect(msg.memorized).toEqual(['Prefere café'])
  expect(run.cost).toBeCloseTo(0.024)
  await r.send(c, 'E o projeto?')
  expect(r.calls[1].req.turns).toHaveLength(3)
})

it('divide, roda etapas independentes em paralelo e repassa resultados', async () => {
  let live = 0, peak = 0
  const r = rig(async (_id, p) => {
    if (isPlan(p)) return team(step('e1', 'ia1', [], 'pesquisa'), step('e2', 'ia2'), step('e3', 'ia1', ['e1', 'e2']))
    live++; peak = Math.max(peak, live); await sleep(30); live--
    return p.includes('FAZER_e3') ? 'FINAL' : `RES_${/FAZER_(e\d)/.exec(p)![1]}`
  })
  const c = conv()
  const { run, msg } = await r.send(c, 'Crie um plano completo')
  expect(peak).toBe(2)
  expect(run.steps.map((s) => s.aiId)).toEqual(['a', 'b', 'a'])
  const last = r.calls.at(-1)!.prompt
  expect(last).toContain('RES_e1'); expect(last).toContain('RES_e2')
  expect(msg.content).toBe('FINAL')
  expect(c.title).toBe('Título')
})

it('modo automático: outra IA avalia, pede correção e encerra quando aprovado', async () => {
  let reviews = 0
  const r = rig((_id, p) => {
    if (isPlan(p)) return team(step('e1', 'ia1'))
    if (isReview(p)) return JSON.stringify(++reviews === 1 ? { concluido: false, avaliacao: 'falta', problemas: ['ERRO_X'], etapas: [step('n', 'ia2', [], 'correcao')] } : { concluido: true, avaliacao: 'ok' })
    return p.includes('ERRO_X') ? 'V2' : 'V1'
  })
  const { run, msg } = await r.send(conv({ mode: 'auto' }), 'Desenvolva a proposta')
  expect(run.status).toBe('done'); expect(msg.content).toBe('V2'); expect(run.reviews).toHaveLength(2)
  expect(r.calls.filter((x) => isReview(x.prompt)).map((x) => x.id)).toEqual(['b', 'a'])
  expect(r.calls.find((x) => x.prompt.includes('FAZER_n'))!.prompt).toContain('V1')
})

const never: Handler = (_id, p) => isPlan(p) ? team(step('e1', 'ia1')) : isReview(p) ? JSON.stringify({ concluido: false, problemas: ['x'], etapas: [step('n', 'ia1')] }) : 'V'
it('para no limite de revisões, mantém o melhor resultado e pode continuar', async () => {
  const r = rig(never, { limits: { maxSteps: 50, maxCycles: 2, maxCostUSD: 100, maxMinutes: 5, maxParallel: 2 } })
  const c = conv({ mode: 'auto' })
  const { run, msg } = await r.send(c, 'Crie algo')
  expect(run.status).toBe('limit'); expect(run.reason).toMatch(/revisões/); expect(msg.content).toBe('V')
  const again = r.ended(); r.e.resume(c, run.id)
  expect((await again).run.status).toBe('limit'); expect(run.cycle).toBeGreaterThan(2)
})
it('para no limite de etapas', async () => {
  const { run } = await rig(never, { limits: { maxSteps: 3, maxCycles: 20, maxCostUSD: 100, maxMinutes: 5, maxParallel: 2 } }).send(conv({ mode: 'auto' }), 'Crie algo')
  expect(run.status).toBe('limit'); expect(run.reason).toMatch(/etapas/); expect(run.stepsRun).toBe(3)
})
it('nunca ultrapassa o orçamento, nem em paralelo', async () => {
  const r = rig(async (_i, p) => { if (isPlan(p)) return team(...[1, 2, 3, 4, 5].map((n) => step(`e${n}`, 'ia1'))); await sleep(5); return isReview(p) ? '{"concluido":false,"problemas":["x"],"etapas":[]}' : 'V' },
    { limits: { maxSteps: 90, maxCycles: 20, maxCostUSD: 0.2, maxMinutes: 5, maxParallel: 5 } })
  const { run } = await r.send(conv({ mode: 'auto' }), 'Crie algo')
  expect(run.status).toBe('limit'); expect(run.reason).toMatch(/orçamento/); expect(run.cost).toBeLessThanOrEqual(0.2)
})

it('plano manual espera aprovação e respeita a edição', async () => {
  const r = rig((_i, p) => isPlan(p) ? team(step('e1', 'ia1'), step('e2', 'ia1', ['e1']), step('e3', 'ia1', ['e2'])) : `R${/FAZER_(e\d)/.exec(p)?.[1]}`, { approvePlan: true })
  const c = conv()
  r.e.send(c, 'Crie algo', [])
  while (Object.values(c.runs)[0].status !== 'awaiting') await sleep(5)
  expect(r.calls).toHaveLength(1)
  const run = Object.values(c.runs)[0]
  const end = r.ended()
  r.e.approve(c, run.id, run.steps.filter((s) => s.id !== 'c1e2').map((s) => ({ ...s, aiId: 'b' })))
  await end
  expect(run.steps.map((s) => [s.id, s.aiId, s.dependsOn])).toEqual([['c1e1', 'b', []], ['c1e3', 'b', ['c1e1']]])
  expect(r.calls.at(-1)!.prompt).toContain('Re1')
})

it('pausa, recebe orientação, retoma, interrompe e assume o controle', async () => {
  const plan = team(step('e1', 'ia1'), step('e2', 'ia2', ['e1']), step('e3', 'ia1', ['e2']))
  const r = rig(async (_i, p, sig) => { if (isPlan(p)) return plan; for (let i = 0; i < 8 && !sig.aborted; i++) await sleep(5); return 'ok' })
  const c = conv()
  let end = r.send(c, 'Crie algo')
  const run = Object.values(c.runs)[0]
  while (run.steps[0]?.status !== 'running') await sleep(2)
  r.e.pause(c.id)
  while (run.steps[0].status === 'running') await sleep(2)
  await sleep(50) // tempo de sobra para a próxima começar, se a pausa não valesse
  expect(run.steps.map((s) => s.status)).toEqual(['done', 'pending', 'pending'])
  r.e.guide(c.id, 'USE_AZUL'); r.e.resume(c, run.id)
  while (run.steps[1].status !== 'running') await sleep(2)
  expect(r.calls.at(-1)!.prompt).toContain('USE_AZUL')
  r.e.takeOver(c.id)
  while (r.e.isActive(c.id)) await sleep(2)
  expect(run.status).toBe('awaiting'); expect(run.steps[1].status).toBe('pending')
  end = r.ended(); r.e.approve(c, run.id, run.steps)
  while (run.steps[1].status !== 'running') await sleep(2)
  r.e.stop(c.id); await end
  expect(run.status).toBe('stopped')
  end = r.ended(); r.e.resume(c, run.id); await end
  expect(run.status).toBe('done')
})

it('quando uma IA falha, outra assume; se todas falham, o erro aparece', async () => {
  const ok = await rig((id) => { if (id === 'a') throw new Error('caiu'); return 'salvo' }).send(conv(), 'Oi')
  expect(ok.msg.content).toBe('salvo'); expect(ok.run.steps[0].note).toMatch(/A falhou; B assumiu/)
  const bad = await rig(() => { throw new Error('caiu') }).send(conv(), 'Oi')
  expect(bad.run.status).toBe('error'); expect(bad.run.reason).toBe('A: caiu\nB: caiu')
})

it('interpreta planos imperfeitos sem quebrar', () => {
  const ais = [ai('a'), ai('b')]
  const s = parseSteps([{ id: 1, instrucao: 'x', ia: 'ia9', depende: [2, 'nada'] }, { id: 2, titulo: 'y', ia: 'ia2', depende: [1] }, null, {}], ais, 1, 9)
  expect(s.map((x) => x.dependsOn)).toEqual([[], ['c1e1']])
  expect(ensureSingleFinal(parseSteps([step('1', 'ia1'), step('2', 'ia2')], ais, 1, 9), 'a', 1).at(-1)!.dependsOn).toHaveLength(2)
  expect(extractJSON('nada {x} {"a":"}{"} fim')).toEqual({ a: '}{' })
  expect(extractOutput('A\n````arquivo=p.md\n```js\n1\n```\n````\nB').files).toEqual([{ name: 'p.md', content: '```js\n1\n```\n' }])
})

it('limite diário: a IA perto do fim é poupada, no fim cede a vez, e sem ninguém avisa', async () => {
  const r = rig(() => 'ok', { ais: [ai('a', { dailyTokens: 10_000 }), ai('b')] })
  await r.send(conv(), 'Oi'); expect(r.calls.at(-1)!.id).toBe('a')
  r.meter.add('a', 6_500)
  await r.send(conv(), 'Oi'); expect(r.calls.at(-1)!.id).toBe('b')
  r.meter.add('a', 5_000)
  await r.send(conv({ participants: ['a', 'b'] }), 'Crie algo'); expect(r.calls.some((c) => c.id === 'a' && r.calls.indexOf(c) > 1)).toBe(false)
  expect(() => r.e.send(conv({ participants: ['a'] }), 'Oi', [])).toThrow(/limite diário/)
})

it('sem crédito em nenhuma: mostra as duas causas e tentar de novo consulta as duas', async () => {
  let paid = false
  const r = rig(() => { if (!paid) throw describeStatus(400, 'Your credit balance is too low'); return 'ok' }, { ais: [ai('a', { catalogId: 'openai' }), ai('b')] })
  const c = conv()
  const { run } = await r.send(c, 'Oi')
  expect(run.noCredit).toEqual(['openai', 'anthropic']); expect(run.reason).toMatch(/^A: sem crédito.*\nB: sem crédito/)
  paid = true
  const end = r.ended(); r.e.resume(c, run.id); await end
  expect(run.status).toBe('done'); expect(run.noCredit).toBeUndefined(); expect(r.calls.at(-1)!.id).toBe('a')
})

it('sem saldo ou no limite do provedor, a IA fica de fora das próximas chamadas', async () => {
  const r = rig((id) => { if (id === 'a') throw describeStatus(429, 'You exceeded your current quota'); return 'salvo' })
  expect((await r.send(conv(), 'Oi')).msg.content).toBe('salvo')
  expect(r.meter.usage(r.st.ais[0]).level).toBe('blocked')
  await r.send(conv(), 'Oi'); expect(r.calls.map((c) => c.id)).toEqual(['a', 'b', 'b'])
  expect(describeStatus(undefined, 'You have no credits remaining. Add credits to continue using the API [credit_balance_exhausted]')).toMatchObject({ noCredit: true, message: expect.stringMatching(/^sem crédito/) })
  expect((describeStatus(400, 'Your credit balance is too low') as AIError).waitMs).toBe(900_000)
  expect(describeStatus(400, 'campo inválido').waitMs).toBe(0)
})

it('imagem: pedido direto gera uma, conta na cota e avisa quando acaba', async () => {
  const r = rig(() => 'ok', { ais: [ai('a'), ai('b', { imageModel: 'img', dailyImages: 1 })] })
  const { msg, run } = await r.send(conv(), 'Crie uma imagem de um gato azul')
  expect(r.calls.map((c) => c.id)).toEqual(['b']); expect(r.calls[0].prompt).toContain('gato azul')
  expect(msg.images).toHaveLength(1); expect(msg.content).toContain('![[NEXUS AI/'); expect(run.cost).toBeCloseTo(0.05)
  expect(() => r.e.send(conv(), 'Crie uma imagem de um cachorro', [])).toThrow(/cota de imagens/)
})

it('imagem dentro de um plano vai para quem desenha; o excedente da cota vira descrição', async () => {
  const r = rig((_i, p) => isPlan(p) ? team(step('e1', 'ia1', [], 'imagem'), step('e2', 'ia1', [], 'imagem'), step('e3', 'ia1', ['e1', 'e2'])) : 'TEXTO',
    { ais: [ai('a'), ai('b', { imageModel: 'img', dailyImages: 1 })] })
  const { run, msg } = await r.send(conv(), 'Crie uma campanha com duas artes e escreva os textos')
  expect(run.steps.map((s) => [s.kind, s.aiId])).toEqual([['imagem', 'b'], ['criacao', 'a'], ['criacao', 'a']])
  expect(msg.images).toHaveLength(1); expect(msg.content).toMatch(/^TEXTO/)
})

it('IA poupada recebe menos material e menos raciocínio fora do trabalho pesado', async () => {
  const r = rig((_i, p) => isPlan(p) ? team(step('e1', 'ia1'), step('e2', 'ia2', ['e1'], 'pesquisa'), step('e3', 'ia2', ['e1'], 'codigo'), step('e4', 'ia1', ['e2', 'e3'])) : p.includes('FAZER_e1') ? 'x'.repeat(50_000) : 'ok',
    { ais: [ai('a'), ai('b', { use: 'poupar' })] })
  await r.send(conv(), 'Crie algo')
  const [light, code] = ['e2', 'e3'].map((k) => r.calls.find((c) => c.prompt.includes(`FAZER_${k}`))!)
  expect(light.prompt.length).toBeLessThan(25_000); expect(light.req.quick).toBe(true); expect(light.req.system).toContain('poupar')
  expect(code.prompt.length).toBeGreaterThan(50_000); expect(code.req.quick).toBe(false)
})

it('o histórico de gastos bate com o custo da execução e guarda uso sem preço', async () => {
  const r = rig(() => 'ok')
  const { run } = await r.send(conv(), 'Oi')
  const day = Object.values(r.ledger.data)[0]
  expect(run.cost).toBeGreaterThan(0)
  expect(Object.values(day).reduce((t, s) => t + s.cost, 0)).toBeCloseTo(run.cost)
  expect(Object.values(day).reduce((t, s) => t + s.tokens, 0)).toBe(run.tokens)
  r.ledger.add({ id: 'z', name: 'Z' }, null, 10)
  expect(day.z).toMatchObject({ cost: 0, tokens: 10, unpriced: true })
})
