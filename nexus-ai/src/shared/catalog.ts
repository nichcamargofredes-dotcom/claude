import type { CatalogEntry } from './types'

/**
 * Provedores conhecidos. Para acrescentar um que fale o protocolo da OpenAI,
 * basta uma nova entrada com adapter "compat" e a baseURL.
 * Os preços são sugestões iniciais (US$/milhão de tokens) e podem ser editados no app.
 */
export const CATALOG: CatalogEntry[] = [
  {
    id: 'openai', name: 'ChatGPT', adapter: 'openai', needsKey: true, keyHint: 'sk-…', web: true,
    strengths: 'pesquisa na web, organização de informações, revisão',
    models: [
      { id: 'gpt-6.2-sol', priceIn: 2, priceOut: 10 },
      { id: 'gpt-6.2-astra', priceIn: 8, priceOut: 40 }
    ]
  },
  {
    id: 'anthropic', name: 'Claude', adapter: 'anthropic', needsKey: true, keyHint: 'sk-ant-…', web: true,
    strengths: 'análise profunda, escrita, programação, correção',
    models: [
      { id: 'claude-opus-5-6', priceIn: 4, priceOut: 20 },
      { id: 'claude-sonnet-5-6', priceIn: 2, priceOut: 10 },
      { id: 'claude-haiku-5-5', priceIn: 0.1, priceOut: 0.5 },
      { id: 'claude-fable-5-2', priceIn: 8, priceOut: 40 }
    ]
  },
  {
    id: 'gemini', name: 'Gemini', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    strengths: 'documentos longos, imagens, síntese'
  },
  {
    id: 'deepseek', name: 'DeepSeek', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://api.deepseek.com', strengths: 'raciocínio, matemática, programação'
  },
  {
    id: 'mistral', name: 'Mistral', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://api.mistral.ai/v1', strengths: 'respostas rápidas, textos em vários idiomas'
  },
  {
    id: 'xai', name: 'Grok', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://api.x.ai/v1', strengths: 'raciocínio, respostas diretas'
  },
  {
    id: 'openrouter', name: 'OpenRouter', adapter: 'compat', needsKey: true, web: false, models: [],
    baseURL: 'https://openrouter.ai/api/v1', strengths: 'acesso a vários modelos'
  },
  {
    id: 'ollama', name: 'Ollama (local)', adapter: 'compat', needsKey: false, web: false, models: [],
    baseURL: 'http://localhost:11434/v1', strengths: 'tarefas simples e privadas, sem custo'
  },
  {
    id: 'custom', name: 'Outra IA', adapter: 'compat', needsKey: false, web: false, models: [],
    strengths: 'uso geral'
  }
]

export const catalogOf = (id: string): CatalogEntry =>
  CATALOG.find((c) => c.id === id) ?? CATALOG[CATALOG.length - 1]

/** Matizes das IAs, na ordem em que são adicionadas. */
export const HUES = [214, 32, 168, 282, 340, 95]
