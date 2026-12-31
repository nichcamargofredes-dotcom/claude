import { expect, it } from 'vitest'
import type { Step } from '@shared/types'
import { catalogOf } from '@shared/catalog'
import { pick, spare, wantsImage } from '../src/main/engine/route'
import { ai } from './helpers'

const of = (id: string) => { const e = catalogOf(id); return ai(id, { name: e.name, strengths: e.strengths, use: e.use }) }
const team = [of('anthropic'), of('openai')]
const step = (kind: Step['kind'], aiId = 'anthropic'): Step => ({ id: 'e', title: '', instruction: '', aiId, dependsOn: [], kind, web: false, status: 'pending', output: '', cycle: 1 })

it.each([
  ['Bom dia', 'openai'], ['escreva um e-mail para o fornecedor', 'openai'], ['Resuma este texto', 'openai'], ['pesquise as notícias de hoje', 'openai'],
  ['tem um bug na minha função em Python', 'anthropic'], ['analise este contrato', 'anthropic']
])('escolhe a IA pelo assunto: %s', (text, id) => expect(pick(team, text).id).toBe(id))

it('escrita sai da IA que deve ser poupada; código e revisão ficam', () => {
  expect(spare([step('criacao'), step('sintese'), step('codigo'), step('revisao'), step('analise')], team).map((s) => s.aiId)).toEqual(['openai', 'openai', 'anthropic', 'anthropic', 'anthropic'])
})

it('sem ninguém liberado, o plano fica como está', () => {
  expect(spare([step('criacao')], [team[0], ai('x')])[0].aiId).toBe('anthropic')
  expect(pick([team[0]], 'escreva').id).toBe('anthropic')
})

it.each([['Crie uma imagem de um gato', true], ['desenhe um castelo', true], ['Gere um logo para a loja', true], ['crie um texto para a capa', false], ['analise esta imagem', false], ['Crie um plano de marketing', false]])(
  'reconhece pedido de imagem: %s', (t, yes) => expect(wantsImage(t)).toBe(yes))
