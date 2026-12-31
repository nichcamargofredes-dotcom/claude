import { execFile, spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AccountKind, AccountStatus, Usage } from '@shared/types'
import { type Adapter, type ChatRequest, type ChatResult, AIError } from './types'

/**
 * Uso da conta da própria pessoa pelos programas oficiais, instalados por ela e sem modificação:
 * Claude Code (Anthropic) e Codex (OpenAI). O login acontece dentro deles; o NEXUS nunca vê senha nem token.
 */
const win = process.platform === 'win32'
const TOOL: Record<AccountKind, { bin: string; name: string; dirs: () => string[] }> = {
  claude: { bin: 'claude', name: 'Claude Code', dirs: () => [path.join(os.homedir(), '.local', 'bin')] },
  codex: { bin: 'codex', name: 'Codex', dirs: () => (win ? [path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'OpenAI', 'Codex', 'bin')] : [path.join(os.homedir(), '.local', 'bin')]) }
}

/** Só para os testes, que apontam os programas para um servidor local. */
export const testing: { env: Record<string, string>; codexArgs: string[] } = { env: {}, codexArgs: [] }

/** Chaves de API no ambiente fariam o programa cobrar por uso em vez de usar a conta. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE|OPENAI_|CODEX_|ELECTRON_|NODE_OPTIONS)/i.test(k) || /^(CODEX_HOME|CLAUDE_CONFIG_DIR)$/i.test(k)))
  return { ...env, ...testing.env }
}

async function locate(kind: AccountKind): Promise<string | null> {
  const t = TOOL[kind]
  const dirs = [...t.dirs(), ...(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)]
  for (const d of dirs) {
    if (!path.isAbsolute(d)) continue
    const f = path.join(d, win ? `${t.bin}.exe` : t.bin)
    if (await fs.stat(f).then((s) => s.isFile(), () => false)) return f
  }
  return null
}

const capture = (bin: string, args: string[]) => new Promise<string>((ok) => {
  execFile(bin, args, { env: cleanEnv(), cwd: os.tmpdir(), timeout: 20_000, windowsHide: true, maxBuffer: 4e6 }, (_e, out, err) => ok(`${out}\n${err}`))
})

export async function accountStatus(kind: AccountKind): Promise<AccountStatus> {
  const bin = await locate(kind)
  if (!bin) return { installed: false, loggedIn: false }
  if (kind === 'codex') return { installed: true, loggedIn: /Logged in using ChatGPT/i.test(await capture(bin, ['login', 'status'])) }
  const raw = await capture(bin, ['auth', 'status'])
  try {
    const s = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Record<string, unknown>
    // Login do Console e chave de API são cobrados por uso; aqui só vale a conta do Claude.
    return { installed: true, loggedIn: s.loggedIn === true && s.apiProvider === 'firstParty' && !s.apiKeySource && !/key|console/i.test(String(s.authMethod)) }
  } catch { return { installed: true, loggedIn: false } }
}

export const SETUP: Record<AccountKind, { install: string; login: string }> = {
  claude: { install: 'irm https://claude.ai/install.ps1 | iex', login: '& $exe auth login --claudeai' },
  codex: { install: '$env:CODEX_NON_INTERACTIVE = "1"; irm https://chatgpt.com/codex/install.ps1 | iex', login: '& $exe login' }
}

export function setupScript(kind: AccountKind, found: string | null): string {
  const t = TOOL[kind]
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`
  return [
    `$Host.UI.RawUI.WindowTitle = 'NEXUS: ${t.name}'`,
    ...Object.keys(process.env).filter((k) => /^(ANTHROPIC_|OPENAI_)/i.test(k)).map((k) => `Remove-Item ${q(`Env:${k}`)} -ErrorAction SilentlyContinue`),
    ...(found ? [] : [`Write-Host 'Instalando o ${t.name}, programa oficial...'`, SETUP[kind].install]),
    `$exe = ${q(found ?? path.join(t.dirs()[0], `${t.bin}.exe`))}`,
    `if (!(Test-Path -LiteralPath $exe)) { Write-Host 'A instalacao nao terminou. Feche esta janela e tente de novo.'; Read-Host; exit 1 }`,
    `Write-Host 'Entre com a sua conta no navegador que vai abrir.'`,
    SETUP[kind].login,
    `Write-Host ''; Write-Host 'Pode fechar esta janela e voltar ao NEXUS.'; Read-Host`
  ].join('\r\n')
}

/** Herdar os módulos do PowerShell 7 quebra o do Windows (falta Get-FileHash); sem a variável, ele usa os próprios. */
export const shellEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PSModulePath$/i.test(k)))

