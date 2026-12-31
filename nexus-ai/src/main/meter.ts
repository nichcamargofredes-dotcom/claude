import type { AIConfig, AIUsage } from '@shared/types'

export interface MeterData { day: string; use: Record<string, { tokens: number; images: number }>; blocked: Record<string, number> }
const today = () => new Date().toLocaleDateString('sv')

/** Quanto cada IA já foi usada hoje, e quais o provedor bloqueou por limite ou falta de saldo. */
export class Meter {
  constructor(private data: MeterData = { day: today(), use: {}, blocked: {} }, private changed: (d: MeterData) => void = () => {}) {}

  private of(id: string) {
    if (this.data.day !== today()) { this.data.day = today(); this.data.use = {} }
    return (this.data.use[id] ??= { tokens: 0, images: 0 })
  }
  add(id: string, tokens: number, images = 0) {
    const u = this.of(id)
    u.tokens += tokens
    u.images = Math.max(0, u.images + images)
    this.changed(this.data)
  }
  block(id: string, ms: number) { this.data.blocked[id] = Date.now() + ms; this.changed(this.data) }
  unblock(id: string) { if (this.data.blocked[id]) { delete this.data.blocked[id]; this.changed(this.data) } }

  tokensLeft(ai: AIConfig) { return ai.dailyTokens === null ? Infinity : ai.dailyTokens - this.of(ai.id).tokens }
  imagesLeft(ai: AIConfig) { return !ai.imageModel ? 0 : ai.dailyImages === null ? Infinity : Math.max(0, ai.dailyImages - this.of(ai.id).images) }

  usage(ai: AIConfig): AIUsage {
    const u = this.of(ai.id)
    const left = this.tokensLeft(ai)
    const level = left <= 0 ? 'out' : (this.data.blocked[ai.id] ?? 0) > Date.now() ? 'blocked' : ai.dailyTokens !== null && left < ai.dailyTokens * 0.2 ? 'low' : 'ok'
    return { ...u, level }
  }
}
