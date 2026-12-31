import { execFileSync } from 'node:child_process'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { AUTO_MODEL, SETUP, accountStatus, setupScript, shellEnv, testing } from '../src/main/ai/accounts'
import { callAI } from '../src/main/ai'
import { ai } from './helpers'
import { mockAPI } from './mock-api'

/** Usa os programas oficiais de verdade, com chaves falsas e apontados para um servidor local. */
const win = process.platform === 'win32'
const ps = (c: string) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', c], { encoding: 'utf8', timeout: 280_000, env: shellEnv() })
let api: Awaited<ReturnType<typeof mockAPI>>
afterEach(() => { api?.close(); testing.env = {}; testing.codexArgs = [] })
const sig = () => new AbortController().signal
const req = (o = {}) => ({ system: 'SISTEMA_NEXUS', maxTokens: 3000, quick: true, turns: [
  { role: 'user' as const, parts: [{ type: 'text' as const, text: 'pergunta "antiga"' }] }, { role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'resposta antiga' }] },
  { role: 'user' as const, parts: [{ type: 'image' as const, mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' }, { type: 'text' as const, text: 'pergunta nova: ção' }] }], ...o })
const claude = ai('c', { catalogId: 'conta-claude', model: 'sonnet' }), codex = ai('x', { catalogId: 'conta-chatgpt', model: AUTO_MODEL })

describe.skipIf(!process.env.NEXUS_REAL_CLIS)('programas oficiais', () => {
  beforeAll(async () => {
    if (win) for (const k of ['claude', 'codex'] as const) if (!(await accountStatus(k)).installed) ps(SETUP[k].install)
  }, 600_000)

  it('encontra os dois e não confunde chave de API com conta', async () => {
    if (win) expect([await accountStatus('claude'), await accountStatus('codex')]).toEqual([{ installed: true, loggedIn: false }, { installed: true, loggedIn: false }])
    testing.env = { ANTHROPIC_API_KEY: 'sk-ant-falsa' }
    expect(await accountStatus('claude')).toEqual({ installed: true, loggedIn: false })
  }, 60_000)

  it('Claude: responde aos poucos, com histórico, imagem e sem ferramentas', async () => {
    api = await mockAPI(() => 'Olá, mundo com acentuação')
    testing.env = { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-ant-falsa' }
    const parts: string[] = []
    const r = await callAI(claude, null, req(), (t) => parts.push(t), sig())
    expect(r.text).toBe('Olá, mundo com acentuação'); expect(parts.length).toBeGreaterThan(1); expect(r.usage).toMatchObject({ input: 100, output: 50 })
    const s = api.seen.at(-1)!.body
    expect(s.tools ?? []).toEqual([]); expect(JSON.stringify(s.system)).toContain('SISTEMA_NEXUS')
    for (const t of ['resposta antiga', 'pergunta nova: ção', 'iVBORw0']) expect(JSON.stringify(s.messages)).toContain(t)
    await callAI(claude, null, req({ web: true }), () => {}, sig())
    // O programa inclui um marcador interno sem função; nenhuma outra ferramenta pode aparecer.
    expect(api.seen.at(-1)!.body.tools.map((t: { name: string }) => t.name).filter((n: string) => n !== 'DeferredToolPlaceholder')).toEqual(['WebSearch'])
  }, 90_000)

  it('ChatGPT: responde com histórico e imagem e sem acesso a comandos', async () => {
    api = await mockAPI(() => 'Olá, mundo com acentuação')
    testing.env = { FALSA: 'x' }
    testing.codexArgs = ['-c', 'model_provider="t"', '-c', `model_providers.t={name="t",base_url="${api.url}/v1",env_key="FALSA",wire_api="responses"}`]
    const r = await callAI(codex, null, req(), () => {}, sig())
    expect(r.text).toBe('Olá, mundo com acentuação'); expect(r.usage).toMatchObject({ input: 80, cached: 20, output: 50 })
    const all = JSON.stringify(api.seen.at(-1)!.body)
    for (const t of ['SISTEMA_NEXUS', 'resposta antiga', 'pergunta nova: ção', 'iVBORw0']) expect(all).toContain(t)
    expect(all).not.toMatch(/### `?(exec_command|shell|write_stdin|view_image)/)
  }, 90_000)

  it('explica limite da conta e interrompe na hora', async () => {
    api = await mockAPI(() => ({ status: 400, message: "You've hit your usage limit" }))
    testing.env = { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-ant-falsa' }
    await expect(callAI(claude, null, req(), () => {}, sig())).rejects.toMatchObject({ waitMs: 900_000, message: expect.stringMatching(/limite de uso da sua conta/) })
    api.close(); api = await mockAPI(() => 'palavra '.repeat(400), 50)
    testing.env.ANTHROPIC_BASE_URL = api.url
    const ctl = new AbortController(), t0 = Date.now()
    await expect(callAI(claude, null, req(), () => ctl.abort(), ctl.signal)).rejects.toThrow()
    expect(Date.now() - t0).toBeLessThan(15_000)
  }, 60_000)

  it.runIf(win)('a janela de instalação e login é um script válido', () => {
    for (const k of ['claude', 'codex'] as const) for (const found of [null, "C:\\Usuários\\D'Ávila\\x.exe"]) {
      const b64 = Buffer.from(setupScript(k, found)).toString('base64')
      expect(ps(`$null = [scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))); 'valido'`)).toContain('valido')
    }
  }, 60_000)
})

it('o script usa só os instaladores oficiais e tira chaves de API do login', () => {
  process.env.ANTHROPIC_API_KEY = 'x'
  expect(setupScript('claude', null)).toMatch(/Env:ANTHROPIC_API_KEY[\s\S]*https:\/\/claude\.ai\/install\.ps1[\s\S]*auth login --claudeai/)
  expect(setupScript('codex', 'C:\\x.exe')).not.toContain('install.ps1')
  delete process.env.ANTHROPIC_API_KEY
})