/** Abre uma janela à vista da pessoa com o instalador e o login oficiais. */
export async function accountSetup(kind: AccountKind): Promise<void> {
  if (!win) throw new Error('A conexão pela conta funciona no NEXUS instalado no Windows.')
  const script = setupScript(kind, await locate(kind))
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-conta-')), 'entrar.ps1')
  await fs.writeFile(file, `\ufeff${script}`)
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { detached: true, stdio: 'ignore', cwd: os.homedir(), env: shellEnv() })
  child.on('error', () => {})
  child.unref()
}

/** Os programas recebem uma mensagem só; o histórico vai como texto. */
interface Sent { type: 'image' | 'pdf'; mime: string; data: string }
function flatten(req: ChatRequest): { text: string; files: Sent[] } {
  const words = (i: number) => req.turns[i].parts.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n\n')
  const last = req.turns.length - 1
  const past = req.turns.slice(0, last).map((t, i) => `${t.role === 'user' ? 'Pessoa' : 'Você'}: ${words(i)}`).join('\n\n')
  const files = req.turns.flatMap((t) => t.parts).flatMap((p): Sent[] => (p.type === 'text' ? [] : [{ type: p.type, mime: p.type === 'pdf' ? 'application/pdf' : p.mime, data: p.data }]))
  return { text: `${past ? `<conversa_anterior>\n${past}\n</conversa_anterior>\n\n` : ''}${words(last)}`, files }
}

function explain(kind: AccountKind, raw: string): AIError {
  const app = TOOL[kind].name
  const detail = raw.replace(/\s+/g, ' ').trim().slice(0, 300)
  if (/usage limit|hit your .*limit|limit reached|rate.?limit|too many requests|\b429\b/i.test(raw)) return new AIError(`o limite de uso da sua conta acabou por enquanto. (${detail})`, 429, 900_000)
  if (/log ?in|logged|sign in|unauthori[sz]ed|authenticat|\b401\b|token.*expired/i.test(raw)) return new AIError(`entre de novo na sua conta em Configurações → Inteligências. (${detail})`, 401)
  return new AIError(detail || `o ${app} encerrou sem responder.`)
}

