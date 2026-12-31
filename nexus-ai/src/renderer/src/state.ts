import { create } from 'zustand'
import type { AIView, AppState, ApprovalRequest, Conversation, Run } from '@shared/types'
import { nexus, on } from './api'

export type Panel = { kind: 'settings'; tab: 'ias' | 'obsidian' | 'execucao' | 'gastos'; edit?: string } | { kind: 'project'; id: string | null } | null

interface UI {
  app: AppState | null
  conv: Conversation | null
  /** Projeto em que a próxima conversa nova será criada. */
  draftProject: string | null
  panel: Panel
  approvals: ApprovalRequest[]
  toast: { id: number; text: string; bad: boolean } | null
  open(id: string): Promise<void>
  fresh(projectId?: string | null): Promise<void>
  show(p: Panel): void
  say(text: string, bad?: boolean): void
}

let opening = 0
export const useUI = create<UI>((set, get) => ({
  app: null, conv: null, draftProject: null, panel: null, approvals: [], toast: null,
  async open(id) {
    const n = ++opening
    const conv = await nexus.getConversation(id)
    if (n === opening && conv) set({ conv })
  },
  async fresh(projectId = null) {
    const cur = get().conv
    if (cur && !cur.messages.length && cur.projectId === projectId) return
    const n = ++opening
    const conv = await nexus.createConversation(projectId)
    if (n === opening) set({ conv })
  },
  show: (panel) => set({ panel }),
  say(text, bad = false) {
    const id = Date.now()
    set({ toast: { id, text, bad } })
    setTimeout(() => { if (get().toast?.id === id) set({ toast: null }) }, bad ? 7000 : 3000)
  }
}))

/** Executa uma ação e mostra o erro, se houver. */
export const attempt = async (fn: () => Promise<unknown>, done?: string) => {
  try { await fn(); if (done) useUI.getState().say(done); return true } catch (e) { useUI.getState().say((e as Error).message, true); return false }
}

export async function boot() {
  on('state', (p) => useUI.setState((s) => (s.app ? { app: { ...s.app, ...p } } : {})))
  on('conversation', (c) => useUI.setState((s) => (s.conv?.id === c.id ? { conv: c } : {})))
  on('delta', (d) => useUI.setState((s) => {
    const run = s.conv?.runs[d.runId]
    if (!s.conv || s.conv.id !== d.convId || !run) return {}
    const steps = run.steps.map((x) => (x.id === d.stepId ? { ...x, output: x.output + d.text } : x))
    return { conv: { ...s.conv, runs: { ...s.conv.runs, [run.id]: { ...run, steps } } } }
  }))
  on('approval', (a) => useUI.setState((s) => ({ approvals: [...s.approvals, a] })))
  on('approvalClosed', ({ id }) => useUI.setState((s) => ({ approvals: s.approvals.filter((a) => a.id !== id) })))
  const app = await nexus.getState()
  useUI.setState({ app })
  await useUI.getState().fresh()
}

export const LIVE: Run['status'][] = ['planning', 'running', 'paused', 'reviewing']
export const liveRun = (c: Conversation | null) => (c ? Object.values(c.runs).find((r) => LIVE.includes(r.status)) : undefined)
export const tint = (ai?: Pick<AIView, 'hue'>) => (ai ? `hsl(${ai.hue} 72% 70%)` : 'var(--mute)')
export const useAI = (id?: string) => useUI((s) => s.app?.settings.ais.find((a) => a.id === id))
