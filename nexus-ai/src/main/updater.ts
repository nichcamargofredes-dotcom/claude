import { app } from 'electron'
import pkg from 'electron-updater'
import type { UpdateInfo } from '@shared/types'

const { autoUpdater } = pkg
const EVERY = 4 * 3_600_000

/** Baixa a versão nova em segundo plano e a instala quando o app fecha ou quando a pessoa pede. */
export class Updater {
  ready: UpdateInfo | null = null
  readonly supported = app.isPackaged && process.platform === 'win32'

  constructor(private wanted: () => boolean, private changed: (u: UpdateInfo) => void) {}

  start() {
    if (!this.supported) return
    autoUpdater.logger = null
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.disableDifferentialDownload = true
    autoUpdater.on('update-downloaded', (i) => { this.ready = { version: i.version }; this.changed(this.ready) })
    // Sem internet ou sem versão publicada: tenta de novo mais tarde, sem incomodar.
    autoUpdater.on('error', () => {})
    const check = () => { if (this.wanted() && !this.ready) void this.check().catch(() => {}) }
    setTimeout(check, 4000)
    setInterval(check, EVERY)
  }

  /** Versão nova encontrada (já sendo baixada), ou null quando esta é a mais recente. */
  async check(): Promise<string | null> {
    if (!this.supported) throw new Error('A atualização automática funciona no programa instalado no Windows.')
    if (this.ready) return this.ready.version
    const r = await autoUpdater.checkForUpdates().catch(() => { throw new Error('Não consegui verificar agora. Confira a internet e tente de novo.') })
    r?.downloadPromise?.catch(() => {})
    return r?.isUpdateAvailable ? r.updateInfo.version : null
  }

  install() { autoUpdater.quitAndInstall(true, true) }
}
