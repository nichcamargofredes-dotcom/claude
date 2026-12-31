import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Conversation, Project, Run, VaultStatus } from '@shared/types'
import { Indexer } from '../src/main/vault/indexer'
import { readable, writable } from '../src/main/vault/guard'
import { parseMessages, safeName, setFront } from '../src/main/vault/notes'
import { SearchIndex } from '../src/main/vault/search'
import { Vault } from '../src/main/vault/vault'
import { ai, conv, settings } from './helpers'

let dir: string, v: Vault, st: ReturnType<typeof settings>, projects: Project[], status: VaultStatus, approve: boolean, asked: string[]
const read = (rel: string) => fs.readFile(path.join(dir, rel), 'utf8')
const put = async (rel: string, s: string) => { await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await fs.writeFile(path.join(dir, rel), s) }
const make = () => new Vault({
  settings: () => st, project: (id) => projects.find((p) => p.id === id) ?? null, touched: () => {}, status: (s) => { status = s },
  approve: async (t) => { asked.push(t); return approve },
  openIndex: (p, f, on) => {
    const ix = new Indexer(p, f, on); const ready = ix.start()
    return { search: async (q, o) => { await ready; return ix.search(q, o) }, notes: async () => { await ready; return ix.notes() }, refresh: (r) => ix.refresh(r), close: () => ix.close() }
  }
})
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-')); await fs.mkdir(path.join(dir, '.obsidian'))
  await put('Pessoal/Diário.md', 'Segredo sobre a viagem para Lisboa e o orçamento da viagem')
  st = settings({ ais: [ai('a', { name: 'Claude' })] }); st.vault.path = dir
  projects = []; asked = []; approve = false; v = make(); await v.open()
})
afterEach(async () => { await v.flush(); v.close(); await fs.rm(dir, { recursive: true, force: true }) })
const talk = (): Conversation => conv({
  title: 'Plano: viagem/2027?', objective: 'Planejar viagem', messages: [
    { id: 'm1', role: 'user', content: 'Quero planejar a viagem', at: 1 }, { id: 'm2', role: 'ai', content: '## Roteiro\n%%nexus:fim%%\nLisboa', at: 2, aiName: 'Claude', model: 'x' }]
})
const only = async (d: string) => (await fs.readdir(path.join(dir, 'NEXUS AI', d))).filter((f) => f.endsWith('.md'))

it('testa leitura e gravação com nota de exemplo sem sobrescrever', async () => {
  expect(await Vault.test(dir)).toMatchObject({ ok: true, isVault: true })
  await put('NEXUS AI/Bem-vindo ao NEXUS AI.md', 'editado por mim')
  expect((await Vault.test(dir)).ok).toBe(true)
  expect(await read('NEXUS AI/Bem-vindo ao NEXUS AI.md')).toBe('editado por mim')
  expect((await Vault.test(path.join(dir, 'nao-existe'))).ok).toBe(false)
})

it('cria a nota, acrescenta mensagens e preserva o que a pessoa escreveu', async () => {
  const c = talk(); v.saveConversation(c); await v.flush()
  expect(c.vaultPath).toMatch(/^NEXUS AI\/Conversas\/2026-12-31 Plano viagem 2027\.md$/)
  expect(parseMessages(await read(c.vaultPath!)).blocks).toHaveLength(2)
  const edited = (await read(c.vaultPath!)).replace('Quero planejar a viagem', 'Quero planejar a viagem de TREM') + '\n## Minhas notas\nlembrar do passaporte\n'
  await put(c.vaultPath!, setFront(edited, { minhaprop: 'x' }))
  c.messages.push({ id: 'm3', role: 'user', content: 'terceira', at: 3 }); v.saveConversation(c); await v.flush()
  const n = await read(c.vaultPath!)
  for (const s of ['TREM', 'passaporte', 'minhaprop', 'terceira']) expect(n).toContain(s)
  expect(n.match(/nexus:msg/g)).toHaveLength(3)
  expect(await only('Conversas')).toHaveLength(1)
  expect(await v.pullConversation(c)).toBe(true)
  expect(c.messages[0].content).toBe('Quero planejar a viagem de TREM')
})

it('título: vale a mudança mais recente, venha do app ou do Obsidian', async () => {
  const c = talk(); v.saveConversation(c); await v.flush()
  c.title = 'Título do app'; await v.pullConversation(c)
  expect(c.title).toBe('Título do app')
  await put(c.vaultPath!, setFront(await read(c.vaultPath!), { titulo: 'Título do Obsidian' }))
  await v.pullConversation(c); expect(c.title).toBe('Título do Obsidian')
})

it('segue a nota movida e traz remoções; nota nova no lugar de outra não sobrescreve', async () => {
  const c = talk(); v.saveConversation(c); await v.flush()
  const old = c.vaultPath!
  await fs.mkdir(path.join(dir, 'NEXUS AI/Arquivo')); await fs.rename(path.join(dir, old), path.join(dir, 'NEXUS AI/Arquivo/Outra.md'))
  await new Promise((r) => setTimeout(r, 700))
  const n = await read('NEXUS AI/Arquivo/Outra.md'); const b = parseMessages(n).blocks[0]
  await put('NEXUS AI/Arquivo/Outra.md', n.slice(0, b.start) + n.slice(b.end))
  expect(await v.pullConversation(c)).toBe(true)
  expect(c.vaultPath).toBe('NEXUS AI/Arquivo/Outra.md'); expect(c.messages.map((m) => m.id)).toEqual(['m2'])
  await put(old, 'nota alheia')
  const other = { ...talk(), id: 'conv2' }; v.saveConversation(other); await v.flush()
  expect(await read(old)).toBe('nota alheia'); expect(other.vaultPath).toMatch(/ 2\.md$/)
})

