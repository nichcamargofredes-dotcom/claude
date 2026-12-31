import { useEffect, useState } from 'react'
import { PanelLeft, SquarePen } from 'lucide-react'
import { nexus } from './api'
import { Chat } from './components/Chat'
import { Onboarding, ProjectDialog, SettingsDialog } from './components/Panels'
import { Sidebar } from './components/Sidebar'
import { Dialog } from './components/ui'
import { attempt, boot, useUI } from './state'

let started = false

export function App() {
  const { app, panel, approvals, toast } = useUI()
  const [side, setSide] = useState(() => localStorage.getItem('side') !== '0')
  useEffect(() => { if (!started) { started = true; void attempt(boot) } }, [])
  useEffect(() => { localStorage.setItem('side', side ? '1' : '0') }, [side])
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey) return
      if (e.key === 'n') { e.preventDefault(); void useUI.getState().fresh() }
      if (e.key === 'b') { e.preventDefault(); setSide((s) => !s) }
      if (e.key === ',') { e.preventDefault(); useUI.getState().show({ kind: 'settings', tab: 'ias' }) }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  const ask = approvals[0]
  const answer = (yes: boolean) => void attempt(() => nexus.answerApproval(ask.id, yes))
  return <>
    {!app ? <div className="drag" /> : !app.settings.onboarded ? <Onboarding /> : <div className="app">
      <div className="drag" />
      {side ? <Sidebar onHide={() => setSide(false)} /> : <div className="mini-side"><button className="icon" aria-label="Mostrar barra lateral" onClick={() => setSide(true)}><PanelLeft /></button><button className="icon" aria-label="Nova conversa" onClick={() => void useUI.getState().fresh()}><SquarePen /></button></div>}
      <Chat />
      {panel?.kind === 'settings' && <SettingsDialog tab={panel.tab} edit={panel.edit} />}
      {panel?.kind === 'project' && <ProjectDialog key={panel.id ?? 'novo'} id={panel.id} />}
    </div>}
    {ask && <Dialog key={ask.id} title={ask.title} className="mini" onClose={() => answer(false)}><p>{ask.detail}</p>
      <div className="actions"><button className="quiet" onClick={() => answer(false)}>{ask.deny}</button><button className="primary" onClick={() => answer(true)}>{ask.confirm}</button></div></Dialog>}
    {toast && <div className={`toast ${toast.bad ? 'bad' : ''}`} role="status">{toast.text}</div>}
  </>
}
