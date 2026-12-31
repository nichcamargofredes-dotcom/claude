import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { _electron, expect, test } from '@playwright/test'

/** Só no Windows do CI: o programa instalado encontra, baixa e instala uma versão mais nova servida localmente. */
test('atualiza sozinho o programa instalado', async () => {
  const dir = process.env.NEXUS_UPDATE_DIR, exe = process.env.NEXUS_EXE
  test.skip(!dir || !exe)
  test.setTimeout(240_000)
  const server = createServer((req, res) => {
    fs.readFile(path.join(dir!, path.basename(new URL(req.url!, 'http://x').pathname))).then((b) => res.end(b), () => { res.statusCode = 404; res.end() })
  }).listen(8765, '127.0.0.1')
  const resources = path.join(path.dirname(exe!), 'resources')
  await fs.writeFile(path.join(resources, 'app-update.yml'), 'provider: generic\nurl: http://127.0.0.1:8765\nupdaterCacheDirName: nexus-ai-updater\n')
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-upd-'))
  const launch = async () => { const app = await _electron.launch({ executablePath: exe!, args: [], env: { ...process.env, NEXUS_DATA_DIR: data } as Record<string, string> }); return { app, p: await app.firstWindow() } }

  const { app, p } = await launch()
  const before = await app.evaluate(({ app }) => app.getVersion())
  await p.getByRole('button', { name: 'Configurar depois' }).click()
  await p.getByRole('button', { name: 'Entrar sem IA' }).click()
  const banner = p.getByRole('button', { name: /Versão 99\.0\.0 pronta/ })
  await expect(banner).toBeVisible({ timeout: 90_000 })
  if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, 'atualizacao.png') })
  const size = async () => (await fs.stat(path.join(resources, 'app-update.yml')).catch(() => null))?.size
  const old = await size()
  await banner.click()
  // O instalador troca os arquivos e abre o app de novo; o app-update.yml editado acima volta ao original.
  await expect.poll(size, { timeout: 120_000, intervals: [1000] }).not.toBe(old)
  await expect.poll(size, { timeout: 60_000, intervals: [1000] }).toBeGreaterThan(0)
  await new Promise((r) => setTimeout(r, 8000))
  const { execSync } = await import('node:child_process')
  // O app foi aberto por este teste, pelo instalador.
  try { execSync('taskkill /F /IM "NEXUS AI.exe"') } catch { /* pode não ter aberto ainda */ }
  await new Promise((r) => setTimeout(r, 2000))
  const again = await launch()
  expect(before).not.toBe('99.0.0')
  expect(await again.app.evaluate(({ app }) => app.getVersion())).toBe('99.0.0')
  // Os dados continuam: não volta para o primeiro uso.
  await expect(again.p.getByRole('button', { name: 'Nova conversa' })).toBeVisible()
  await again.app.close()
  server.close()
})
