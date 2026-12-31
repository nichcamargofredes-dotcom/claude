import { useEffect, useRef, useState } from 'react'
import { Check, Loader, Mic, X } from 'lucide-react'
import { nexus } from '../api'
import { attempt, useUI } from '../state'
import { MAX_SECONDS, type Recording, record } from '../voice'
import { Dialog } from './ui'

/** Ditado: grava, transcreve com uma IA conectada e devolve o texto para a pessoa conferir antes de enviar. */
export function MicButton({ onText }: { onText(t: string): void }) {
  const { settings, catalog } = useUI((s) => s.app!)
  const [state, setState] = useState<'idle' | 'opening' | 'recording' | 'writing'>('idle')
  const [secs, setSecs] = useState(0)
  const [help, setHelp] = useState(false)
  const rec = useRef<Recording | null>(null)
  const gone = useRef(false)
  const can = settings.ais.some((a) => a.enabled && catalog.find((c) => c.id === a.catalogId)?.voice)

  useEffect(() => { gone.current = false; return () => { gone.current = true; rec.current?.cancel(); rec.current = null } }, [])

  const start = () => {
    if (!can) return setHelp(true)
    setState('opening'); setSecs(0)
    void attempt(async () => {
      const r = await record()
      if (gone.current) return r.cancel()
      rec.current = r
      setState('recording')
    }).then((ok) => { if (!ok) setState('idle') })
  }
  const cancel = () => { rec.current?.cancel(); rec.current = null; setState('idle') }
  const finish = () => {
    const r = rec.current
    if (!r) return
    rec.current = null
    setState('writing')
    void attempt(async () => { const t = await nexus.transcribe(await r.finish()); if (!gone.current) onText(t) }).then(() => setState('idle'))
  }
  const stop = useRef(finish)
  stop.current = finish

  useEffect(() => {
    if (state !== 'recording') return
    const t0 = Date.now()
    const t = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); setSecs(s); if (s >= MAX_SECONDS) stop.current() }, 250)
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel() }
    window.addEventListener('keydown', esc)
    return () => { clearInterval(t); window.removeEventListener('keydown', esc) }
  }, [state])

  if (state === 'recording') return <div className="recording" role="status"><i />{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}
    <button className="icon small" aria-label="Cancelar gravação" title="Cancelar (Esc)" onClick={cancel}><X /></button>
    <button className="icon small" aria-label="Concluir gravação" title="Concluir e escrever" onClick={finish}><Check /></button></div>
  return <>
    <button className="icon" aria-label={state === 'writing' ? 'Escrevendo o que você falou' : 'Falar'} title="Falar em vez de digitar" disabled={state !== 'idle'} onClick={start}>{state === 'idle' ? <Mic /> : <Loader className="spin" />}</button>
    {help && <Dialog title="Falar por voz" className="mini" onClose={() => setHelp(false)}>
      <p>Para transformar sua fala em texto, conecte o <b>Gemini</b> (tem uso gratuito com limite) ou o <b>ChatGPT</b>.</p>
      <p className="sub">Sem conectar nada, o Windows também dita: clique na caixa de mensagem e aperte as teclas Windows + H.</p>
      <div className="actions"><button className="primary" onClick={() => { setHelp(false); useUI.getState().show({ kind: 'settings', tab: 'ias', edit: 'new' }) }}>Conectar uma IA</button></div>
    </Dialog>}
  </>
}
