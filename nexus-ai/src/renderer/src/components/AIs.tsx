import { useEffect, useState } from 'react'
import { Check, ExternalLink, Loader, Plus } from 'lucide-react'
import { HUES, aiDefaults } from '@shared/catalog'
import type { AccountKind, AccountStatus, AIConfig, AIView, CatalogEntry } from '@shared/types'
import { nexus } from '../api'
import { attempt, tint, useUI } from '../state'
import { usageText } from './Stage'
import { Dot, Field, Toggle } from './ui'

const strip = ({ hasKey: _h, needsKey: _n, ...c }: AIView): AIConfig => c

function draftFor(e: CatalogEntry, existing: AIView[]): AIConfig {
  const m = e.models[0]
  const same = existing.filter((a) => a.catalogId === e.id || a.name === (e.short ?? e.name)).length
  return {
    id: crypto.randomUUID().replace(/-/g, '').slice(0, 12), catalogId: e.id, name: (e.short ?? e.name) + (same ? ` ${same + 1}` : ''), model: m?.id ?? '', enabled: true,
    hue: !same && e.hue !== undefined ? e.hue : HUES[existing.length % HUES.length], ...aiDefaults(e), web: e.web, strengths: e.strengths, priceIn: m?.priceIn ?? (e.id === 'ollama' ? 0 : null), priceOut: m?.priceOut ?? (e.id === 'ollama' ? 0 : null)
  }
}

const PROGRAM = { claude: { name: 'Claude Code', maker: 'Anthropic', site: 'Claude' }, codex: { name: 'Codex', maker: 'OpenAI', site: 'ChatGPT' } }

/** Conexão pela conta: o login é feito no programa oficial, em uma janela própria. */
function Account({ kind, onStatus }: { kind: AccountKind; onStatus(logged: boolean): void }) {
  const [st, setSt] = useState<AccountStatus | null>(null)
  const [opened, setOpened] = useState(false)
  const p = PROGRAM[kind]
  useEffect(() => {
    let live = true
    let timer = 0
    const look = async () => {
      const s = await nexus.accountStatus(kind).catch(() => null)
      if (!live) return
      if (s) { setSt(s); onStatus(s.loggedIn) }
      if (!s?.loggedIn) timer = window.setTimeout(() => void look(), 3000)
    }
    void look()
    return () => { live = false; clearTimeout(timer) }
  }, [kind])
  if (!st) return <p className="account"><Loader className="spin" />Procurando o {p.name}…</p>
  if (st.loggedIn) return <p className="account ok"><Check />Conectado à sua conta {p.site}</p>
  return <div className="account"><div>
    <p>{st.installed ? `Falta entrar com a sua conta ${p.site}.` : `Para usar sua conta, o NEXUS precisa do ${p.name}, programa oficial da ${p.maker}.`}</p>
    <small>{opened ? 'Siga os passos na janela que abriu e no navegador. Esta tela se atualiza sozinha.' : `Uma janela vai ${st.installed ? '' : `baixar e instalar o ${p.name} e `}abrir o login no navegador. O NEXUS não vê sua senha.`}</small>
    <button type="button" className={opened ? 'quiet' : 'primary'} onClick={() => void attempt(async () => { await nexus.accountSetup(kind); setOpened(true) })}>{opened ? 'Abrir a janela de novo' : st.installed ? 'Entrar com minha conta' : 'Instalar e entrar'}</button>
  </div></div>
}

