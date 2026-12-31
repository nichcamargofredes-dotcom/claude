import type { AIConfig, Conversation } from '@shared/types'
import { DEFAULTS } from '../src/main/store'

export const ai = (id: string, o: Partial<AIConfig> = {}): AIConfig => ({
  id, catalogId: 'anthropic', name: id.toUpperCase(), model: 'claude-opus-5-6', enabled: true, hue: 0, web: false, strengths: 'x', use: 'normal', dailyTokens: null, dailyImages: null, imageModel: '', priceIn: 4, priceOut: 20, ...o
})
export const conv = (o: Partial<Conversation> = {}): Conversation => ({
  id: 'conv1', title: 'Nova', objective: '', projectId: null, createdAt: Date.parse('2026-12-31T10:00:00'), updatedAt: Date.now(), mode: 'manual',
  participants: null, messages: [], runs: {}, synced: {}, ...o
})
export const settings = (o: Partial<typeof DEFAULTS> = {}) => ({ ...structuredClone(DEFAULTS), ...o })
