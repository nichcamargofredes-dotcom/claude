import { randomUUID } from 'node:crypto'
import type {
  AIConfig, Attachment, Conversation, GeneratedImage, MemoryRef, Message, Mode, Project, Run, RunStatus, Settings, Step
} from '@shared/types'
import type { ChatRequest, ChatResult, ChatTurn, Part } from '../ai/types'
import { costOf, estimateRequest, estimateTokens } from './cost'
import { ensureSingleFinal, extractJSON, extractOutput, leaves, parseSteps } from './parse'
import type { Meter } from '../meter'
import { AIError, type Drawing } from '../ai/types'
import { byUse, pick, spare, wantsImage } from './route'
import { fold } from '../vault/search'
import { OUTPUT_PROTOCOL, baseSystem, guidanceBlock, plannerPrompt, reviewerPrompt, stepPrompt, today } from './prompts'

export interface EngineDeps {
  settings(): Settings
  project(id: string | null): Project | null
  call(ai: AIConfig, req: ChatRequest, onDelta: (t: string) => void, signal: AbortSignal): Promise<ChatResult>
  draw(ai: AIConfig, prompt: string, signal: AbortSignal): Promise<Drawing>
  saveImage(conv: Conversation, name: string, data: Buffer): Promise<GeneratedImage>
  meter: Meter
  /** Registra o gasto no histórico. */
  spent?(ai: AIConfig, cost: number | null, tokens: number, images: number): void
  /** Trechos relevantes do Vault, já limitados em tamanho. */
  recall(query: string, conv: Conversation): Promise<{ text: string; refs: MemoryRef[] }>
  /** Instruções permanentes escritas pela pessoa no Vault. */
  userInstructions(): Promise<string>
  projectContext(p: Project): Promise<string>
  loadAttachment(a: Attachment): Promise<Part>
  changed(conv: Conversation): void
  delta(convId: string, runId: string, stepId: string, text: string): void
  /** Chamado quando a execução termina. Não bloqueia o chat. */
  finished(conv: Conversation, run: Run, msg: Message, files: { name: string; content: string }[]): void
}

class LimitReached extends Error {}
class TakenOver extends Error {}

interface Active {
  conv: Conversation
  run: Run
  abort: AbortController
  paused: boolean
  reserved: number
  limit: string | null
  wake: () => void
  waiting: Promise<void>
  context: string
  memory: MemoryRef[]
  system: Map<string, string>
  parts: Part[]
  tick: NodeJS.Timeout
  lastTick: number
}

const MAX_OUT = 16_000
const MIN_OUT = 1_500
const HISTORY_CHARS = 60_000
/** Reserva no orçamento para cada imagem, acima do custo usual da qualidade média. */
const IMAGE_RESERVE = 0.25
const ECONOMY = '\nEsta pessoa quer poupar o seu uso: seja denso e breve, sem repetir o pedido nem o material recebido.'
/** Pedidos que costumam valer um plano. Aplicado ao texto sem acentos. */
const TASK = /\b(cri(e|a|ar|em)|desenvolv\w*|analis(e|a|ar|em)|pesquis(e|a|ar)|compar(e|a|ar)|escrev\w*|elabor\w*|planej(e|a|ar)|plano|revis(e|a|ar)|projet(e|ar)|constru(a|ir)|fa(ca|z|zer)|mont(e|a|ar)|resum(a|ir)|relatorio|estud(e|ar)|investig\w*|prepar(e|a|ar)|organiz(e|a|ar)|otimiz\w*|corrij\w*|corrigir|melhor(e|ar)|estrategia)\b/

