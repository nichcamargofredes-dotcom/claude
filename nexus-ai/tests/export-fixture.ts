import { crc32 } from 'node:zlib'

/** .zip mínimo, sem compressão. */
export function zip(files: Record<string, string>): Buffer {
  const body: Buffer[] = [], dir: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text)
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0); common.writeUInt16LE(0x800, 2); common.writeUInt32LE(crc32(d), 10); common.writeUInt32LE(d.length, 14); common.writeUInt32LE(d.length, 18); common.writeUInt16LE(n.length, 22)
    body.push(Buffer.from('PK\x03\x04', 'latin1'), common, n, d)
    const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10)
    dir.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, n)
    at += 30 + n.length + d.length
  }
  const cd = Buffer.concat(dir), end = Buffer.alloc(18), count = Object.keys(files).length
  end.writeUInt16LE(count, 4); end.writeUInt16LE(count, 6); end.writeUInt32LE(cd.length, 8); end.writeUInt32LE(at, 12)
  return Buffer.concat([...body, cd, Buffer.from('PK\x05\x06', 'latin1'), end])
}

const say = (sender: string, text: string) => ({ uuid: text, sender, text: 'reserva', content: [{ type: 'thinking', thinking: 'oculto' }, { type: 'text', text }], created_at: '2026-10-01T10:00:00Z', attachments: [], files: [] })
export const claudeExport = (n = 8) => ({
  'conversations.json': JSON.stringify([
    ...Array.from({ length: n }, (_, i) => ({ uuid: `aaaa-${i}`, name: `Assunto ${i}`, created_at: '2026-10-01T10:00:00Z', updated_at: `2026-10-0${1 + (i % 9)}T10:00:00Z`, chat_messages: [say('human', `Pergunta antiga ${i}`), say('assistant', `Resposta antiga ${i}`)] })),
    { uuid: 'vazia', name: '', created_at: '2026-10-01T10:00:00Z', updated_at: '2026-10-01T10:00:00Z', chat_messages: [] }
  ]),
  'projects.json': JSON.stringify([{ uuid: 'pppp-1', name: 'Site da clínica', description: 'Desc', prompt_template: 'INSTRUCAO_TRAZIDA', created_at: '2026-09-01T10:00:00Z', docs: [{ uuid: 'd', filename: 'briefing.md', content: 'DOC_TRAZIDO' }] }]),
  'users.json': '[{"uuid":"u","full_name":"x"}]', 'imagem.png': 'nada'
})
const node = (id: string, parent: string | null, role: string, parts: unknown[], o = {}) => ({ [id]: { id, parent, children: [], message: { author: { role }, create_time: 1_790_000_000, content: { content_type: 'text', parts }, metadata: {}, ...o } } })
export const chatgptExport = [{
  title: 'Receita', create_time: 1_790_000_000.5, update_time: 1_790_000_100, conversation_id: 'g-1', current_node: 'd',
  mapping: { r: { id: 'r', parent: null, children: ['s'], message: null }, ...node('s', 'r', 'system', ['']), ...node('a', 's', 'user', ['Como faço pão?']), ...node('velha', 'a', 'assistant', ['VERSAO_DESCARTADA']),
    ...node('b', 'a', 'assistant', ['Misture a farinha.\ue200cite\ue202x\ue201']), ...node('t', 'b', 'tool', ['FERRAMENTA']), ...node('c', 't', 'assistant', ['Asse por 40 min.']), ...node('d', 'c', 'user', [{ asset_pointer: 'x' }, 'Assim?']) }
}]
