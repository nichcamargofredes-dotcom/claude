import { promises as fs } from 'node:fs'
import path from 'node:path'

export const ROOT = 'NEXUS AI'

export class VaultDenied extends Error {}

const inside = (parent: string, child: string) => {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** Resolve o caminho real da parte que já existe, para que atalhos e links não levem para fora. */
async function realish(p: string): Promise<string> {
  let cur = p
  const rest: string[] = []
  for (;;) {
    try { return path.join(await fs.realpath(cur), ...rest) } catch {
      const up = path.dirname(cur)
      if (up === cur) return p
      rest.unshift(path.basename(cur))
      cur = up
    }
  }
}

/** Escrita: somente dentro de "<vault>/NEXUS AI". */
export async function writable(vault: string, rel: string): Promise<string> {
  const abs = path.resolve(vault, rel)
  const root = path.join(path.resolve(vault), ROOT)
  if (!inside(root, abs) || abs === root) throw new VaultDenied(`Gravação fora da pasta ${ROOT} bloqueada: ${rel}`)
  const realVault = await fs.realpath(vault)
  if (!inside(await realish(root), await realish(abs)) || !inside(realVault, await realish(abs)))
    throw new VaultDenied(`O caminho leva para fora do Vault: ${rel}`)
  return abs
}

/** Leitura: a pasta do NEXUS e as pastas que a pessoa liberou. Configurações ocultas nunca são lidas. */
export function readable(rel: string, folders: string[]): boolean {
  const parts = rel.split(/[\\/]/)
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return false
  if (parts[0] === ROOT) return true
  return folders.includes(parts.length === 1 ? '' : parts[0])
}
