import type { AIConfig, CatalogEntry } from './types'

/**
 * Provedores conhecidos. Para acrescentar um que fale o protocolo da OpenAI,
 * basta uma nova entrada com adapter "compat" e a baseURL.
 * Os preços são sugestões iniciais (US$/milhão de tokens) e podem ser editados no app.
 */
export const CATALOG: CatalogEntry[] = [
  {
    id: 'conta-chatgpt', name: 'Minha conta ChatGPT', short: 'ChatGPT', adapter: 'codex', account: 'codex', family: 'openai', needsKey: false, web: false, note: 'Sem chave e sem crédito. Vale o limite da sua conta.',
    strengths: 'escrita, conversa, resumos, organização', use: 'livre', hue: 150, models: [{ id: 'automático', priceIn: 0, priceOut: 0 }]
  },
  {
    id: 'conta-claude', name: 'Minha conta Claude', short: 'Claude', adapter: 'claude', account: 'claude', family: 'anthropic', needsKey: false, web: true, note: 'Sem chave e sem crédito. Precisa de plano pago, como Pro ou Max.',
    strengths: 'programação, análise profunda, revisão, correção', use: 'poupar', hue: 18,
    models: [{ id: 'sonnet', priceIn: 0, priceOut: 0 }, { id: 'opus', priceIn: 0, priceOut: 0 }, { id: 'haiku', priceIn: 0, priceOut: 0 }]
  },
  {
    id: 'openai', family: 'openai', note: 'Com chave de API. Usa crédito pago à parte.', voice: true, keyUrl: 'https://platform.openai.com/api-keys', billingUrl: 'https://platform.openai.com/settings/organization/billing/overview', name: 'ChatGPT', adapter: 'openai', needsKey: true, keyHint: 'sk-…', web: true,
    strengths: 'escrita, conversa, resumos, pesquisa na web, organização', use: 'livre', hue: 150, images: ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'],
    models: [
      { id: 'gpt-6.2-sol', priceIn: 2, priceOut: 10 },
      { id: 'gpt-6.2-astra', priceIn: 8, priceOut: 40 }
    ]
  },
  {
    id: 'anthropic', family: 'anthropic', note: 'Com chave de API. Usa crédito pago à parte.', keyUrl: 'https://platform.claude.com/settings/keys', billingUrl: 'https://platform.claude.com/buy_credits', name: 'Claude', adapter: 'anthropic', needsKey: true, keyHint: 'sk-ant-…', web: true,
    strengths: 'programação, análise profunda, revisão, correção', use: 'poupar', hue: 18,
    models: [
      { id: 'claude-opus-5-6', priceIn: 4, priceOut: 20 },
      { id: 'claude-sonnet-5-6', priceIn: 2, priceOut: 10 },
      { id: 'claude-haiku-5-5', priceIn: 0.1, priceOut: 0.5 },
      { id: 'claude-fable-5-2', priceIn: 8, priceOut: 40 }
    ]
  },
  {
    id: 'gemini', note: 'Com chave de API. Tem uso gratuito com limite.', voice: true, keyUrl: 'https://aistudio.google.com/apikey', name: 'Gemini', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    strengths: 'documentos longos, imagens, síntese'
  },
  {
    id: 'deepseek', keyUrl: 'https://platform.deepseek.com/api_keys', billingUrl: 'https://platform.deepseek.com/top_up', name: 'DeepSeek', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://api.deepseek.com', strengths: 'raciocínio, matemática, programação'
  },
  {
    id: 'mistral', keyUrl: 'https://console.mistral.ai/api-keys', name: 'Mistral', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://api.mistral.ai/v1', strengths: 'respostas rápidas, textos em vários idiomas'
  },
  {
    id: 'xai', keyUrl: 'https://console.x.ai', name: 'Grok', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://api.x.ai/v1', strengths: 'raciocínio, respostas diretas'
  },
  {
    id: 'openrouter', keyUrl: 'https://openrouter.ai/settings/keys', billingUrl: 'https://openrouter.ai/settings/credits', name: 'OpenRouter', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://openrouter.ai/api/v1', strengths: 'acesso a vários modelos'
  },
  {
    id: 'ollama', keyUrl: 'https://ollama.com/download', name: 'Ollama (local)', adapter: 'compat', needsKey: false, web: false, models: [],
    baseURL: 'http://localhost:11434/v1', strengths: 'tarefas simples e privadas, sem custo'
  },
  {
    id: 'custom', name: 'Outra IA', adapter: 'compat', needsKey: false, web: false, models: [],
    strengths: 'uso geral'
  }
]

export const catalogOf = (id: string): CatalogEntry =>
  CATALOG.find((c) => c.id === id) ?? CATALOG[CATALOG.length - 1]

/** Matizes para IAs sem cor própria no catálogo, na ordem em que são adicionadas. */
export const HUES = [275, 205, 330, 48, 180, 95]

/** Preferências iniciais de uso de cada provedor. */
export const aiDefaults = (e: CatalogEntry): Pick<AIConfig, 'use' | 'dailyTokens' | 'dailyImages' | 'imageModel'> =>
  ({ use: e.use ?? 'normal', dailyTokens: null, dailyImages: e.images ? 10 : null, imageModel: e.images?.[0] ?? '' })
