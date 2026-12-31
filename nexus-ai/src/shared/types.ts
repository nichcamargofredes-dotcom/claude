export type AdapterKind = 'openai' | 'anthropic' | 'compat' | AccountKind

/** Programa oficial que usa a conta da pessoa em vez de chave de API. */
export type AccountKind = 'claude' | 'codex'
export interface AccountStatus { installed: boolean; loggedIn: boolean }

export interface CatalogModel { id: string; priceIn: number; priceOut: number }

/** livre = pode usar à vontade; poupar = só quando for claramente a melhor para a tarefa. */
export type AIUse = 'livre' | 'normal' | 'poupar'

export interface CatalogEntry {
  id: string
  name: string
  adapter: AdapterKind
  baseURL?: string
  needsKey: boolean
  /** Usa a conta da pessoa por um programa oficial. */
  account?: AccountKind
  /** Nome dado à IA conectada, quando difere do nome na lista. */
  short?: string
  /** Serviço de origem, para as conversas trazidas e o símbolo. */
  family?: ImportSource
  note?: string
  /** Página oficial em que a pessoa cria a chave, e a de crédito quando o uso é pré-pago. */
  keyUrl?: string
  billingUrl?: string
  keyHint?: string
  /** Oferece pesquisa na web nativa pela própria API. */
  web: boolean
  strengths: string
  /** Transcreve áudio pela API. */
  voice?: boolean
  use?: AIUse
  hue?: number
  /** Modelos de imagem oferecidos pela API; o primeiro é o sugerido. */
  images?: string[]
  models: CatalogModel[]
}

/** Uma IA conectada. A chave nunca faz parte deste objeto. */
export interface AIConfig {
  id: string
  catalogId: string
  name: string
  model: string
  enabled: boolean
  hue: number
  baseURL?: string
  web: boolean
  strengths: string
  use: AIUse
  /** Limites diários definidos pela pessoa; null = sem limite. */
  dailyTokens: number | null
  dailyImages: number | null
  /** Vazio = não gera imagens. */
  imageModel: string
  /** US$ por milhão de tokens; null = desconhecido. */
  priceIn: number | null
  priceOut: number | null
}
/** blocked = o provedor recusou por limite ou saldo; out = limite diário da pessoa atingido. */
export interface AIUsage { tokens: number; images: number; level: 'ok' | 'low' | 'out' | 'blocked' }
/** Gasto de uma IA em um dia. O nome fica guardado para o caso de a IA ser removida. */
export interface Spend { name: string; cost: number; tokens: number; images: number; /** Houve uso sem preço configurado. */ unpriced: boolean }
export type Spending = Record<string, Record<string, Spend>>
export interface UpdateInfo { version: string }
export interface AIView extends AIConfig { hasKey: boolean; needsKey: boolean }

export type Mode = 'manual' | 'auto'

export interface Limits {
  maxSteps: number
  maxCycles: number
  maxCostUSD: number
  maxMinutes: number
  maxParallel: number
}

export interface AutosaveOptions {
  conversas: boolean
  tarefas: boolean
  pesquisas: boolean
  resultados: boolean
  memoria: boolean
}

export interface VaultSettings {
  path: string | null
  /** Pastas de primeiro nível liberadas para leitura. "" = notas soltas na raiz. */
  readFolders: string[]
  autosave: AutosaveOptions
}

export interface Settings {
  ais: AIConfig[]
  coordinatorId: string | null
  approvePlan: boolean
  limits: Limits
  vault: VaultSettings
  /** Conversas e projetos excluídos no app cuja nota continua no Vault. */
  ignoredIds: string[]
  onboarded: boolean
  autoUpdate: boolean
}

export interface Attachment {
  id: string
  name: string
  kind: 'text' | 'image' | 'pdf'
  mime: string
  size: number
}

export interface MemoryRef { path: string; title: string }
export interface SavedFile { name: string; path: string }
/** Imagem gerada: a cópia local tem o id; path existe quando também foi para o Vault. */
export interface GeneratedImage { id: string; name: string; path?: string }
export interface Usage { input: number; cached: number; cacheWrite: number; output: number; searches: number }

