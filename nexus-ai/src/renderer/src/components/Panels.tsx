import { useState } from 'react'
import { FileText, Plus, X } from 'lucide-react'
import type { Limits } from '@shared/types'
import { nexus } from '../api'
import { attempt, useUI } from '../state'
import { AIsPane } from './AIs'
import { SpendingPane } from './Spending'
import { Dialog, Field, Mark, Toggle } from './ui'
import { VaultPane, VaultPicker } from './VaultPane'

const LIMITS: [keyof Limits, string, string][] = [
  ['maxCostUSD', 'Orçamento por tarefa (US$)', 'Reservado antes de cada chamada, para não ser ultrapassado.'], ['maxSteps', 'Etapas por tarefa', ''],
  ['maxCycles', 'Rodadas de avaliação no modo automático', ''], ['maxMinutes', 'Tempo por tarefa (minutos)', 'Pausas não contam.'], ['maxParallel', 'Etapas ao mesmo tempo', '']
]

function ExecPane() {
  const { settings, version } = useUI((s) => s.app!)
  const save = (p: Parameters<typeof nexus.updateSettings>[0]) => void attempt(() => nexus.updateSettings(p))
  return <>
    <Toggle label="Mostrar o plano antes de executar" hint="No modo manual, você ajusta as etapas e as IAs antes de começar." on={settings.approvePlan} onChange={(approvePlan) => save({ approvePlan })} />
    <Field label="IA que coordena" hint="Monta os planos e responde às mensagens simples."><select value={settings.coordinatorId ?? ''} onChange={(e) => save({ coordinatorId: e.target.value || null })}>
      <option value="">Automática: a mais adequada</option>{settings.ais.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
    <h3>Limites</h3>
    {LIMITS.map(([k, label, hint]) => <Field key={`${k}${settings.limits[k]}`} label={label} hint={hint}><input inputMode="decimal" defaultValue={String(settings.limits[k]).replace('.', ',')}
      onBlur={(e) => { const n = Number(e.target.value.replace(',', '.')); if (Number.isFinite(n) && n > 0 && n !== settings.limits[k]) save({ limits: { ...settings.limits, [k]: n } }); else e.target.value = String(settings.limits[k]).replace('.', ',') }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} /></Field>)}
    <h3>Atualizações</h3>
    <Toggle label="Atualizar automaticamente" hint="Baixa a versão nova em segundo plano e instala quando você fecha o NEXUS." on={settings.autoUpdate} onChange={(autoUpdate) => save({ autoUpdate })} />
    <div className="actions"><small className="grow">NEXUS AI {version}</small><button className="quiet" onClick={() => void attempt(async () => { const v = await nexus.checkUpdate(); useUI.getState().say(v ? `Versão ${v} encontrada. Avisaremos quando estiver pronta.` : 'Você já tem a versão mais recente.') })}>Procurar atualização</button></div>
  </>
}

const TABS = [['ias', 'Inteligências'], ['obsidian', 'Obsidian'], ['execucao', 'Execução'], ['gastos', 'Gastos']] as const

export function SettingsDialog({ tab, edit }: { tab: (typeof TABS)[number][0]; edit?: string }) {
  const show = useUI((s) => s.show)
  return <Dialog title="Configurações" onClose={() => show(null)}>
    <div className="tabs" role="tablist">{TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => show({ kind: 'settings', tab: id })}>{label}</button>)}</div>
    <div className="pane" role="tabpanel">
      {tab === 'ias' && <AIsPane edit={edit} setEdit={(id) => show({ kind: 'settings', tab: 'ias', edit: id })} />}
      {tab === 'obsidian' && <VaultPane />}{tab === 'execucao' && <ExecPane />}{tab === 'gastos' && <SpendingPane />}
    </div>
  </Dialog>
}

export function ProjectDialog({ id }: { id: string | null }) {
  const p = useUI((s) => s.app!.projects.find((x) => x.id === id))
  const connected = useUI((s) => s.app!.vault.connected)
  const { show, fresh, say } = useUI.getState()
  const [f, setF] = useState({ name: p?.name ?? '', description: p?.description ?? '', instructions: p?.instructions ?? '' })
  const [sure, setSure] = useState(false)
  const save = () => void attempt(async () => {
    const saved = await nexus.saveProject({ id: id ?? '', ...f })
    // O diálogo reabre já com o projeto salvo, sem esperar o aviso de atualização.
    useUI.setState(({ app }) => ({ app: app && { ...app, projects: [...app.projects.filter((x) => x.id !== saved.id), saved] } }))
    if (id) show(null)
    else { show({ kind: 'project', id: saved.id }); say('Projeto criado. Você já pode adicionar arquivos.'); void fresh(saved.id) }
  })
  return <Dialog title={p ? 'Projeto' : 'Novo projeto'} onClose={() => show(null)}>
    <form className="pane" onSubmit={(e) => { e.preventDefault(); save() }}>
      <Field label="Nome"><input autoFocus required maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Descrição"><textarea rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <Field label="Instruções para as IAs" hint="Valem para todas as conversas deste projeto."><textarea rows={4} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} /></Field>
      {p && <><h3>Arquivos compartilhados com as IAs</h3>
        <div className="chips">{p.files.map((x) => <span className="chip" key={x.id}><FileText />{x.name}<button type="button" aria-label={`Remover ${x.name}`} onClick={() => void attempt(() => nexus.removeProjectFile(p.id, x.id))}><X /></button></span>)}</div>
        <button type="button" className="add" onClick={() => void attempt(() => nexus.addProjectFiles(p.id))}><Plus />Adicionar arquivos de texto</button></>}
      <div className="actions">
        {p && (sure ? <button type="button" className="quiet bad" onClick={() => void attempt(async () => { await nexus.deleteProject(p.id); show(null) })}>Excluir do NEXUS{connected ? ' (as notas ficam no Vault)' : ''}</button>
          : <button type="button" className="quiet" onClick={() => setSure(true)}>Excluir projeto</button>)}
        <span className="grow" />{p?.vaultPath && <button type="button" className="quiet" onClick={() => void attempt(() => nexus.openNote(p.vaultPath!))}>Abrir no Obsidian</button>}
        <button className="primary" disabled={!f.name.trim()}>{p ? 'Salvar' : 'Criar projeto'}</button>
      </div>
    </form>
  </Dialog>
}

export function Onboarding() {
  const { vault, settings } = useUI((s) => s.app!)
  const [step, setStep] = useState<'vault' | 'ias'>('vault')
  const [edit, setEdit] = useState<string | undefined>()
  const done = () => void attempt(() => nexus.finishOnboarding())
  return <div className="onboard"><div className="drag" /><div className="card">
    <Mark size={44} />
    {step === 'vault' ? <>
      <h1>Onde fica o seu Obsidian?</h1>
      <p className="lead">Conversas, resultados e decisões serão guardados no seu Vault, em Markdown, e consultados pelas IAs quando forem úteis.</p>
      <VaultPicker />
      <div className="actions"><button className="quiet" onClick={() => setStep('ias')}>{vault.connected ? '' : 'Configurar depois'}</button><span className="grow" /><button className="primary" disabled={!vault.connected} onClick={() => setStep('ias')}>Continuar</button></div>
    </> : <>
      <h1>Quem vai trabalhar com você?</h1>
      <AIsPane edit={edit} setEdit={setEdit} />
      {!edit && <div className="actions"><button className="quiet" onClick={() => setStep('vault')}>Voltar</button><span className="grow" /><button className="primary" onClick={done}>{settings.ais.length ? 'Começar' : 'Entrar sem IA'}</button></div>}
    </>}
  </div></div>
}
