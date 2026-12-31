const RATE = 16_000
export const MAX_SECONDS = 180

/** Converte a gravação para WAV mono de 16 kHz, formato aceito por todos os serviços de transcrição. */
async function toWav(blob: Blob): Promise<Uint8Array> {
  const audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer())
  const n = audio.length
  const mono = new Float32Array(n)
  for (let c = 0; c < audio.numberOfChannels; c++) { const d = audio.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / audio.numberOfChannels }
  if (!mono.some((v) => Math.abs(v) > 0.01)) throw new Error('Não ouvi nada. Confira se o microfone certo está ligado no Windows.')
  const v = new DataView(new ArrayBuffer(44 + n * 2))
  const tag = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)))
  tag(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); tag(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, 'data'); v.setUint32(40, n * 2, true)
  mono.forEach((s, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true))
  return new Uint8Array(v.buffer)
}

export interface Recording { /** Encerra e devolve o áudio. */ finish(): Promise<Uint8Array>; cancel(): void }

export async function record(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((e: Error) => {
    throw new Error(e.name === 'NotFoundError' ? 'Nenhum microfone encontrado neste computador.' : 'O Windows não liberou o microfone. Veja em Configurações → Privacidade e segurança → Microfone.')
  })
  const release = () => stream.getTracks().forEach((t) => t.stop())
  const rec = new MediaRecorder(stream)
  const parts: Blob[] = []
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data) }
  rec.start()
  return {
    finish: async () => {
      await new Promise<void>((ok) => { rec.onstop = () => ok(); if (rec.state === 'inactive') ok(); else rec.stop() })
      release()
      return toWav(new Blob(parts, { type: rec.mimeType }))
    },
    cancel: () => { if (rec.state !== 'inactive') rec.stop(); release() }
  }
}