export interface Message {
  id: string
  role: 'user' | 'ai'
  content: string
  at: number
  attachments?: Attachment[]
  aiId?: string
  aiName?: string
  model?: string
  runId?: string
  memory?: MemoryRef[]
  files?: SavedFile[]
  images?: GeneratedImage[]
  memorized?: string[]
}

export type StepKind = 'pesquisa' | 'analise' | 'criacao' | 'codigo' | 'imagem' | 'revisao' | 'correcao' | 'sintese'
export type StepStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped'

export interface Step {
  id: string
  title: string
  instruction: string
  aiId: string
  dependsOn: string[]
  kind: StepKind
  web: boolean
  status: StepStatus
  output: string
  cycle: number
  /** Por que esta IA ficou com a etapa. */
  why?: string
  note?: string
  error?: string
  image?: GeneratedImage
  cost?: number
  startedAt?: number
  endedAt?: number
}

export type RunStatus =
  | 'planning' | 'awaiting' | 'running' | 'paused' | 'reviewing' | 'done' | 'stopped' | 'limit' | 'error'

export interface Review { cycle: number; aiId: string; done: boolean; verdict: string; issues: string[] }

export interface Run {
  id: string
  goalMessageId: string
  goal: string
  mode: Mode
  /** Resposta simples de uma única IA, sem plano visível. */
  direct: boolean
  participants: string[]
  status: RunStatus
  steps: Step[]
  reviews: Review[]
  guidance: string[]
  cycle: number
  cost: number
  /** Alguma IA usada não tem preço configurado; o custo é parcial. */
  costPartial: boolean
  tokens: number
  calls: number
  stepsRun: number
  startedAt: number
  endedAt?: number
  activeMs: number
  /** Consumo já liberado por retomadas anteriores. */
  base: { cost: number; steps: number; cycles: number; ms: number }
  reason?: string
  /** Provedores (id do catálogo) que recusaram por falta de crédito. */
  noCredit?: string[]
}

export interface Conversation {
  id: string
  title: string
  objective: string
  projectId: string | null
  createdAt: number
  updatedAt: number
  mode: Mode
  /** null = o NEXUS escolhe. */
  participants: string[] | null
  messages: Message[]
  runs: Record<string, Run>
  vaultPath?: string
  /** Impressão digital de cada mensagem como foi gravada na nota do Vault. */
  synced: Record<string, string>
  /** Título como está na nota, para distinguir o que mudou no app do que mudou no Obsidian. */
  syncedTitle?: string
}
export type ConversationSummary = Pick<Conversation, 'id' | 'title' | 'projectId' | 'updatedAt'> & { ais?: string[] }

/** Serviços cujas conversas podem ser trazidas pelo arquivo de exportação oficial. */
export type ImportSource = 'openai' | 'anthropic'
export interface ImportIndex { at: number; chats: { id: string; title: string; updatedAt: number; projectId?: string }[]; projects: { id: string; name: string }[] }
/** Identificador da conversa do NEXUS criada a partir de uma trazida de fora. */
export const importedId = (s: ImportSource, id: string) => `${s}-${id}`

export interface ProjectFile { id: string; name: string; size: number; vaultPath?: string }
export interface Project {
  id: string
  name: string
  description: string
  instructions: string
  createdAt: number
  files: ProjectFile[]
  vaultPath?: string
}

export interface VaultStatus {
  connected: boolean
  path: string | null
  name: string | null
  indexed: number
  indexing: boolean
  pending: number
  error: string | null
}
export interface VaultCandidate { path: string; name: string; open: boolean }
export interface VaultTest { ok: boolean; isVault: boolean; steps: { label: string; ok: boolean; detail?: string }[] }

export interface AppState {
  version: string
  settings: Omit<Settings, 'ais'> & { ais: AIView[] }
  catalog: CatalogEntry[]
  conversations: ConversationSummary[]
  projects: Project[]
  vault: VaultStatus
  secureStorage: boolean
  usage: Record<string, AIUsage>
  imports: Partial<Record<ImportSource, ImportIndex>>
  spending: Spending
  /** Versão nova já baixada, esperando reiniciar. */
  update: UpdateInfo | null
}

export interface ApprovalRequest { id: string; title: string; detail: string; confirm: string; deny: string }

