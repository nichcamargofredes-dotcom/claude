import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron, expect, test } from '@playwright/test'
import { mockAPI } from '../mock-api'

const FAKE = `#!/usr/bin/env node
const fs = require('fs'), a = process.argv.slice(2), dir = __dirname
if (a[0] === 'auth') return console.log(JSON.stringify({ loggedIn: fs.existsSync(dir + '/entrou'), authMethod: 'claude.ai', apiProvider: 'firstParty' }))
let s = ''; process.stdin.on('data', (d) => s += d).on('end', () => {
  const text = 'Resposta pela conta.'
  console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }))
  console.log(JSON.stringify({ type: 'result', is_error: false, result: text, usage: { input_tokens: 10, output_tokens: 5 } }))
})`

/** O programa oficial é trocado por um de mentira; o de verdade é testado em accounts.test.ts. */
test('conecta pela conta, sem chave de API', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-conta-e2e-'))
  const win = process.platform === 'win32'
  if (!win) { await fs.writeFile(path.join(base, 'claude'), FAKE); await fs.chmod(path.join(base, 'claude'), 0o755) }
  const env = { ...process.env, NEXUS_DATA_DIR: path.join(base, 'dados'), PATH: `${base}${path.delimiter}${process.env.PATH}`, ...(win ? {} : { HOME: base }) } as Record<string, string>
  const app = await _electron.launch({ ...(process.env.NEXUS_EXE ? { executablePath: process.env.NEXUS_EXE, args: [] } : { args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), '.'] }), env })
  const p = await app.firstWindow()
  const shot = async (n: string) => { if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`) }) }
  await p.getByRole('button', { name: 'Configurar depois' }).click()
  await p.getByRole('button', { name: 'Adicionar IA' }).click()
  await shot('conta-1-lista')
  await p.getByRole('button', { name: /^Minha conta Claude/ }).click()
  await expect(p.getByRole('button', { name: /^(Entrar com minha conta|Instalar e entrar)$/ })).toBeVisible({ timeout: 20_000 })
  await expect(p.getByRole('button', { name: 'Salvar', exact: true })).toBeDisabled()
  await expect(p.getByLabel('Chave de API')).toHaveCount(0)
  await shot('conta-2-entrar')
  if (!win) {
    await fs.writeFile(path.join(base, 'entrou'), '')
    await expect(p.getByText('Conectado à sua conta Claude')).toBeVisible({ timeout: 10_000 })
    await p.getByRole('button', { name: 'Testar conexão' }).click()
    await expect(p.getByText(/^Funcionando/)).toBeVisible()
    await shot('conta-3-conectada')
    await p.getByRole('button', { name: 'Salvar', exact: true }).click()
    await p.getByRole('button', { name: 'Começar' }).click()
    await p.getByLabel('Mensagem').fill('Oi'); await p.getByLabel('Mensagem').press('Enter')
    await expect(p.getByText('Resposta pela conta.')).toBeVisible()
    await p.getByRole('button', { name: 'Gastos' }).click()
    await expect(p.getByText('incluído na sua conta')).toBeVisible()
  }
  if (!win) {
    // Com a chave sem crédito, o erro oferece a conta e desliga a conexão paga.
    const api = await mockAPI(() => ({ status: 400, message: 'You have no credits remaining. [credit_balance_exhausted]' }))
    await p.evaluate(async (url) => {
      const n = (window as any).nexusBridge.calls, r = await n.getState(), s = r.data ?? r.value
      const { hasKey: _h, needsKey: _n, ...conta } = s.settings.ais[0]
      await n.removeAI(conta.id)
      await n.saveAI({ config: { ...conta, id: 'paga', catalogId: 'anthropic', name: 'Claude por chave', model: 'claude-sonnet-5-6', baseURL: url }, key: 'x' })
    }, api.url)
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: 'Nova conversa' }).click()
    await p.getByLabel('Mensagem').fill('Oi de novo'); await p.getByLabel('Mensagem').press('Enter')
    await expect(p.getByText(/sem crédito de API na conta/)).toBeVisible()
    await shot('conta-4-sem-credito')
    await p.getByRole('button', { name: 'Usar minha conta Claude, sem crédito' }).click()
    await expect(p.getByText('Conectado à sua conta Claude')).toBeVisible()
    await expect(p.getByRole('switch', { name: 'Desligar a conexão por chave de API' })).toBeChecked()
    await shot('conta-5-trocar')
    await p.getByRole('button', { name: 'Salvar', exact: true }).click()
    await expect(p.getByRole('switch', { name: 'Claude por chave ativa' })).not.toBeChecked()
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(p.getByText('Resposta pela conta.')).toBeVisible()
    api.close()
  }
  await app.close()
  await fs.rm(base, { recursive: true, force: true }).catch(() => {})
})
