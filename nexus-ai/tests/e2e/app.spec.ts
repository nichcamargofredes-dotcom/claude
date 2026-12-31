import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type ElectronApplication, type Page, _electron, expect, test } from '@playwright/test'
import { claudeExport, zip } from '../export-fixture'
import { mockAPI } from '../mock-api'

/** Percorre o aplicativo real. Só os provedores são substituídos, por um servidor local que fala os mesmos protocolos. */
const step = (id: string, titulo: string, ia: string, depende: string[], tipo: string) => ({ id, titulo, instrucao: titulo, ia, depende, tipo, web: false })
const PLAN = [step('a', 'Pesquisar o mercado', 'ia1', [], 'pesquisa'), step('b', 'Analisar concorrentes', 'ia2', [], 'analise'), step('c', 'Escrever a estratégia', 'ia2', ['a', 'b'], 'criacao')]
let review = 0
// O Chromium toca um bipe no lugar do microfone.
const FAKE_MIC = ['--use-fake-device-for-media-stream']
let slow = false
const shot = async (p: Page, name: string) => { if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }) }

test('do primeiro uso ao trabalho em equipe registrado no Obsidian', async () => {
  const api = await mockAPI(({ prompt }) => {
    if (prompt.includes('"modo":"direto"')) return JSON.stringify({ modo: 'equipe', titulo: 'Estratégia da loja', etapas: PLAN })
    if (prompt.includes('"concluido":true|false')) return JSON.stringify(++review % 2 ? { concluido: false, avaliacao: 'Falta o orçamento.', problemas: ['Sem orçamento'], etapas: [step('x', 'Incluir orçamento', 'ia1', [], 'correcao')] } : { concluido: true, avaliacao: 'Completo.' })
    if (prompt.includes('<sua_etapa titulo="Escrever a estratégia"')) return '## Estratégia\n\nFoco em **peças básicas**, com lançamento em março.\n\n| Mês | Ação |\n| --- | --- |\n| Março | Lançamento |\n\n````arquivo=Plano da loja.md\n# Plano\nLançar em março.\n````\n<memoria>O lançamento da loja será em março</memoria>'
    if (prompt.includes('<sua_etapa titulo="Incluir orçamento"')) return '## Estratégia revisada\n\nOrçamento de R$ 20 mil.'
    if (prompt.includes('<sua_etapa')) return slow ? 'Trabalhando com calma. '.repeat(60) : 'Levantamento concluído com três pontos principais.'
    if (prompt.includes('quando será o lançamento')) return prompt.includes('lançamento da loja será em março') ? 'Em março, como decidido.' : 'Não sei.'
    return 'Olá! Como posso ajudar?'
  }, 4)
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-e2e-'))
  const vault = path.join(base, 'Meu Vault')
  await fs.mkdir(path.join(vault, '.obsidian'), { recursive: true })
  await fs.writeFile(path.join(vault, 'Nota pessoal.md'), 'intocada')
  const errors: string[] = []
  const launch = async (): Promise<[ElectronApplication, Page]> => {
    const app = await _electron.launch({
      // NEXUS_EXE aponta para o programa instalado; sem ela, testa a versão compilada na pasta.
      ...(process.env.NEXUS_EXE ? { executablePath: process.env.NEXUS_EXE, args: FAKE_MIC } : { args: [...FAKE_MIC, ...(process.platform === 'linux' ? ['--no-sandbox'] : []), '.'] }), env: { ...process.env, NEXUS_DATA_DIR: path.join(base, 'dados') } as Record<string, string> })
    const p = await app.firstWindow()
    p.on('pageerror', (e) => errors.push(String(e)))
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    return [app, p]
  }
  let [app, p] = await launch()

  // Primeiro uso: Vault e IAs
  await expect(p.getByRole('heading', { name: 'Onde fica o seu Obsidian?' })).toBeVisible()
  await shot(p, '1-vault')
  await app.evaluate(({ dialog }, dir) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] }) }, vault)
  await p.getByRole('button', { name: /Escolher/ }).last().click()
  await expect(p.getByText('Nota lida de volta')).toBeVisible()
  await shot(p, '2-vault-testado')
  await p.getByRole('button', { name: 'Continuar' }).click()
  for (const [name, suffix, model] of [['ChatGPT', '/v1', 'gpt-6.2-sol'], ['Claude', '', 'claude-opus-5-6']]) {
    await p.getByRole('button', { name: 'Adicionar IA' }).click()
    await p.getByRole('button', { name: new RegExp(`^${name}`) }).click()
    await expect(p.getByRole('button', { name: 'Criar minha chave' })).toBeVisible()
    if (name === 'ChatGPT') await shot(p, '3a-links')
    await p.getByLabel('Chave de API').fill('sk-segredo-123')
    await p.getByRole('button', { name: 'Usar outro endereço de API' }).click()
    await p.getByLabel('Endereço da API').fill(api.url + suffix)
    await expect(p.locator('input[list=modelos]')).toHaveValue(model)
    await p.getByRole('button', { name: 'Testar conexão' }).click()
    await expect(p.getByText(/^Funcionando/)).toBeVisible()
    await shot(p, `3-${name}`)
    await p.getByRole('button', { name: 'Salvar', exact: true }).click()
  }
  await p.getByRole('button', { name: 'Começar' }).click()

  // Resposta simples: uma única chamada
  await expect(p.getByRole('heading', { name: 'Qual é o objetivo?' })).toBeVisible()
  await p.waitForTimeout(400)
  await shot(p, '4-inicio')
  const input = p.getByLabel('Mensagem')
  let before = api.seen.length
  await input.fill('Oi, tudo bem?'); await input.press('Enter')
  await expect(p.getByText('Olá! Como posso ajudar?')).toBeVisible()
  expect(api.seen.length - before).toBe(1)
  expect(api.seen.at(-1)!.provider).toBe('openai')

  // Modo manual: plano, troca de IA, execução
  await p.getByRole('button', { name: 'Nova conversa' }).click()
  await input.fill('Crie uma estratégia para a minha loja'); await input.press('Enter')
  await expect(p.getByText('Plano pronto')).toBeVisible()
  await p.getByRole('button', { name: /^Analisar concorrentes/ }).click()
  await expect(p.getByLabel('IA da etapa Escrever a estratégia').locator('option:checked')).toHaveText('ChatGPT') // escrita poupa o Claude
  await shot(p, '5-plano')
  await p.getByRole('button', { name: 'Executar plano' }).click()
  await expect(p.getByText('Foco em peças básicas')).toBeVisible()
  await expect(p.getByText(/Guardado na memória/)).toBeVisible()
  await expect(p.getByRole('button', { name: 'Plano da loja.md' })).toBeVisible()
  await expect(p.locator('figcaption', { hasText: 'Plano da loja.md' })).toBeVisible()
  await shot(p, '6-resultado')

  // Memória: outra conversa recupera a decisão pelo Vault
  await p.waitForTimeout(900)
  await p.getByRole('button', { name: 'Nova conversa' }).click()
  await input.fill('Lembra quando será o lançamento da loja?'); await input.press('Enter')
  await expect(p.getByText('Em março, como decidido.')).toBeVisible()
  await expect(p.getByRole('button', { name: /consultada/ })).toBeVisible()

  // Modo automático: executa, avalia, corrige; pausa e orientação no caminho
  await p.getByRole('button', { name: 'Nova conversa' }).click()
  await p.getByRole('radio', { name: 'Automático' }).click()
  slow = true
  await input.fill('Desenvolva a estratégia completa da loja'); await input.press('Enter')
  await expect(p.getByRole('button', { name: 'Assumir o controle' })).toBeVisible()
  await p.waitForTimeout(200)
  await shot(p, '7-automatico')
  await p.getByRole('button', { name: 'Pausar' }).click()
  await expect(p.getByText('Pausado')).toBeVisible()
  await input.fill('Considere um tom jovem'); await input.press('Enter')
  await expect(p.getByText('Você orientou: Considere um tom jovem')).toBeVisible()
  await p.getByRole('button', { name: 'Retomar' }).click()
  await expect(p.getByText('Orçamento de R$ 20 mil.')).toBeVisible({ timeout: 20_000 })
  await expect(p.getByText('Concluído')).toBeVisible()
  await p.getByRole('button', { name: /Concluído/ }).click()
  await p.getByRole('button', { name: /Concluído/ }).click()
  await shot(p, '8-automatico-fim')
  expect(api.seen.some((s) => s.prompt.includes('Considere um tom jovem'))).toBe(true)

  // Imagem: gerada, mostrada na conversa e guardada no Vault
  await p.getByRole('button', { name: 'Nova conversa' }).click()
  await input.fill('Crie uma imagem de uma vitrine azul'); await input.press('Enter')
  await expect(p.locator('.pics img')).toBeVisible()
  expect(api.seen.at(-1)!.body.model).toBe('gpt-image-2.6-flare')

  // Interromper
  await p.getByRole('button', { name: 'Nova conversa' }).click()
  await input.fill('Prepare outro plano'); await input.press('Enter')
  await p.getByRole('button', { name: 'Executar plano' }).click()
  await p.getByRole('button', { name: 'Interromper' }).click()
  await expect(p.getByText('Interrompido por você.')).toBeVisible()

  // Excluir no meio da execução não deixa rastro no histórico
  await p.getByRole('button', { name: 'Nova conversa' }).click()
  await input.fill('Elabore algo para excluir'); await input.press('Enter')
  await p.getByRole('button', { name: 'Executar plano' }).click()
  await expect(p.getByText('Em andamento')).toBeVisible()
  const total = await p.locator('.scroller .item').count()
  await p.getByRole('button', { name: 'Opções da conversa' }).click()
  await p.getByRole('menuitem', { name: 'Excluir' }).click()
  await p.getByRole('button', { name: 'Excluir', exact: true }).click()
  await expect(p.getByRole('heading', { name: 'Qual é o objetivo?' })).toBeVisible()
  await p.waitForTimeout(600)
  expect(await p.locator('.scroller .item').count()).toBe(total - 1)
  slow = false

  // Projeto
  await p.getByRole('button', { name: 'Novo projeto' }).click()
  await p.getByLabel('Nome').fill('Loja de roupas')
  await p.getByLabel('Instruções para as IAs').fill('INSTRUCAO_DO_PROJETO')
  await p.getByRole('button', { name: 'Criar projeto' }).click()
  await p.waitForTimeout(500)
  await fs.writeFile(path.join(base, 'tabela.csv'), 'camiseta;90')
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, path.join(base, 'tabela.csv'))
  await p.getByRole('button', { name: 'Adicionar arquivos de texto' }).click()
  await expect(p.getByText('tabela.csv')).toBeVisible()
  await expect(p.getByLabel('Nome')).toHaveValue('Loja de roupas')
  await shot(p, '9-projeto')
  await p.getByRole('button', { name: 'Fechar' }).click()
  await input.fill('Oi projeto'); await input.press('Enter')
  await expect(p.getByText('Olá! Como posso ajudar?')).toBeVisible()
  const sys = JSON.stringify(api.seen.at(-1)!.body)
  expect(sys).toContain('INSTRUCAO_DO_PROJETO'); expect(sys).toContain('camiseta;90')

  // Falar em vez de digitar
  await input.fill('Já escrito.')
  await p.getByRole('button', { name: 'Falar', exact: true }).click()
  await expect(p.getByText('0:02')).toBeVisible()
  await shot(p, '9a-voz')
  await p.getByRole('button', { name: 'Concluir gravação' }).click()
  await expect(input).toHaveValue('Já escrito. Texto que eu falei.')
  expect(api.seen.at(-1)!.body.form).toMatch(/RIFF[\s\S]{4}WAVEfmt/)
  await p.getByRole('button', { name: 'Falar', exact: true }).click()
  await p.getByRole('button', { name: 'Cancelar gravação' }).click()
  await expect(input).toHaveValue('Já escrito. Texto que eu falei.')
  expect(await p.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'liberou', (e) => e.name))).toBe('NotAllowedError')

  // Painel de gastos
  await p.getByRole('button', { name: 'Gastos' }).click()
  await expect(p.getByRole('heading', { name: 'Por IA neste mês' })).toBeVisible()
  await expect(p.locator('.spend li')).toHaveCount(2)
  await p.locator('.day').last().hover()
  await shot(p, '9e-gastos')
  await p.getByRole('button', { name: 'Fechar' }).click()

  // Conversas e projetos do Claude trazidos pelo arquivo de exportação oficial
  await fs.writeFile(path.join(base, 'claude.zip'), zip(claudeExport()))
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, path.join(base, 'claude.zip'))
  const nexusArea = p.getByRole('region', { name: 'Conversas por IA' })
  await nexusArea.getByRole('button', { name: 'Claude', exact: true }).click()
  await nexusArea.getByRole('button', { name: 'Trazer do Claude' }).click()
  await shot(p, '9b-trazer')
  await p.getByRole('button', { name: 'Escolher o arquivo' }).click()
  await expect(p.getByText('Trazido do Claude: 8 conversas e 1 projeto.')).toBeVisible()
  await nexusArea.getByRole('button', { name: /Mostrar mais/ }).click()
  await shot(p, '9c-lateral')
  await nexusArea.getByRole('button', { name: 'Assunto 0' }).click()
  await expect(p.getByText('Resposta antiga 0')).toBeVisible()
  await input.fill('Oi, continue'); await input.press('Enter')
  await expect(p.getByText('Olá! Como posso ajudar?')).toBeVisible()
  expect(api.seen.at(-1)!.provider).toBe('anthropic')
  expect(JSON.stringify(api.seen.at(-1)!.body)).toContain('Pergunta antiga 0')
  const made = p.getByRole('region', { name: 'Feito no Nexus' })
  await expect(made.getByRole('button', { name: 'Assunto 0' })).toBeVisible()
  await expect(made.getByRole('button', { name: 'Loja de roupas', exact: true })).toBeVisible()
  await shot(p, '9d-nexus')
  await nexusArea.getByRole('button', { name: 'Site da clínica' }).click()
  await expect(p.getByRole('heading', { name: 'Site da clínica' })).toBeVisible()
  await input.fill('Oi clínica'); await input.press('Enter')
  await expect(p.getByText('Olá! Como posso ajudar?')).toBeVisible()
  expect(JSON.stringify(api.seen.at(-1)!.body)).toMatch(/INSTRUCAO_TRAZIDA[\s\S]*DOC_TRAZIDO/)

  await p.getByRole('button', { name: 'Configurações' }).click()
  await shot(p, '10-config-ias')
  await expect(p.getByText(/1 de 10 imagens/)).toBeVisible()
  await p.locator('.airow', { hasText: 'Claude' }).getByRole('button', { name: 'Editar' }).click()
  await p.getByLabel('Limite de tokens por dia').fill('1500')
  await p.getByLabel('Quanto usar').scrollIntoViewIfNeeded()
  await shot(p, '10b-limites')
  await p.getByRole('button', { name: 'Salvar', exact: true }).click()
  await expect(p.getByText(/de 2 mil tokens hoje|limite de hoje atingido/).first()).toBeVisible()
  await p.getByRole('tab', { name: 'Obsidian' }).click()
  await expect(p.getByText(/notas disponíveis/)).toBeVisible()
  await shot(p, '11-config-obsidian')
  await p.getByRole('tab', { name: 'Execução' }).click()
  await shot(p, '12-config-execucao')
  await p.waitForTimeout(600)
  await app.close()

  // O que ficou no Vault
  const root = path.join(vault, 'NEXUS AI')
  const files = (await fs.readdir(root, { recursive: true })).map((f) => f.split(path.sep).join('/'))
  const find = (re: RegExp) => files.filter((f) => re.test(f))
  expect(find(/^Conversas\/.+\.md$/)).toHaveLength(8) // só a conversa trazida que foi continuada entra; a nota da conversa excluída fica, pois a exclusão dela não foi autorizada
  expect(find(/^Tarefas\/.+\.md$/).length).toBe(4)
  expect(find(/^Pesquisas\/.+\.md$/).length).toBeGreaterThan(0)
  expect(find(/^Resultados\/Plano da loja\.md$/)).toHaveLength(1)
  expect(find(/^Resultados\/.*vitrine azul\.png$/)).toHaveLength(1)
  expect(find(/^Projetos\/Loja de roupas\/(Loja de roupas\.md|Arquivos\/tabela\.csv|Conversas\/.+\.md)$/)).toHaveLength(3)
  expect(find(/\.tmp$/)).toHaveLength(0)
  for (const f of find(/^Tarefas\//)) expect(await fs.readFile(path.join(root, f), 'utf8')).not.toContain('<memoria>')
  expect(await fs.readFile(path.join(root, 'Memória/Memória geral.md'), 'utf8')).toContain('março')
  expect(await fs.readFile(path.join(vault, 'Nota pessoal.md'), 'utf8')).toBe('intocada')
  // A chave não aparece em nenhum arquivo, nem do app nem do Vault
  for (const dir of [vault, path.join(base, 'dados', 'dados')]) for (const f of await fs.readdir(dir, { recursive: true })) {
    const full = path.join(dir, f)
    if ((await fs.stat(full)).isFile()) expect(await fs.readFile(full, 'utf8')).not.toContain('sk-segredo-123')
  }

  // Edição feita no Obsidian com o app fechado, e perda total dos dados locais
  const note = path.join(root, find(/^Conversas\/.*Lembra.*\.md$/)[0])
  await fs.writeFile(note, (await fs.readFile(note, 'utf8')).replace('Em março, como decidido.', 'Mudou para abril.'))
  await fs.rm(path.join(base, 'dados', 'dados', 'conversas'), { recursive: true })
  await fs.rm(path.join(base, 'dados', 'dados', 'conversas.json'))
  await fs.rm(path.join(base, 'dados', 'dados', 'projetos.json'))
  ;[app, p] = await launch()
  await p.getByRole('button', { name: /Lembra quando/ }).first().click()
  await expect(p.getByText('Mudou para abril.')).toBeVisible()
  await expect(p.getByRole('button', { name: 'Loja de roupas', exact: true })).toBeVisible()
  await app.close()
  api.close()
  expect(errors).toEqual([])
  if (process.env.KEEP) console.log(base)
  else await fs.rm(base, { recursive: true, force: true })
})