export interface AIDraft { config: AIConfig; key?: string }
export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

export interface NexusEvents {
  state: Partial<AppState>
  conversation: Conversation
  delta: { convId: string; runId: string; stepId: string; text: string }
  approval: ApprovalRequest
  approvalClosed: { id: string }
}

export interface NexusApi {
  getState(): Promise<AppState>
  finishOnboarding(): Promise<void>
  updateSettings(patch: Partial<Pick<Settings, 'coordinatorId' | 'approvePlan' | 'limits' | 'autoUpdate'>>): Promise<void>

  createConversation(projectId: string | null): Promise<Conversation>
  getConversation(id: string): Promise<Conversation | null>
  updateConversation(id: string, patch: Partial<Pick<Conversation, 'title' | 'mode' | 'participants' | 'projectId'>>): Promise<void>
  deleteConversation(id: string, trashNote: boolean): Promise<void>

  send(convId: string, text: string, attachments: Attachment[]): Promise<void>
  pause(convId: string): Promise<void>
  resume(convId: string, runId: string): Promise<void>
  stop(convId: string): Promise<void>
  takeOver(convId: string): Promise<void>
  approve(convId: string, runId: string, steps: Step[]): Promise<void>
  guide(convId: string, text: string): Promise<void>

  pickAttachments(): Promise<Attachment[]>
  attachFiles(files: File[]): Promise<Attachment[]>

  saveAI(draft: AIDraft): Promise<void>
  removeAI(id: string): Promise<void>
  testAI(draft: AIDraft): Promise<{ ms: number }>
  listModels(draft: AIDraft): Promise<string[]>
  accountStatus(kind: AccountKind): Promise<AccountStatus>
  accountSetup(kind: AccountKind): Promise<void>

  /** Recebe WAV e devolve o que foi dito. */
  transcribe(wav: Uint8Array): Promise<string>
  checkUpdate(): Promise<string | null>
  installUpdate(): Promise<void>

  importChats(): Promise<{ source: ImportSource; chats: number; projects: number } | null>
  openImported(source: ImportSource, id: string, aiId: string): Promise<string>
  bringProject(source: ImportSource, id: string): Promise<string>
  removeImport(source: ImportSource): Promise<void>

  detectVaults(): Promise<VaultCandidate[]>
  chooseVault(): Promise<string | null>
  connectVault(path: string): Promise<VaultTest>
  disconnectVault(): Promise<void>
  listVaultFolders(): Promise<string[]>
  updateVault(patch: Partial<Omit<VaultSettings, 'path'>>): Promise<void>
  openNote(path: string): Promise<void>
  getImage(id: string): Promise<string | null>
  remember(convId: string, text: string): Promise<void>

  saveProject(p: Pick<Project, 'id' | 'name' | 'description' | 'instructions'>): Promise<Project>
  deleteProject(id: string): Promise<void>
  addProjectFiles(id: string): Promise<void>
  removeProjectFile(id: string, fileId: string): Promise<void>

  answerApproval(id: string, yes: boolean): Promise<void>
  openExternal(url: string): Promise<void>
}

export const INVOKE_CHANNELS = [
  'getState', 'finishOnboarding', 'updateSettings',
  'createConversation', 'getConversation', 'updateConversation', 'deleteConversation',
  'send', 'pause', 'resume', 'stop', 'takeOver', 'approve', 'guide', 'pickAttachments',
  'saveAI', 'removeAI', 'testAI', 'listModels', 'accountStatus', 'accountSetup',
  'transcribe', 'checkUpdate', 'installUpdate',
  'importChats', 'openImported', 'bringProject', 'removeImport', 'detectVaults', 'chooseVault', 'connectVault', 'disconnectVault', 'listVaultFolders', 'updateVault', 'openNote', 'getImage', 'remember',
  'saveProject', 'deleteProject', 'addProjectFiles', 'removeProjectFile',
  'answerApproval', 'openExternal'
] as const satisfies readonly (keyof NexusApi)[]

export const EVENT_CHANNELS = ['state', 'conversation', 'delta', 'approval', 'approvalClosed'] as const satisfies readonly (keyof NexusEvents)[]
