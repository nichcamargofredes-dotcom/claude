import { memo, useDeferredValue, useState } from 'react'
import { Check, Copy, FileText } from 'lucide-react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { nexus } from '../api'

export function CopyButton({ text, label = 'Copiar' }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false)
  return <button className="icon small" aria-label={label} title={label} onClick={() => {
    void navigator.clipboard.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1400) })
  }}>{ok ? <Check /> : <Copy />}</button>
}

const decode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

const components: Components = {
  a: ({ href, children }) => <a href={href} onClick={(e) => { e.preventDefault(); if (href) void nexus.openExternal(href) }}>{children}</a>,
  // Imagens remotas não são carregadas: poderiam revelar dados da conversa ao servidor de origem.
  img: ({ alt, src }) => <a href={String(src ?? '')} onClick={(e) => { e.preventDefault(); void nexus.openExternal(String(src ?? '')) }}>{alt || 'imagem'}</a>,
  table: ({ children }) => <div className="scroll"><table>{children}</table></div>,
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const text = String(children)
    const lang = /language-(\S+)/.exec(className ?? '')?.[1]
    if (!lang && !text.includes('\n')) return <code>{children}</code>
    const file = lang?.startsWith('arquivo=') ? decode(lang.slice(8)) : null
    return <figure className="code"><figcaption>{file && <FileText />}<span>{file ?? lang ?? 'texto'}</span><CopyButton text={text} /></figcaption><pre><code>{text.replace(/\n$/, '')}</code></pre></figure>
  }
}

/** Nomes de arquivo com espaço quebram o rótulo do bloco de código; aqui eles são normalizados só para exibição. */
const tidy = (s: string) => s.replace(/^!\[\[.+?\]\]$/gm, '').replace(/<memoria>[\s\S]*?(<\/memoria>|$)/g, '').replace(/^(`{3,}arquivo=)(.+)$/gm, (_, a: string, n: string) => a + encodeURIComponent(n.trim()))

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const value = useDeferredValue(text)
  return <div className="md"><ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{tidy(value)}</ReactMarkdown></div>
})
