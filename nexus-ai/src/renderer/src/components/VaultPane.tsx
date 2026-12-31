import { useEffect, useState } from 'react'
import { Check, FolderOpen, Loader, X } from 'lucide-react'
import type { AutosaveOptions, VaultCandidate, VaultTest } from '@shared/types'
import { nexus } from '../api'
import { attempt, useUI } from '../state'
import { Toggle } from './ui'

export function VaultPicker({ onConnected }: { onConnected?(): void }) {
  const [found, setFound] = useState<VaultCandidate[]>([])
  const [test, setTest] = useState<VaultTest | null>(null)
  const [pick, setPick] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { nexus.detectVaults().then(setFound, () => {}) }, [])
  const connect = async (p: string) => {
    setPick(p); setBusy(true); setTest(null)
    await attempt(async () => { const t = await nexus.connectVault(p); setTest(t); if (t.ok) onConnected?.() })
    setBusy(false)
  }
  return <div className="picker">
    {found.length > 0 && <p>Vaults que o Obsidian conhece neste computador:</p>}
    {found.map((v) => <button className="vault" key={v.path} disabled={busy} onClick={() => void connect(v.path)}><b>{v.name}</b><small>{v.path}</small></button>)}
    <button className="add" disabled={busy} onClick={() => void attempt(async () => { const p = await nexus.chooseVault(); if (p) await connect(p) })}><FolderOpen />{found.length ? 'Escolher outra pasta' : 'Escolher a pasta do Vault'}</button>
    {busy && <p className="testing"><Loader className="spin" />Testando leitura e gravação</p>}
    {test && <ul className="tests" aria-label="Resultado do teste">{test.steps.map((s) => <li key={s.label} className={s.ok ? 'ok' : 'bad'}>{s.ok ? <Check /> : <X />}<span>{s.label}{s.detail && <small>{s.detail}</small>}</span></li>)}
      {test.ok && !test.isVault && <li><span><small>Esta pasta ainda não tem a configuração do Obsidian. Abra-a no Obsidian como Vault para ver as notas: {pick}</small></span></li>}</ul>}
  </div>
}

const SAVE: [keyof AutosaveOptions, string, string][] = [
  ['conversas', 'Conversas', 'Cada conversa em uma nota'], ['tarefas', 'Tarefas', 'Como as IAs dividiram e executaram o trabalho'],
  ['pesquisas', 'Pesquisas', 'O que foi levantado em cada pesquisa'], ['resultados', 'Arquivos produzidos', 'Documentos, tabelas e códigos'],
  ['memoria', 'Memória', 'Decisões, preferências e fatos para o futuro']
]

export function VaultPane() {
  const { vault, settings } = useUI((s) => s.app!)
  const [folders, setFolders] = useState<string[]>([])
  const [change, setChange] = useState(false)
  const v = settings.vault
  useEffect(() => { if (vault.connected) nexus.listVaultFolders().then(setFolders, () => {}) }, [vault.connected, vault.path])
  if (!vault.path || change) return <>
    <p className="lead">Escolha a pasta do seu Vault. O NEXUS AI cria uma pasta própria dentro dela e só grava ali.</p>
    <VaultPicker onConnected={() => setChange(false)} />{change && <div className="actions"><button className="quiet" onClick={() => setChange(false)}>Cancelar</button></div>}</>
  const toggleFolder = (f: string, on: boolean) => void attempt(() => nexus.updateVault({ readFolders: on ? [...v.readFolders, f] : v.readFolders.filter((x) => x !== f) }))
  return <>
    <div className="airow"><i className={`dot ${vault.error ? 'warn' : 'ok'}`} /><div><b>{vault.name}</b><small>{vault.path}</small></div>
      <button className="quiet" onClick={() => setChange(true)}>Trocar</button><button className="quiet" onClick={() => void attempt(() => nexus.disconnectVault())}>Desconectar</button></div>
    {vault.error ? <p className="result bad" role="alert">{vault.error}</p>
      : <p className="sub">{vault.indexing ? 'Lendo as notas…' : `${vault.indexed} ${vault.indexed === 1 ? 'nota disponível' : 'notas disponíveis'} para consulta das IAs.`}</p>}
    <h3>Salvar automaticamente</h3>
    {SAVE.map(([k, label, hint]) => <Toggle key={k} label={label} hint={hint} on={v.autosave[k]} onChange={(on) => void attempt(() => nexus.updateVault({ autosave: { ...v.autosave, [k]: on } }))} />)}
    <h3>Pastas que as IAs podem consultar</h3>
    <p className="sub">Trechos relevantes das pastas liberadas são enviados aos provedores das IAs junto com o seu pedido. Nada é gravado fora da pasta NEXUS AI.</p>
    <Toggle label="NEXUS AI" on disabled onChange={() => {}} />
    {folders.map((f) => <Toggle key={f} label={f} on={v.readFolders.includes(f)} onChange={(on) => toggleFolder(f, on)} />)}
    <Toggle label="Notas soltas na raiz do Vault" on={v.readFolders.includes('')} onChange={(on) => toggleFolder('', on)} />
  </>
}