export const uid = () => randomUUID().replace(/-/g, '').slice(0, 12)
const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max)}\n[… trecho cortado: ${s.length - max} caracteres]`)

export class Engine {
  private active = new Map<string, Active>()
  constructor(private deps: EngineDeps) {}

  isActive(convId: string) { return this.active.has(convId) }

  private participants(conv: Conversation): AIConfig[] {
    const on = this.deps.settings().ais.filter((a) => a.enabled)
    const chosen = conv.participants?.length ? on.filter((a) => conv.participants!.includes(a.id)) : on
    const levels = new Map(chosen.map((a) => [a.id, this.deps.meter.usage(a).level]))
    const within = chosen.filter((a) => levels.get(a.id) !== 'out')
    const free = within.filter((a) => levels.get(a.id) !== 'blocked')
    // Perto do limite diário, a IA passa a ser poupada. Se todas estiverem bloqueadas pelo provedor, vale tentar assim mesmo.
    return (free.length ? free : within).map((a) => (levels.get(a.id) === 'low' ? { ...a, use: 'poupar' as const } : a))
  }

  /** Registra a mensagem e inicia a execução. Resolve assim que a execução começou, não quando termina. */
  send(conv: Conversation, text: string, attachments: Attachment[]): void {
    if (this.active.has(conv.id)) throw new Error('Esta conversa já está em execução.')
    const ais = this.participants(conv)
    const all = this.deps.settings().ais
    if (!ais.length) throw new Error(!all.length ? 'Adicione uma IA para começar.'
      : all.some((x) => x.enabled && (!conv.participants?.length || conv.participants.includes(x.id)))
        ? 'O limite diário de tokens foi atingido. Aumente o limite nas configurações ou inclua outra IA.' : 'Nenhuma das IAs escolhidas está ativa.')
    const picture = wantsImage(text) && text.length < 400 && (fold(text).match(new RegExp(TASK, 'g'))?.length ?? 0) <= 1
    const artist = this.artists(ais)[0]
    if (picture && !artist && ais.some((x) => x.imageModel)) throw new Error('A cota de imagens de hoje acabou. Aumente o limite nas configurações ou tente amanhã.')
    const drawNow = picture && !!artist && !attachments.length

    // Um plano deixado sem resposta é encerrado quando a conversa segue em frente.
    for (const r of Object.values(conv.runs)) if (r.status === 'awaiting') { r.status = 'stopped'; r.reason = 'Plano descartado.' }

    const now = Date.now()
    const user: Message = { id: uid(), role: 'user', content: text, at: now, ...(attachments.length ? { attachments } : {}) }
    const run: Run = {
      id: uid(), goalMessageId: user.id, goal: text, mode: conv.mode, direct: drawNow || this.isSimple(conv, ais, text, attachments),
      participants: ais.map((a) => a.id), status: 'planning', steps: [], reviews: [], guidance: [], cycle: 1,
      cost: 0, costPartial: false, tokens: 0, calls: 0, stepsRun: 0, startedAt: now, activeMs: 0,
      base: { cost: 0, steps: 0, cycles: 0, ms: 0 }
    }
    if (!conv.messages.length) {
      conv.title = text.replace(/\s+/g, ' ').trim().slice(0, 60) || attachments[0]?.name || 'Nova conversa'
      conv.objective = text.trim()
    }
    conv.messages.push(user, { id: uid(), role: 'ai', content: '', at: now, runId: run.id })
    conv.runs[run.id] = run
    if (run.direct) {
      run.steps = [drawNow ? { ...this.directStep(artist.id, text), title: 'Criar a imagem', kind: 'imagem', web: false } : this.directStep(this.coordinator(ais, text).id, text)]
      run.status = 'running'
    }
    this.launch(conv, run)
  }

  private artists(ais: AIConfig[]) { return ais.filter((a) => this.deps.meter.imagesLeft(a) > 0) }

  /** Etapas de imagem só ficam com quem gera imagens e dentro da cota; as que sobram viram uma descrição em texto. */
  private assignImages(steps: Step[], ais: AIConfig[]): Step[] {
    const artist = this.artists(ais)[0]
    let left = artist ? Math.min(4, this.deps.meter.imagesLeft(artist)) : 0
    return steps.map((s) => {
      if (s.kind !== 'imagem') return s
      if (left-- > 0) return { ...s, aiId: artist.id, web: false }
      return { ...s, kind: 'criacao', instruction: `Descreva em texto a imagem pedida, avisando que ela não foi gerada:\n${s.instruction}`, note: 'Sem cota para gerar esta imagem.' }
    })
  }

  /** Evita uma chamada de planejamento quando ela não mudaria nada. */
  private isSimple(conv: Conversation, ais: AIConfig[], text: string, attachments: Attachment[]): boolean {
    const small = text.length < 140 && !attachments.length && !TASK.test(fold(text))
    if (conv.mode === 'manual' && ais.length === 1) return true
    if (conv.mode === 'manual' && conv.participants && conv.participants.length > 1) return false
    return small
  }

  private directStep(aiId: string, goal: string): Step {
    const web = !!this.ai(aiId)?.web
    return {
      id: 'c1e1', title: 'Responder', instruction: goal, aiId, dependsOn: [], kind: 'criacao', web,
      status: 'pending', output: '', cycle: 1
    }
  }

  /** A IA fixada pela pessoa ou, no automático, a mais adequada ao pedido. */
  private coordinator(ais: AIConfig[], text = '') {
    const id = this.deps.settings().coordinatorId
    return ais.find((a) => a.id === id) ?? pick(ais, text)
  }
  private ai(id: string) { return this.deps.settings().ais.find((a) => a.id === id) }

  private message(conv: Conversation, run: Run) { return conv.messages.find((m) => m.runId === run.id)! }

  private set(a: Active, status: RunStatus) {
    a.run.status = status
    this.deps.changed(a.conv)
  }

  private launch(conv: Conversation, run: Run) {
    let wake = () => {}
    const a: Active = {
      conv, run, abort: new AbortController(), paused: false, reserved: 0, limit: null,
      wake: () => wake(), waiting: Promise.resolve(), context: '', memory: [], system: new Map(), parts: [],
      lastTick: Date.now(), tick: undefined as unknown as NodeJS.Timeout
    }
    const arm = () => { a.waiting = new Promise<void>((r) => { wake = () => { r(); arm() } }) }
    arm()
    a.tick = setInterval(() => this.clock(a), 500)
    this.active.set(conv.id, a)
    conv.updatedAt = Date.now()
    this.deps.changed(conv)
    void this.execute(a)
  }

  private clock(a: Active) {
    const now = Date.now()
    if (a.run.status !== 'paused') a.run.activeMs += now - a.lastTick
    a.lastTick = now
    const { maxMinutes } = this.deps.settings().limits
    if (!a.limit && a.run.activeMs - a.run.base.ms > maxMinutes * 60_000) {
      a.limit = `Limite de tempo atingido (${maxMinutes} min).`
      a.abort.abort(new LimitReached(a.limit))
      a.wake()
    }
  }

  private async execute(a: Active) {
    const { conv, run } = a
    let end: { status: RunStatus; reason?: string } = { status: 'done' }
    try {
      await this.prepare(a)
      if (!run.steps.length) {
        await this.plan(a)
        await this.gate(a)
        if (!run.direct && run.mode === 'manual' && this.deps.settings().approvePlan) {
          end = { status: 'awaiting' }
          return
        }
      }
      for (;;) {
        this.set(a, a.paused ? 'paused' : 'running')
        await this.runSteps(a)
        if (run.direct || run.mode === 'manual') break
        if (!(await this.review(a))) break
      }
    } catch (e) {
      const cause = a.abort.signal.aborted ? a.abort.signal.reason : e
      if (cause instanceof TakenOver) end = { status: 'awaiting', reason: 'Você assumiu o controle. Ajuste as etapas e continue.' }
      else if (cause instanceof LimitReached || a.limit) end = { status: 'limit', reason: a.limit ?? (cause as Error).message }
      else if (a.abort.signal.aborted) end = { status: 'stopped', reason: 'Interrompido por você.' }
      else end = { status: 'error', reason: (cause as Error).message || 'Falha inesperada.' }
    } finally {
      clearInterval(a.tick)
      for (const s of run.steps) if (s.status === 'running') s.status = 'pending'
      this.active.delete(conv.id)
      run.status = end.status
      run.reason = end.reason
      conv.updatedAt = Date.now()
      if (end.status === 'awaiting') this.deps.changed(conv)
      else this.finish(a)
    }
  }

  private finish(a: Active) {
    const { conv, run } = a
    run.endedAt = Date.now()
    const msg = this.message(conv, run)
    msg.at = run.endedAt
    const best = this.bestResult(run)
    let files: { name: string; content: string }[] = []
    if (best) {
      const out = extractOutput(best.output)
      const ai = this.ai(best.aiId)
      Object.assign(msg, { content: out.text, aiId: best.aiId, aiName: ai?.name, model: ai?.model })
      msg.memorized = out.memories.length ? out.memories : undefined
      files = run.status === 'stopped' || run.status === 'error' ? [] : out.files
    }
    const images = run.steps.flatMap((s) => (s.image ? [s.image] : []))
    if (images.length) {
      msg.images = images
      // O Obsidian mostra a imagem dentro da nota da conversa.
      msg.content = [run.direct ? '' : msg.content, ...images.flatMap((x) => (x.path ? [`![[${x.path}]]`] : run.direct ? [`Imagem criada: ${x.name}`] : []))].filter(Boolean).join('\n\n')
    }
    msg.memory = a.memory.length ? a.memory : undefined
    this.deps.changed(conv)
    this.deps.finished(conv, run, msg, files)
  }

  /** O resultado mais recente que serve como resposta: a etapa final concluída ou, na falta, a última com texto. */
  private bestResult(run: Run): Step | undefined {
    const done = run.steps.filter((s) => s.status === 'done' && s.output.trim())
    const finals = leaves(run.steps).filter((s) => done.includes(s))
    if (finals.length) return finals[finals.length - 1]
    if (run.direct) return run.steps.find((s) => s.output.trim())
    return done[done.length - 1]
  }

  // ───────────────────────── contexto ─────────────────────────

  private async prepare(a: Active) {
    const { conv, run } = a
    const project = this.deps.project(conv.projectId)
    const goalMsg = conv.messages.find((m) => m.id === run.goalMessageId)
    const [memory, instructions, projectText, parts] = await Promise.all([
      this.deps.recall(run.goal, conv).catch(() => ({ text: '', refs: [] as MemoryRef[] })),
      this.deps.userInstructions().catch(() => ''),
      project ? this.deps.projectContext(project) : Promise.resolve(''),
      Promise.all((goalMsg?.attachments ?? []).map((x) => this.deps.loadAttachment(x)))
    ])
    a.memory = memory.refs
    a.parts = parts
    const memoryBlock = memory.text ? `<memoria_do_vault>\n${memory.text}\n</memoria_do_vault>\n` : ''
    if (run.direct) a.context = memoryBlock
    else {
      const recent = conv.messages.slice(0, conv.messages.findIndex((m) => m.id === run.goalMessageId))
        .filter((m) => m.content).slice(-8)
        .map((m) => `${m.role === 'user' ? 'Pessoa' : m.aiName ?? 'IA'}: ${cut(m.content, 3000)}`).join('\n\n')
      a.context = `${recent ? `<conversa_recente>\n${recent}\n</conversa_recente>\n` : ''}${memoryBlock}`
    }
    for (const ai of this.deps.settings().ais) a.system.set(ai.id, baseSystem(ai, instructions, projectText))
    a.abort.signal.throwIfAborted()
  }

  private history(a: Active, max: number): ChatTurn[] {
    const { conv, run } = a
    const idx = conv.messages.findIndex((m) => m.id === run.goalMessageId)
    const turns: ChatTurn[] = []
    let size = 0
    for (let i = idx - 1; i >= 0; i--) {
      const m = conv.messages[i]
      if (!m.content) continue
      size += m.content.length
      if (size > max) break
      const names = m.attachments?.length ? `\n[anexos enviados nesta mensagem: ${m.attachments.map((x) => x.name).join(', ')}]` : ''
      turns.unshift({ role: m.role === 'user' ? 'user' : 'assistant', parts: [{ type: 'text', text: m.content + names }] })
    }
    while (turns[0]?.role === 'assistant') turns.shift()
    return turns
  }

  // ───────────────────────── chamadas ─────────────────────────

  /** Toda chamada passa por aqui: reserva o pior custo possível antes, contabiliza o real depois. */
  private async call(a: Active, ai: AIConfig, req: ChatRequest, onDelta: (t: string) => void): Promise<ChatResult & { cost: number | null }> {
    const { run } = a
    const { maxCostUSD } = this.deps.settings().limits
    const estIn = estimateRequest(req)
    let worst = 0
    if (ai.priceIn !== null && ai.priceOut !== null && (ai.priceIn > 0 || ai.priceOut > 0)) {
      const inCost = (estIn * ai.priceIn * 1.25) / 1e6
      for (;;) {
        a.abort.signal.throwIfAborted()
        const left = maxCostUSD - (run.cost - run.base.cost) - a.reserved - inCost
        const afford = ai.priceOut > 0 ? Math.floor((left * 1e6) / ai.priceOut) : left >= 0 ? req.maxTokens : 0
        if (afford >= Math.min(MIN_OUT, req.maxTokens)) {
          req = { ...req, maxTokens: Math.min(req.maxTokens, afford) }
          break
        }
        if (a.reserved <= 1e-12) {
          a.limit = `Limite de orçamento atingido (US$ ${maxCostUSD.toFixed(2)}).`
          throw new LimitReached(a.limit)
        }
        await a.waiting
      }
      worst = inCost + (req.maxTokens * ai.priceOut) / 1e6
    }
    const day = this.deps.meter.tokensLeft(ai)
    if (day <= 0) throw new AIError(`${ai.name} atingiu o limite diário de tokens.`)
    if (Number.isFinite(day)) req = { ...req, maxTokens: Math.min(req.maxTokens, Math.max(MIN_OUT, Math.floor(day - estIn))) }
    a.reserved += worst
    run.calls++
    let produced = 0
    try {
      const res = await this.deps.call(ai, req, (t) => { produced += t.length; onDelta(t) }, a.abort.signal)
      const cost = costOf(ai, res.usage)
      this.charge(run, ai, cost, res.usage.input + res.usage.cached + res.usage.cacheWrite + res.usage.output)
      this.deps.meter.add(ai.id, res.usage.input + res.usage.cacheWrite + res.usage.output)
      this.deps.meter.unblock(ai.id)
      return { ...res, cost }
    } catch (e) {
      this.refused(run, ai, e)
      // O provedor cobra o que já foi gerado, mesmo em chamadas interrompidas.
      if (produced) {
        const out = estimateTokens(produced)
        this.charge(run, ai, costOf(ai, { input: estIn, cached: 0, cacheWrite: 0, output: out, searches: 0 }), estIn + out)
        this.deps.meter.add(ai.id, estIn + out)
      }
      throw e
    } finally {
      a.reserved = Math.max(0, a.reserved - worst)
      a.wake()
    }
  }

  private async draw(a: Active, ai: AIConfig, step: Step): Promise<number> {
    const { run, conv } = a
    const { maxCostUSD } = this.deps.settings().limits
    while (maxCostUSD - (run.cost - run.base.cost) - a.reserved < IMAGE_RESERVE) {
      a.abort.signal.throwIfAborted()
      if (a.reserved <= 1e-12) {
        a.limit = `Limite de orçamento atingido (US$ ${maxCostUSD.toFixed(2)}).`
        throw new LimitReached(a.limit)
      }
      await a.waiting
    }
    if (this.deps.meter.imagesLeft(ai) <= 0) throw new AIError('A cota de imagens de hoje acabou.')
    a.reserved += IMAGE_RESERVE
    run.calls++
    this.deps.meter.add(ai.id, 0, 1)
    try {
      const base = step.dependsOn.map((d) => run.steps.find((s) => s.id === d)?.output ?? '').filter(Boolean).map((t) => cut(t, 4000)).join('\n\n')
      const img = await this.deps.draw(ai, [step.instruction, base && `Contexto:\n${base}`, guidanceBlock(run)].filter(Boolean).join('\n\n'), a.abort.signal)
      this.charge(run, ai, img.cost, img.tokens, 1)
      step.image = await this.deps.saveImage(conv, run.direct ? run.goal : step.title, img.data)
      step.output = `Imagem criada: ${step.image.name}`
      return img.cost
    } catch (e) {
      if (!step.image) this.deps.meter.add(ai.id, 0, -1)
      this.refused(run, ai, e)
      throw e
    } finally {
      a.reserved = Math.max(0, a.reserved - IMAGE_RESERVE)
      a.wake()
    }
  }

  private refused(run: Run, ai: AIConfig, e: unknown) {
    if (!(e instanceof AIError)) return
    if (e.waitMs) this.deps.meter.block(ai.id, e.waitMs)
    if (e.noCredit) run.noCredit = [...new Set([...(run.noCredit ?? []), ai.catalogId])]
  }

  private charge(run: Run, ai: AIConfig, cost: number | null, tokens: number, images = 0) {
    this.deps.spent?.(ai, cost, tokens, images)
    run.tokens += tokens
    if (cost === null) run.costPartial = true
    else run.cost += cost
  }

  /** Pede um JSON; tenta a próxima IA se uma falhar e devolve null se ninguém produzir JSON válido. */
  private async askJSON(a: Active, order: AIConfig[], prompt: string, web = false) {
    const errors: string[] = []
    for (const ai of order.slice(0, 2)) {
      try {
        const res = await this.call(a, ai, {
          system: 'Você é um coordenador preciso. Responda somente com o JSON pedido.',
          turns: [{ role: 'user', parts: [...a.parts, { type: 'text', text: prompt }] }],
          maxTokens: 8000, quick: true, web
        }, () => {})
        const json = extractJSON(res.text)
        if (json) return { json, ai }
      } catch (e) {
        if (a.abort.signal.aborted || e instanceof LimitReached) throw e
        errors.push(`${ai.name}: ${(e as Error).message}`)
      }
    }
    if (errors.length) throw new Error(errors.join('\n'))
    return null
  }

  // ───────────────────────── planejar, executar, avaliar ─────────────────────────

  private async plan(a: Active) {
    const { run, conv } = a
    const limits = this.deps.settings().limits
    const ais = this.participants(conv)
    const lead = this.coordinator(ais)
    const mustUseAll = !!conv.participants && conv.participants.length > 1
    const out = ais.length === 1 && run.mode === 'manual' ? null : await this.askJSON(a, [lead, ...byUse(ais.filter((x) => x !== lead))], plannerPrompt({
      goal: run.goal, context: a.context, ais, mode: run.mode, maxSteps: Math.min(6, limits.maxSteps), mustUseAll,
      images: Math.max(0, ...ais.map((x) => this.deps.meter.imagesLeft(x)))
    }))
    const planned = out?.json.modo === 'equipe' ? parseSteps(out.json.etapas, ais, 1, limits.maxSteps) : []
    // Quando a pessoa escolhe as IAs da conversa, a divisão proposta entre elas é mantida.
    const steps = this.assignImages(mustUseAll ? planned : spare(planned, ais), ais)
    if (steps.length) {
      run.steps = ensureSingleFinal(steps, lead.id, 1)
    } else {
      const n = Number(/\d+/.exec(String(out?.json.responsavel ?? ''))?.[0] ?? 0)
      run.direct = true
      const fit = pick(ais, run.goal)
      const said = ais[n - 1] ?? fit
      run.steps = [this.directStep((said.use === 'poupar' ? fit : said).id, run.goal)]
      await this.prepare(a)
    }
    const title = out?.json.titulo
    if (typeof title === 'string' && title.trim() && conv.messages.length <= 2) conv.title = title.trim().slice(0, 80)
  }

  /** Espera enquanto pausado; lança se interrompido. */
  private async gate(a: Active) {
    while (a.paused && !a.abort.signal.aborted) await a.waiting
    a.abort.signal.throwIfAborted()
  }

  private async runSteps(a: Active) {
    const { run } = a
    const running = new Map<string, Promise<void>>()
    try {
      for (;;) {
        await this.gate(a)
        const limits = this.deps.settings().limits
        const byId = new Map(run.steps.map((s) => [s.id, s]))
        for (const s of run.steps) {
          if (s.status === 'pending' && s.dependsOn.some((d) => ['error', 'skipped'].includes(byId.get(d)!.status))) {
            s.status = 'skipped'
            s.note = 'Dependia de uma etapa que falhou.'
          }
        }
        const ready = run.steps.filter((s) => s.status === 'pending' && s.dependsOn.every((d) => byId.get(d)!.status === 'done'))
        for (const s of ready) {
          if (a.limit || running.size >= limits.maxParallel) break
          if (run.stepsRun - run.base.steps >= limits.maxSteps) {
            a.limit = `Limite de etapas atingido (${limits.maxSteps}).`
            break
          }
          run.stepsRun++
          running.set(s.id, this.runStep(a, s).finally(() => { running.delete(s.id); a.wake() }))
        }
        if (!running.size) {
          if (a.limit) throw new LimitReached(a.limit)
          if (!run.steps.some((s) => s.status === 'pending')) break
          continue
        }
        await a.waiting
      }
    } finally {
      await Promise.allSettled(running.values())
    }
    const failed = run.steps.find((s) => s.status === 'error')
    if (failed) throw new Error(run.direct ? failed.error : `A etapa “${failed.title}” falhou: ${failed.error}`)
  }

  private async runStep(a: Active, step: Step): Promise<void> {
    const { run, conv } = a
    step.status = 'running'
    step.startedAt = Date.now()
    step.error = undefined
    this.deps.changed(conv)

    const first = this.ai(step.aiId)
    const usable = this.participants(conv)
    const draws = step.kind === 'imagem'
    const others = byUse(draws ? this.artists(usable).filter((x) => x.id !== step.aiId) : usable.filter((x) => x.id !== step.aiId))
    // A IA prevista cede a vez se chegou ao limite depois de o plano ter sido feito.
    const level = first && this.deps.meter.usage(first).level
    const ready = first?.enabled && level !== 'out' && (level !== 'blocked' || !others.length)
    const order = [...(ready ? [usable.find((x) => x.id === first.id) ?? first] : []), ...others].slice(0, 2)
    if (first && !ready && others.length) step.note = `${first.name} está no limite; ${others[0].name} assumiu.`
    const isFinal = run.direct || !run.steps.some((s) => s.dependsOn.includes(step.id))
    const errors: string[] = []
    const error = level === 'out' ? `${first!.name} atingiu o limite diário de tokens.` : 'Nenhuma IA ativa para esta etapa.'

    for (const ai of order) {
      step.output = ''
      try {
        if (draws) {
          step.cost = await this.draw(a, ai, step)
          step.aiId = ai.id
          step.status = 'done'
          break
        }
        const req = run.direct ? this.directRequest(a, ai, step) : this.stepRequest(a, ai, step, isFinal)
        const res = await this.call(a, ai, req, (t) => {
          step.output += t
          this.deps.delta(conv.id, run.id, step.id, t)
        })
        if (!res.text.trim()) throw new Error('A IA devolveu uma resposta vazia.')
        step.output = res.text
        step.cost = res.cost ?? undefined
        step.aiId = ai.id
        if (res.truncated) step.note = 'Resposta cortada pelo limite de tamanho ou orçamento.'
        step.status = 'done'
        break
      } catch (e) {
        if (a.abort.signal.aborted || e instanceof LimitReached) {
          step.status = 'pending'
          break
        }
        errors.push(`${ai.name}: ${(e as Error).message}`)
        if (ai !== order[order.length - 1]) step.note = `${ai.name} falhou; ${order[1].name} assumiu.`
        else { step.status = 'error'; step.note = undefined; step.error = errors.join('\n') }
      }
    }
    if (!order.length) { step.status = 'error'; step.error = error }
    step.endedAt = Date.now()
    this.deps.changed(conv)
  }

  private directRequest(a: Active, ai: AIConfig, step: Step): ChatRequest {
    // Data e memória mudam a cada mensagem, por isso ficam no último turno e não invalidam o cache.
    const text = `<contexto>\nData: ${today()}\n${a.context}</contexto>\n\n${a.run.goal}`
    return {
      system: a.system.get(ai.id)! + '\n' + OUTPUT_PROTOCOL + (ai.use === 'poupar' ? ECONOMY : ''),
      turns: [...this.history(a, ai.use === 'poupar' && a.run.participants.length > 1 ? 20_000 : HISTORY_CHARS), { role: 'user', parts: [...a.parts, { type: 'text', text }] }],
      maxTokens: MAX_OUT, web: step.web && ai.web
    }
  }

  private stepRequest(a: Active, ai: AIConfig, step: Step, final: boolean): ChatRequest {
    // Poupar: menos material repassado, sem reenviar anexos já lidos por outra etapa e menos raciocínio onde ele não faz falta.
    const save = ai.use === 'poupar'
    const heavy = ['codigo', 'analise', 'correcao'].includes(step.kind)
    const whole = !save || ['codigo', 'correcao', 'revisao'].includes(step.kind)
    const results = step.dependsOn.map((d) => a.run.steps.find((s) => s.id === d)!).map((s) => ({
      step: s, by: this.ai(s.aiId)?.name ?? 'IA', text: cut(s.output, whole ? 60_000 : 20_000)
    }))
    return {
      system: a.system.get(ai.id)! + (save ? ECONOMY : ''),
      quick: save && !heavy,
      turns: [{ role: 'user', parts: [...(save && step.dependsOn.length ? [] : a.parts), { type: 'text', text: stepPrompt({ run: a.run, step, context: a.context, results, final }) }] }],
      maxTokens: save && !heavy ? 8000 : MAX_OUT, web: step.web && ai.web
    }
  }

  /** Avalia o resultado e, se preciso, acrescenta etapas de correção. Devolve true se há mais trabalho. */
  private async review(a: Active): Promise<boolean> {
    const { run, conv } = a
    const limits = this.deps.settings().limits
    await this.gate(a)
    const best = this.bestResult(run)
    if (!best) return false
    this.set(a, 'reviewing')

    const ais = this.participants(conv)
    // Quem avalia não é quem escreveu, sempre que houver outra IA.
    const order = [...byUse(ais.filter((x) => x.id !== best.aiId)), ...ais.filter((x) => x.id === best.aiId)]
    const stepsLeft = Math.max(1, Math.min(4, limits.maxSteps - (run.stepsRun - run.base.steps)))
    const out = await this.askJSON(a, order, reviewerPrompt({
      goal: run.goal, context: a.context, result: cut(best.output, 60_000), stepsLeft, ais, guidance: guidanceBlock(run),
      history: run.steps.filter((s) => s.status === 'done').map((s) => `- ${s.title} (${this.ai(s.aiId)?.name ?? 'IA'})`).join('\n')
    }))
    await this.gate(a)
    if (!out) return false

    const done = out.json.concluido === true
    const issues = Array.isArray(out.json.problemas) ? out.json.problemas.filter((x): x is string => typeof x === 'string') : []
    run.reviews.push({ cycle: run.cycle, aiId: out.ai.id, done, verdict: String(out.json.avaliacao ?? ''), issues })
    if (done) return false

    if (run.cycle - run.base.cycles >= limits.maxCycles) {
      a.limit = `Limite de revisões atingido (${limits.maxCycles}).`
      throw new LimitReached(a.limit)
    }
    run.cycle++
    const proposed = parseSteps(out.json.etapas, ais, run.cycle, stepsLeft)
    const next = conv.participants && conv.participants.length > 1 ? this.assignImages(proposed, ais) : this.assignImages(spare(proposed, ais), ais)
    if (!next.length) {
      if (!issues.length) return false
      next.push({
        id: `c${run.cycle}e1`, title: 'Corrigir o resultado', kind: 'correcao', aiId: best.aiId, dependsOn: [], web: false,
        instruction: `Corrija estes pontos e entregue a versão final completa:\n${issues.map((i) => `- ${i}`).join('\n')}`,
        status: 'pending', output: '', cycle: run.cycle
      })
    }
    const fixed = ensureSingleFinal(next, this.coordinator(ais).id, run.cycle)
    for (const s of fixed) if (!s.dependsOn.length) s.dependsOn = [best.id]
    // A etapa que entrega a versão corrigida também precisa conhecer os problemas apontados.
    const last = leaves(fixed)[0]
    if (issues.length) last.instruction += `\n\nProblemas apontados na avaliação:\n${issues.map((i) => `- ${i}`).join('\n')}`
    if (!last.dependsOn.includes(best.id)) last.dependsOn.unshift(best.id)
    run.steps.push(...fixed)
    return true
  }

  // ───────────────────────── controle ─────────────────────────

  pause(convId: string) {
    const a = this.active.get(convId)
    if (!a || a.run.direct) return
    a.paused = true
    this.set(a, 'paused')
  }

  /** Retoma uma pausa ou recomeça do ponto em que a execução parou, com novos limites. */
  resume(conv: Conversation, runId: string) {
    const a = this.active.get(conv.id)
    if (a) {
      if (!a.paused) return
      a.paused = false
      this.set(a, 'running')
      a.wake()
      return
    }
    const run = conv.runs[runId]
    if (!run || run.status === 'done') return
    this.restart(conv, run)
  }

  private restart(conv: Conversation, run: Run) {
    for (const s of run.steps) if (s.status !== 'done') Object.assign(s, { status: 'pending', error: undefined, note: undefined })
    run.base = { cost: run.cost, steps: run.stepsRun, cycles: run.cycle - 1, ms: run.activeMs }
    run.reason = undefined
    run.noCredit = undefined
    // Continuar é um pedido explícito: vale tentar de novo quem tinha sido recusado.
    for (const id of run.participants) this.deps.meter.unblock(id)
    run.endedAt = undefined
    run.status = run.steps.length ? 'running' : 'planning'
    this.launch(conv, run)
  }

  stop(convId: string) {
    const a = this.active.get(convId)
    if (!a) return
    a.abort.abort(new Error('stop'))
    a.wake()
  }

  /** Interrompe o que está em andamento e devolve o plano para edição. */
  takeOver(convId: string) {
    const a = this.active.get(convId)
    if (!a || a.run.direct || !a.run.steps.length) return
    a.run.mode = 'manual'
    a.conv.mode = 'manual'
    a.abort.abort(new TakenOver())
    a.wake()
  }

  guide(convId: string, text: string) {
    const a = this.active.get(convId)
    if (!a) throw new Error('Não há execução em andamento.')
    a.run.guidance.push(text)
    this.deps.changed(a.conv)
  }

  /** Aplica o plano revisado pela pessoa. Etapas concluídas não podem ser alteradas. */
  approve(conv: Conversation, runId: string, edited: Step[]) {
    const run = conv.runs[runId]
    if (!run || run.status !== 'awaiting' || this.active.has(conv.id)) return
    const done = run.steps.filter((s) => s.status === 'done')
    const byId = new Map(run.steps.map((s) => [s.id, s]))
    const kept = edited.filter((s) => byId.has(s.id) && byId.get(s.id)!.status !== 'done' && this.ai(s.aiId))
      .map((s) => ({ ...byId.get(s.id)!, ...(byId.get(s.id)!.aiId !== s.aiId ? { why: 'Escolha sua.' } : {}), aiId: s.aiId, instruction: s.instruction, title: s.title }))
    if (!done.length && !kept.length) { run.status = 'stopped'; run.reason = 'Plano descartado.'; this.deps.changed(conv); return }
    // Quem dependia de uma etapa removida herda as dependências dela.
    const present = new Set([...done, ...kept].map((s) => s.id))
    const inherit = (ids: string[]): string[] => [...new Set(ids.flatMap((d) => (present.has(d) ? [d] : inherit(byId.get(d)?.dependsOn ?? []))))]
    for (const s of kept) s.dependsOn = inherit(s.dependsOn)
    const lead = this.coordinator(this.participants(conv).length ? this.participants(conv) : this.deps.settings().ais)
    run.steps = kept.length ? [...ensureSingleFinal([...done, ...kept], lead.id, run.cycle)] : done
    this.restart(conv, run)
  }

  /** Após reabrir o app, o que estava em andamento aparece como interrompido e pode ser continuado. */
  static recover(conv: Conversation) {
    for (const r of Object.values(conv.runs)) {
      if (['planning', 'running', 'paused', 'reviewing'].includes(r.status)) {
        r.status = 'stopped'
        r.reason = 'O aplicativo foi fechado durante a execução.'
        for (const s of r.steps) if (s.status === 'running') s.status = 'pending'
      }
    }
  }

  stopAll() { for (const id of this.active.keys()) this.stop(id) }
}

export type { Mode }
