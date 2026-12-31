import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { Imports, parseExport, readExport } from '../src/main/importer'
import { chatgptExport, claudeExport, zip } from './export-fixture'

it('lê o .zip do Claude: conversas, projetos e documentos, sem o raciocínio oculto', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-imp-'))
  await fs.writeFile(path.join(dir, 'e.zip'), zip(claudeExport()))
  const p = await readExport([path.join(dir, 'e.zip')])
  expect(p.source).toBe('anthropic'); expect(p.chats).toHaveLength(8)
  expect(p.chats[0].messages.map((m) => [m.role, m.content])).toEqual([['user', 'Pergunta antiga 0'], ['ai', 'Resposta antiga 0']])
  expect(p.projects[0]).toMatchObject({ name: 'Site da clínica', instructions: 'INSTRUCAO_TRAZIDA', docs: [{ name: 'briefing.md', content: 'DOC_TRAZIDO' }] })

  const im = new Imports(dir)
  await im.add(p); await im.add(p)
  const again = new Imports(dir); await again.load()
  expect(again.index.anthropic!.chats).toHaveLength(8)
  expect((await again.chat('anthropic', 'aaaa-3'))!.title).toBe('Assunto 3')
  expect(await again.chat('anthropic', '../../x')).toBeNull()
  await again.remove('anthropic'); await again.load(); expect(again.index.anthropic).toBeUndefined()
  await fs.rm(dir, { recursive: true })
})

it('lê o ChatGPT pelo ramo visível da conversa', () => {
  const { source, chats } = parseExport([chatgptExport])
  expect(source).toBe('openai')
  expect(chats[0].messages.map((m) => m.content)).toEqual(['Como faço pão?', 'Misture a farinha.\n\nAsse por 40 min.', '[imagem ou arquivo]\nAssim?'])
})

it('recusa arquivo que não é exportação', async () => {
  await expect(new Imports('/nada').add(parseExport([{ a: 1 }, null, 'x', [{ mapping: { a: null }, current_node: 'a' }]]))).rejects.toThrow(/Não encontrei/)
})