type Line = Record<string, any>
async function run(kind: AccountKind, args: string[], input: string, cwd: string, env: Record<string, string>, signal: AbortSignal, onLine: (l: Line, stop: (e: AIError) => void) => void) {
  const bin = await locate(kind)
  if (!bin) throw new AIError(`o ${TOOL[kind].name} não está instalado neste computador.`)
  signal.throwIfAborted()
  await new Promise<void>((ok, fail) => {
    const child = spawn(bin, args, { cwd, env: { ...cleanEnv(), ...env }, windowsHide: true })
    let failure: unknown
    let buf = '', err = ''
    const kill = () => { if (win && child.pid) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {}); else child.kill('SIGKILL') }
    const abort = () => { failure = signal.reason; kill() }
    signal.addEventListener('abort', abort, { once: true })
    const take = (s: string) => { let j: Line; try { j = JSON.parse(s) } catch { return } onLine(j, (e) => { failure ??= e; kill() }) }
    child.stdout.setEncoding('utf8').on('data', (d: string) => { buf += d; const lines = buf.split('\n'); buf = lines.pop()!; lines.forEach(take) })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-4000) })
    child.on('error', (e) => { failure ??= new AIError(`não consegui abrir o ${TOOL[kind].name}: ${e.message}`) })
    child.on('close', (code) => {
      signal.removeEventListener('abort', abort)
      if (buf && !failure) take(buf)
      if (failure) fail(failure)
      else if (code) fail(explain(kind, err.split('\n').filter((l) => !/^WARN/i.test(l)).join(' ')))
      else ok()
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

/** Pasta vazia e descartável: o programa não trabalha em nenhuma pasta da pessoa. */
async function inEmptyDir<T>(fn: (dir: string, work: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-conta-'))
  const work = path.join(dir, 'vazia')
  await fs.mkdir(work)
  try { return await fn(dir, work) } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {}) }
}

const none = (): Usage => ({ input: 0, cached: 0, cacheWrite: 0, output: 0, searches: 0 })

export const claudeAccount: Adapter = {
  stream: (c, req, onDelta, signal): Promise<ChatResult> => inEmptyDir(async (dir, work) => {
    const { text: ask, files } = flatten(req)
    const system = path.join(dir, 'sistema.md')
    await fs.writeFile(system, req.system)
    const content = [...files.map((f) => ({ type: f.type === 'pdf' ? 'document' : 'image', source: { type: 'base64', media_type: f.mime, data: f.data } })), { type: 'text', text: ask }]
    let text = '', truncated = false, done = false
    const usage = none()
    const push = (s: string) => { text += s; onDelta(s) }
    await run('claude', [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--system-prompt-file', system, '--model', c.model,
      ...(req.quick ? ['--effort', 'low'] : []),
      // Sem acesso a arquivos nem a comandos; no máximo, a pesquisa na web oficial.
      '--tools', req.web ? 'WebSearch' : '', ...(req.web ? ['--allowedTools', 'WebSearch'] : []),
      '--permission-mode', 'dontAsk', '--safe-mode', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'
    ], `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`, work, { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(req.maxTokens), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, signal, (l, stop) => {
      if (l.type === 'stream_event' && !l.parent_tool_use_id) {
        const e = l.event
        if (e.type === 'content_block_start' && e.content_block?.type === 'text' && text && !text.endsWith('\n')) push('\n\n')
        if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') push(e.delta.text)
        if (e.type === 'message_delta') truncated = e.delta?.stop_reason === 'max_tokens'
      } else if (l.type === 'result') {
        const u = l.usage ?? {}
        usage.input = u.input_tokens ?? 0; usage.cached = u.cache_read_input_tokens ?? 0; usage.cacheWrite = u.cache_creation_input_tokens ?? 0; usage.output = u.output_tokens ?? 0
        if (l.is_error && !(truncated && text)) return stop(explain('claude', String(l.result ?? l.errors?.join(' ') ?? l.subtype ?? '')))
        if (!text && l.result) push(String(l.result))
        done = true
      }
    })
    if (!done || !text) throw explain('claude', '')
    return { text, truncated, usage }
  }),
  models: async () => ['sonnet', 'opus', 'haiku']
}

/** Recursos do Codex que mexem no computador ou em outros serviços. */
const CODEX_OFF = ['shell_tool', 'unified_exec', 'code_mode_host', 'apps', 'plugins', 'hooks', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use', 'image_generation', 'multi_agent', 'view_image', 'tool_suggest', 'sleep_tool', 'goals', 'skill_mcp_dependency_install', 'workspace_dependencies']
const MUST_OFF = ['shell_tool', 'code_mode_host']
let codexFlags: { bin: string; at: number; flags: string[] } | null = null

async function codexSafety(): Promise<string[]> {
  const bin = await locate('codex')
  if (!bin) return []
  const at = (await fs.stat(bin)).mtimeMs
  if (codexFlags?.bin === bin && codexFlags.at === at) return codexFlags.flags
  // Os nomes mudam entre versões, e um nome desconhecido impede o programa de abrir.
  const known = new Set((await capture(bin, ['features', 'list'])).split('\n').map((l) => l.trim().split(/\s+/)[0]))
  if (!MUST_OFF.every((f) => known.has(f))) throw new AIError('esta versão do Codex ainda não é compatível com o NEXUS. Atualize o NEXUS e o Codex.')
  codexFlags = { bin, at, flags: CODEX_OFF.filter((f) => known.has(f)).flatMap((f) => ['-c', `features.${f}=false`]) }
  return codexFlags.flags
}

/** Nome mostrado quando o próprio Codex escolhe o modelo da conta. */
export const AUTO_MODEL = 'automático'

export const codexAccount: Adapter = {
  stream: (c, req, onDelta, signal): Promise<ChatResult> => inEmptyDir(async (dir, work) => {
    const { text: ask, files } = flatten(req)
    if (files.some((f) => f.type === 'pdf')) throw new AIError('esta conexão não lê PDF. Use o Claude para este arquivo.')
    const system = path.join(dir, 'sistema.md')
    await fs.writeFile(system, req.system)
    const images = await Promise.all(files.map(async (f, i) => { const p = path.join(dir, `imagem-${i}.${f.mime.split('/')[1]?.replace(/\W/g, '') || 'png'}`); await fs.writeFile(p, Buffer.from(f.data, 'base64')); return p }))
    let text = '', done = false, offline = 0
    const usage = none()
    await run('codex', [
      'exec', ...images.flatMap((p) => ['--image', p]), '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only', '--color', 'never', '--web-search', 'disabled',
      '-c', 'approval_policy="never"', '-c', `model_instructions_file=${JSON.stringify(system)}`, ...(req.quick ? ['-c', 'model_reasoning_effort="low"'] : []),
      ...await codexSafety(), ...(c.model && c.model !== AUTO_MODEL ? ['--model', c.model] : []), ...testing.codexArgs, '-'
    ], ask, work, {}, signal, (l, stop) => {
      if (l.type === 'item.completed' && l.item?.type === 'agent_message') { const s = `${text ? '\n\n' : ''}${l.item.text}`; text += s; onDelta(s) }
      else if (l.type === 'turn.completed') {
        const u = l.usage ?? {}
        usage.cached = u.cached_input_tokens ?? 0; usage.input = (u.input_tokens ?? 0) - usage.cached; usage.output = u.output_tokens ?? 0
        done = true
      } else if (l.type === 'turn.failed') stop(explain('codex', String(l.error?.message ?? '')))
      else if (l.type === 'error' && /reconnecting/i.test(l.message ?? '')) { if (++offline >= 4) stop(new AIError('sem conexão com a OpenAI. Confira a internet.')) }
    })
    if (!done || !text) throw explain('codex', '')
    return { text, truncated: false, usage }
  }),
  models: async () => [AUTO_MODEL]
}
