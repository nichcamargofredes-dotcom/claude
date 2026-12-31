import { type ReactNode, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { AIView } from '@shared/types'
import { tint } from '../state'

/** Marca: dois fios que se cruzam em um ponto. */
export const Mark = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden>
    <path d="M12 52V12c0 22 40 18 40 40V12" stroke="url(#nx)" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="32" cy="32" r="6.5" fill="#fff" />
    <defs><linearGradient id="nx" x1="12" y1="12" x2="52" y2="52" gradientUnits="userSpaceOnUse"><stop stopColor="#a9ccff" /><stop offset="1" stopColor="#3b78f0" /></linearGradient></defs>
  </svg>
)

export const Dot = ({ ai, on = true }: { ai?: Pick<AIView, 'hue'>; on?: boolean }) => <i className="dot" style={{ background: tint(ai), opacity: on ? 1 : 0.35 }} />

export function Dialog({ title, onClose, children, className = '' }: { title: string; onClose(): void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} className={className} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }}
      onMouseDown={(e) => { if (e.target === ref.current) onClose() }}>
      <div className="sheet">
        <header><h2>{title}</h2><button className="icon" aria-label="Fechar" onClick={onClose}><X /></button></header>
        {children}
      </div>
    </dialog>
  )
}

export const Toggle = ({ on, onChange, label, hint, disabled }: { on: boolean; onChange(v: boolean): void; label: string; hint?: string; disabled?: boolean }) => (
  <label className="toggle"><span>{label}{hint && <small>{hint}</small>}</span>
    <input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /></label>
)

export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) => (
  <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
)

export function Menu({ button, label, items }: { button: ReactNode; label: string; items: { text: string; icon?: ReactNode; bad?: boolean; run(): void }[] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', away); window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc) }
  }, [open])
  return (
    <div className="menu" ref={ref}>
      <button className="icon" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{button}</button>
      {open && <div role="menu">{items.map((i) => (
        <button role="menuitem" key={i.text} className={i.bad ? 'bad' : ''} onClick={() => { setOpen(false); i.run() }}>{i.icon}{i.text}</button>))}</div>}
    </div>
  )
}