export function AIForm({ initial, preset, onDone, onCancel }: { initial: AIView | null; preset?: string; onDone(): void; onCancel(): void }) {
  const { catalog, settings, secureStorage } = useUI((s) => s.app!)
  const [c, setC] = useState<AIConfig | null>(() => { const e = catalog.find((x) => x.id === preset); return initial ? strip(initial) : e ? draftFor(e, settings.ais) : null })
  const [key, setKey] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [test, setTest] = useState<{ state: 'idle' | 'busy' | 'ok' | 'bad'; text?: string }>({ state: 'idle' })
  const [more, setMore] = useState(false)
  const [logged, setLogged] = useState(false)
  const [swap, setSwap] = useState(true)
  const entry = catalog.find((e) => e.id === c?.catalogId)
  const ready = !!c && !!entry && (!entry.account || logged) && (!entry.needsKey || !!key.trim() || !!initial?.hasKey) && (entry.id !== 'custom' || !!c.baseURL)

  // Com a chave em mãos, a lista de modelos vem do próprio provedor.
  useEffect(() => {
    if (!c || !ready) return
    const t = setTimeout(() => { nexus.listModels({ config: c, key }).then(setModels, () => setModels([])) }, 600)
    return () => clearTimeout(t)
  }, [key, c?.catalogId, c?.baseURL, ready])

  if (!c || !entry) return <>
    <div className="providers">{catalog.map((e) => <button key={e.id} onClick={() => { setC(draftFor(e, settings.ais)); setMore(e.id === 'custom') }}><b>{e.name}</b><small>{e.id === 'custom' ? 'Qualquer API compatível com a da OpenAI' : e.note ?? e.strengths}</small></button>)}</div>
    <div className="actions"><button className="quiet" onClick={onCancel}>Voltar</button></div>
  </>

  // Com a conta conectada, a conexão por chave do mesmo serviço só gastaria crédito.
  const paid = entry.account && c.enabled ? settings.ais.filter((a) => a.enabled && a.catalogId === entry.family) : []
  const save = async () => {
    await nexus.saveAI({ config: c, key })
    if (swap) for (const a of paid) await nexus.saveAI({ config: { ...strip(a), enabled: false } })
  }
  const patch = (p: Partial<AIConfig>) => { setC({ ...c, ...p }); setTest({ state: 'idle' }) }
  const setModel = (model: string) => {
    const known = entry.models.find((m) => m.id === model)
    patch({ model, ...(known ? { priceIn: known.priceIn, priceOut: known.priceOut } : c.model !== model && entry.id !== 'ollama' ? { priceIn: null, priceOut: null } : {}) })
  }
  const options = [...new Set([...entry.models.map((m) => m.id), ...models])]
  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')))
  const runTest = async () => {
    setTest({ state: 'busy' })
    try { const r = await nexus.testAI({ config: c, key }); setTest({ state: 'ok', text: `Funcionando. Respondeu em ${(r.ms / 1000).toFixed(1).replace('.', ',')} s.` }) } catch (e) { setTest({ state: 'bad', text: (e as Error).message }) }
  }

  return <form onSubmit={(e) => { e.preventDefault(); void attempt(save).then((ok) => ok && onDone()) }}>
    <Field label="Nome"><input value={c.name} onChange={(e) => patch({ name: e.target.value })} required maxLength={40} /></Field>
    {entry.account ? <Account kind={entry.account} onStatus={setLogged} /> : <>
    {(entry.id === 'custom' || c.baseURL || more) && <Field label="Endereço da API" hint={entry.id === 'custom' ? 'Exemplo: https://api.provedor.com/v1' : `Deixe vazio para usar o endereço oficial.`}>
      <input value={c.baseURL ?? ''} onChange={(e) => patch({ baseURL: e.target.value })} placeholder={entry.baseURL ?? ''} required={entry.id === 'custom'} spellCheck={false} /></Field>}
    <Field label={entry.needsKey ? 'Chave de API' : 'Chave de API (opcional)'} hint={secureStorage ? 'Fica cifrada pelo Windows neste computador. Não vai para o Obsidian.' : 'Este sistema não oferece armazenamento seguro: a chave será esquecida ao fechar o app.'}>
      <input type="password" value={key} onChange={(e) => { setKey(e.target.value); setTest({ state: 'idle' }) }} placeholder={initial?.hasKey ? 'Chave salva. Cole outra para trocar.' : entry.keyHint ?? ''} autoComplete="off" spellCheck={false} /></Field>
    {entry.keyUrl && !c.baseURL && <div className="links">
      <button type="button" className="text" onClick={() => void nexus.openExternal(entry.keyUrl!)}><ExternalLink />{entry.needsKey ? 'Criar minha chave' : 'Baixar o programa'}</button>
      {entry.billingUrl && <button type="button" className="text" onClick={() => void nexus.openExternal(entry.billingUrl!)}><ExternalLink />Adicionar crédito</button>}
      {['openai', 'anthropic'].includes(entry.id) && <small>A assinatura do {entry.name} não inclui a API. Para usar sua conta, volte e escolha “Minha conta {entry.name}”.</small>}
    </div>}
    </>}
    <Field label="Modelo" hint={models.length ? `${models.length} modelos disponíveis na sua conta` : ready || entry.account ? undefined : 'A lista completa aparece depois de informar a chave.'}>
      <input list="modelos" value={c.model} onChange={(e) => setModel(e.target.value)} required spellCheck={false} placeholder="Escolha ou digite" />
      <datalist id="modelos">{options.map((m) => <option key={m} value={m} />)}</datalist></Field>
    <details className="more" open={!!initial || !entry.models.length}><summary>Uso, limites e preços</summary>
    <Field label="Pontos fortes" hint="O NEXUS usa isto para decidir quem faz cada etapa."><input value={c.strengths} onChange={(e) => patch({ strengths: e.target.value })} /></Field>
    <Field label="Quanto usar"><select value={c.use} onChange={(e) => patch({ use: e.target.value as AIConfig['use'] })}>
      <option value="livre">À vontade: escrita, conversas e rascunhos vão para ela</option><option value="normal">Normal: só os pontos fortes decidem</option><option value="poupar">Poupar: só quando for bem melhor na tarefa</option></select></Field>
    <Field label="Limite de tokens por dia" hint="Vazio: sem limite. Perto do limite ela passa a ser poupada; ao atingir, as outras IAs assumem.">
      <input inputMode="numeric" defaultValue={c.dailyTokens ?? ''} onChange={(e) => patch({ dailyTokens: num(e.target.value.replace(/\D/g, '')) })} placeholder="Exemplo: 200000" /></Field>
    {entry.images && <div className="pair">
      <Field label="Modelo de imagem" hint="Vazio: não gera imagens."><input list="modelos-imagem" value={c.imageModel} onChange={(e) => patch({ imageModel: e.target.value })} spellCheck={false} /><datalist id="modelos-imagem">{entry.images.map((m) => <option key={m} value={m} />)}</datalist></Field>
      <Field label="Imagens por dia" hint="Vazio: sem limite."><input inputMode="numeric" defaultValue={c.dailyImages ?? ''} onChange={(e) => patch({ dailyImages: num(e.target.value.replace(/\D/g, '')) })} /></Field>
    </div>}
    {!entry.account && <><div className="pair">
      <Field label="Preço de entrada"><input inputMode="decimal" defaultValue={c.priceIn ?? ''} key={`i${c.model}`} onChange={(e) => patch({ priceIn: num(e.target.value) })} placeholder="US$ por milhão" /></Field>
      <Field label="Preço de saída"><input inputMode="decimal" defaultValue={c.priceOut ?? ''} key={`o${c.model}`} onChange={(e) => patch({ priceOut: num(e.target.value) })} placeholder="US$ por milhão" /></Field>
    </div>
    <small className={c.priceIn === null || c.priceOut === null ? 'warn' : ''}>{c.priceIn === null || c.priceOut === null
      ? 'Sem os preços, o limite de orçamento não vale para esta IA. Os limites de etapas e de tempo continuam valendo.'
      : 'Em US$ por milhão de tokens. Usado para calcular gastos e respeitar o orçamento; confira na página do provedor.'}</small></>}
    </details>
    {entry.web && <Toggle on={c.web} onChange={(web) => patch({ web })} label="Pesquisar na web" hint={entry.account ? 'Usa a pesquisa do próprio Claude, dentro do limite da sua conta.' : 'Usa a pesquisa oficial do provedor, cobrada à parte.'} />}
    {!!paid.length && <Toggle on={swap} onChange={setSwap} label="Desligar a conexão por chave de API" hint={`${paid.map((a) => a.name).join(', ')}: usa crédito pago. Ela continua salva e pode ser religada.`} />}
    {!more && !entry.account && entry.id !== 'custom' && !c.baseURL && <button type="button" className="text" onClick={() => setMore(true)}>Usar outro endereço de API</button>}
    {test.text && <p className={`result ${test.state}`} role="status">{test.text}</p>}
    <div className="actions">
      <button type="button" className="quiet" onClick={onCancel}>Cancelar</button><span className="grow" />
      <button type="button" className="quiet" disabled={!ready || !c.model || test.state === 'busy'} onClick={() => void runTest()}>{test.state === 'busy' ? <Loader className="spin" /> : test.state === 'ok' ? <Check /> : null}Testar conexão</button>
      <button className="primary" disabled={!ready || !c.model}>Salvar</button>
    </div>
  </form>
}

