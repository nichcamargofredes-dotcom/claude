import type { AIConfig, AIUse, Step } from '@shared/types'
import { fold } from '../vault/search'

/** Do assunto do pedido (à esquerda) para o ponto forte que ele pede (à direita). Tudo sem acentos. */
const SUBJECTS: [RegExp, RegExp][] = [
  [/\b(codigo|program(a|ar|acao)|script|bug|funcao|sql|python|javascript|typescript|html|css|java|regex)\b/, /program|codigo/],
  [/\b(analis\w*|compar\w*|avali\w*|calcul\w*|estrateg\w*|diagnostic\w*)\b/, /analis|raciocin/],
  [/\b(revis\w*|corrij\w*|corrig\w*)\b/, /revis|correc/],
  [/\b(escrev\w*|texto|carta|e-?mail|resum\w*|legenda|post|titulo|traduz\w*|roteiro|redac\w*|artigo|mensagem)\b/, /escrit|texto|resum/],
  [/\b(pesquis\w*|noticias?|hoje|atual\w*|buscar?)\b/, /pesquis/]
]
const RANK: Record<AIUse, number> = { livre: 0, normal: 1, poupar: 2 }

/** As que podem ser usadas à vontade primeiro; as que devem ser poupadas por último. */
export const byUse = (ais: AIConfig[]) => [...ais].sort((a, b) => RANK[a.use] - RANK[b.use])

/** Escolhe a IA mais adequada sem gastar uma chamada. Ser forte no assunto pesa mais que a preferência de uso. */
export function pick(ais: AIConfig[], text: string): AIConfig {
  const goal = fold(text)
  const score = (a: AIConfig) => {
    const strengths = fold(a.strengths)
    return SUBJECTS.filter(([asks, has]) => asks.test(goal) && has.test(strengths)).length * 3 - RANK[a.use]
  }
  return byUse(ais).reduce((best, a) => (score(a) > score(best) ? a : best))
}

/** Pedido que é só uma imagem: "crie uma imagem de…", "desenhe…". Aplicado ao texto sem acentos. */
const DRAW = /\b(?:(?:ger|cri|fa[cz]|quer|precis|mont|produz)\w*(?: (?:me|de|um|uma|a|o|nova|novo|outra|outro)){0,3} (?:imagem|foto|fotografia|ilustracao|desenho|logo|logotipo|banner|thumbnail|poster|cartaz)|desenh(?:e|a|ar))\b/
export const wantsImage = (text: string) => DRAW.test(fold(text))

/** A preferência da pessoa vale mesmo que a IA coordenadora a ignore: escrever é trabalho de quem está liberada. */
export function spare(steps: Step[], ais: AIConfig[]): Step[] {
  const writer = byUse(ais).find((a) => a.use === 'livre')
  if (!writer) return steps
  return steps.map((s) => {
    const ai = ais.find((a) => a.id === s.aiId)
    if (ai?.use !== 'poupar' || !['criacao', 'sintese'].includes(s.kind) || (s.web && !writer.web)) return s
    return { ...s, aiId: writer.id, why: `Escrita fica com ${writer.name} para poupar ${ai.name}.` }
  })
}