it('restaura conversas e projetos a partir do Vault', async () => {
  const p: Project = { id: 'p1', name: 'Loja', description: 'D', instructions: 'I', createdAt: 1, files: [] }
  projects.push(p); const c = { ...talk(), projectId: 'p1' }; v.saveConversation(c); await v.flush()
  expect(c.vaultPath).toMatch(/^NEXUS AI\/Projetos\/Loja\/Conversas\//)
  await put(p.vaultPath!, (await read(p.vaultPath!)).replace('\nI\n', '\nSempre em português\n'))
  v.close(); projects = []; v = make(); await v.open()
  const r = await v.restore(new Set())
  expect(r.projects[0]).toMatchObject({ id: 'p1', name: 'Loja', description: 'D', instructions: 'Sempre em português' })
  expect(r.conversations[0]).toMatchObject({ id: 'conv1', projectId: 'p1' }); expect(r.conversations[0].messages).toHaveLength(2)
  expect((await v.restore(new Set(['p1', 'conv1']))).conversations).toHaveLength(0)
})

it('só consulta pastas liberadas e só traz o que é relevante', async () => {
  const c = conv()
  expect((await v.recall('orçamento da viagem para Lisboa', c)).refs).toHaveLength(0)
  st.vault.readFolders = ['Pessoal']; await v.open()
  expect((await v.recall('Qual era o orçamento da viagem?', c)).refs.map((r) => r.path)).toEqual(['Pessoal/Diário.md'])
  expect((await v.recall('receita de bolo de cenoura', c)).refs).toHaveLength(0)
})

it('memória acumula sem repetir; tarefas e arquivos pedem autorização para substituir', async () => {
  const c = talk()
  v.remember(c, ['A marca usa azul']); await v.flush(); v.remember(c, ['a marca usa AZUL', 'Preço 90']); await v.flush()
  expect((await read('NEXUS AI/Memória/Memória geral.md')).match(/^- /gm)).toHaveLength(2)
  await v.saveFiles(c, [{ name: '../../fora.md', content: 'v1\n' }]); await v.saveFiles(c, [{ name: 'fora.md', content: 'v1\n' }])
  expect(asked).toHaveLength(0)
  expect((await v.saveFiles(c, [{ name: 'fora.md', content: 'v2\n' }]))[0].name).toBe('fora 2.md')
  approve = true; await v.saveFiles(c, [{ name: 'fora.md', content: 'v3\n' }])
  expect(await read('NEXUS AI/Resultados/fora.md')).toBe('v3\n'); expect(asked).toHaveLength(2)
  expect((await v.saveFiles(c, [{ name: 'virus.exe', content: 'x' }]))[0].name).toBe('virus.exe.md')
  const run = { id: 'r1', goal: 'G', mode: 'auto', status: 'done', steps: [{ id: 's', title: 'Pesquisar', kind: 'pesquisa', aiId: 'a', dependsOn: [], status: 'done', output: '# X\nachado' }], reviews: [], guidance: [], cost: 0, tokens: 1, startedAt: 1 } as unknown as Run
  v.saveRun(c, run, c.messages[1]); await v.flush(); v.saveRun(c, run, c.messages[1]); await v.flush()
  expect(await only('Tarefas')).toHaveLength(1); expect(await only('Pesquisas')).toHaveLength(1)
  expect(status.error).toBeNull()
})

it('desligar o salvamento automático impede a gravação', async () => {
  st.vault.autosave.conversas = false; v.saveConversation(talk()); await v.flush()
  expect(await fs.stat(path.join(dir, 'NEXUS AI/Conversas')).catch(() => null)).toBeNull()
})

it('bloqueia caminhos para fora do Vault e nomes inválidos', async () => {
  await expect(writable(dir, 'Pessoal/Diário.md')).rejects.toThrow(/bloqueada/)
  await expect(writable(dir, 'NEXUS AI/../../x.md')).rejects.toThrow(/bloqueada/)
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'fora-'))
  await fs.mkdir(path.join(dir, 'NEXUS AI'), { recursive: true })
  await fs.symlink(out, path.join(dir, 'NEXUS AI/link'), 'junction')
  await expect(writable(dir, 'NEXUS AI/link/x.md')).rejects.toThrow(/fora do Vault/)
  await fs.rm(out, { recursive: true })
  expect(readable('.obsidian/app.json', [''])).toBe(false); expect(readable('Pessoal/x.md', [''])).toBe(false); expect(readable('solta.md', [''])).toBe(true)
  expect(safeName('CON')).not.toBe('CON'); expect(safeName('a/b:c?')).toBe('a b c')
})

it('encontra seções que só têm título', () => {
  const ix = new SearchIndex(); ix.put('a.md', '# Ideias\n\n## Vender camisetas em março\n\n## Outra coisa\n\ntexto', 0)
  expect(ix.search('camisetas', { maxChars: 6000, limit: 6 })).toHaveLength(1)
})

it('índice grande responde rápido', () => {
  const ix = new SearchIndex()
  for (let i = 0; i < 3000; i++) ix.put(`n${i}.md`, `# Nota ${i}\n\nTexto sobre assunto ${i} com palavras comuns de estoque e vendas ${i % 7}`, 0)
  const t = performance.now(); ix.search('relatório de vendas e estoque', { maxChars: 6000, limit: 6 })
  expect(performance.now() - t).toBeLessThan(300)
})