export function AIsPane({ edit, setEdit }: { edit?: string; setEdit(id?: string): void }) {
  const { settings, usage } = useUI((s) => s.app!)
  const [removing, setRemoving] = useState<string | null>(null)
  if (edit) return <AIForm key={edit} preset={edit.startsWith('novo:') ? edit.slice(5) : undefined} initial={settings.ais.find((a) => a.id === edit) ?? null} onDone={() => setEdit()} onCancel={() => setEdit()} />
  return <>
    {settings.ais.map((a) => <div className="airow" key={a.id} style={{ '--c': tint(a) } as React.CSSProperties}>
      <Dot ai={a} on={a.enabled} />
      <div><b>{a.name}</b><small>{a.model}{a.use === 'livre' ? ' · uso à vontade' : a.use === 'poupar' ? ' · poupar' : ''}{a.needsKey && !a.hasKey && ' · falta a chave'}{usage[a.id] && ` · ${usageText(a, usage[a.id])}`}</small></div>
      {removing === a.id
        ? <><button className="quiet" onClick={() => setRemoving(null)}>Manter</button><button className="quiet bad" onClick={() => void attempt(() => nexus.removeAI(a.id))}>Remover {a.name}</button></>
        : <><button className="quiet" onClick={() => setEdit(a.id)}>Editar</button><button className="quiet" onClick={() => setRemoving(a.id)}>Remover</button>
          <input type="checkbox" role="switch" aria-label={`${a.name} ativa`} checked={a.enabled} onChange={(e) => void attempt(() => nexus.saveAI({ config: { ...strip(a), enabled: e.target.checked } }))} /></>}
    </div>)}
    {!settings.ais.length && <p className="lead">Conecte pelo menos uma IA. Com duas ou mais, elas passam a dividir o trabalho e revisar umas às outras.</p>}
    <button className="add" onClick={() => setEdit('new')}><Plus />Adicionar IA</button>
  </>
}
