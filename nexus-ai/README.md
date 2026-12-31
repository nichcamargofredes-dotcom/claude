# NEXUS AI

Aplicativo para Windows em que várias inteligências artificiais dividem uma tarefa, revisam o trabalho umas das outras e guardam o que importa no seu Obsidian.

## Instalar

**[Baixar para Windows](https://github.com/nichcamargofredes-dotcom/claude/releases/latest/download/NEXUS-AI-Setup.exe)**, sem precisar de conta. O GitHub Actions gera, instala e testa cada versão antes de publicar. O programa ainda não tem assinatura digital, então o Windows pode mostrar o aviso do SmartScreen: **Mais informações** → **Executar assim mesmo**.

Para gerar no seu computador, com Node.js 22 ou mais novo:

```
npm install
npm run dist
```

O arquivo sai em `release/`. Para desenvolver, `npm run dev`.

## Primeiro uso

1. **Vault.** O app sugere os Vaults que o Obsidian registrou neste computador, ou você escolhe a pasta. Ele grava uma nota de exemplo, lê de volta e mostra o resultado.
2. **IAs.** Escolha o provedor, cole a chave de API e teste. As chaves são criadas em platform.openai.com e platform.claude.com. A assinatura do ChatGPT ou do Claude não inclui uso de API.

## Obsidian

O NEXUS AI lê e grava os arquivos Markdown direto na pasta do Vault. Não precisa de plugin, e o Obsidian nem precisa estar aberto: ele percebe as mudanças sozinho.

```
NEXUS AI/
  Conversas/       uma nota por conversa
  Projetos/Nome/   descrição, instruções, Memória, Arquivos, Conversas, Tarefas e Pesquisas do projeto
  Tarefas/         como o trabalho foi dividido, quem fez o quê, avaliações e resultado
  Pesquisas/       resultado das etapas de pesquisa
  Resultados/      arquivos produzidos pelas IAs
  Memória/         decisões, preferências e fatos
  Configurações/   "Instruções para as IAs", que vale para todas as conversas
```

- **Só grava dentro de `NEXUS AI/`.** O resto do Vault só é lido nas pastas que você liberar.
- **Suas edições prevalecem.** Mensagens editadas, apagadas ou anotadas no Obsidian não são sobrescritas, e o app passa a usar a versão editada. Notas podem ser movidas dentro de `NEXUS AI/` ou renomeadas.
- **Substituir um arquivo gerado** pede autorização. Sem ela, vira uma nova versão ao lado.
- **Memória.** Antes de cada pedido, uma busca local escolhe até 6 trechos relevantes (no máximo 6 mil caracteres). Só eles vão para as APIs. A resposta mostra quais notas foram consultadas.
- **Recuperação.** Conversas e projetos são reconstruídos a partir das notas em outro computador ou se os dados locais se perderem.

## Colaboração

- **Manual (padrão).** Pedidos simples vão direto para uma IA, em uma chamada. Para os demais, o coordenador propõe um plano; você troca IAs, edita ou remove etapas e executa.
- **Automático.** Planeja, executa, avalia com outra IA e corrige, até concluir ou atingir um limite.
- Etapas independentes rodam em paralelo. Cada IA recebe só os resultados de que a etapa dela depende.
- Durante a execução você pode pausar, orientar, assumir o controle ou interromper, e continuar depois.
- **Limites** de orçamento, etapas, rodadas, tempo e paralelismo. O custo máximo de cada chamada é reservado antes de ela começar. O orçamento depende dos preços informados em cada IA e de uma estimativa de tokens; pesquisas na web podem variar. Defina também um limite de gastos na conta de cada provedor.

## Conversas que você já tem no ChatGPT e no Claude

Na barra lateral, **Nexus** reúne os projetos e as conversas feitos aqui, com o mais recente no topo. Em **Suas IAs**, cada IA conectada mostra as conversas em que participou. Em **Trazer do Claude** ou **Trazer do ChatGPT** você escolhe o arquivo de exportação oficial (.zip) e as conversas antigas aparecem ali para continuar. Os provedores não oferecem acesso direto à conta, então a lista não se atualiza sozinha: exporte de novo quando quiser.

- Projetos do Claude vêm com instruções e documentos. As conversas aparecem soltas quando a exportação não informa o projeto delas; a do ChatGPT não informa o nome dos projetos.
- Ficam neste computador. Só vai para o Obsidian o que você continuar.

## Falar, gastos e atualizações

- **Falar:** o microfone ao lado do botão de enviar grava até 3 minutos e escreve o que você disse, para conferir antes de enviar. Usa o Gemini ou, se ele não estiver conectado, o ChatGPT (cerca de US$ 0,005 por minuto). O áudio não é guardado pelo NEXUS.
- **Gastos:** a carteira na barra lateral mostra quanto cada IA custou no dia e no mês. É uma estimativa local; vale a cobrança do provedor. Defina o preço de cada IA em *Uso, limites e preços*.
- **Atualizações:** o programa instalado procura versões novas, baixa em segundo plano e instala ao fechar, ou na hora pelo aviso na barra lateral. Dá para desligar em Configurações → Execução.
- O instalador ainda não tem assinatura digital, por isso o Windows avisa na primeira instalação.

## Usar a sua conta, sem chave de API

Em **+ → Minha conta ChatGPT** ou **Minha conta Claude**, o NEXUS usa o limite da conta que você já tem.

- Funciona pelos programas oficiais **Codex** (OpenAI) e **Claude Code** (Anthropic). O botão abre uma janela que instala o programa, se faltar, e faz o login no navegador. O NEXUS não vê nem guarda senha ou token e não altera esses programas.
- A conta do Claude precisa ser de plano pago: o plano gratuito não inclui o Claude Code. Na do ChatGPT, o limite depende do plano.
- Chaves de API no computador são ignoradas nesta conexão, para nada ser cobrado por uso.
- Os programas rodam em uma pasta vazia, sem acesso a arquivos nem a comandos.
- Pela conta não há geração de imagens nem ditado, e o ChatGPT não lê PDF.
- Cada pessoa usa a própria conta. A Anthropic orienta produtos de terceiros a usar chave de API e pode restringir esse uso.

## Quem faz o quê, e quanto gasta

- **Escolha automática.** O NEXUS compara o assunto com os pontos fortes de cada IA. Em cada etapa ele mostra a IA escolhida e, quando há, o motivo.
- **Quanto usar.** *À vontade* recebe escrita, conversas e rascunhos (padrão do ChatGPT). *Poupar* só entra quando é bem melhor na tarefa (padrão do Claude): recebe menos histórico e material, pensa menos fora de programação e análise e responde de forma breve. Se você escolher as IAs da conversa, a divisão entre elas é respeitada.
- **Limite de tokens por dia**, por IA. Abaixo de 20% ela passa a ser poupada; ao atingir, as outras assumem. A última chamada pode passar um pouco do limite. O app conta só o que ele mesmo usou.
- **Limite ou falta de saldo no provedor.** A IA fica de fora por um tempo (o que o provedor indicar, ou 15 minutos sem crédito) e outra assume. **Tentar de novo** ou testar a conexão libera antes.
- **Imagens.** "Crie uma imagem de…" usa a API de imagens da OpenAI, com cota diária (10 por padrão) e reserva de US$ 0,25 do orçamento por imagem. O arquivo vai para `Resultados/` e aparece na nota da conversa.

## Acrescentar provedores

Gemini, DeepSeek, Mistral, Grok, OpenRouter, Ollama e qualquer API compatível com a da OpenAI já estão na lista. Um novo provedor compatível é uma entrada em `src/shared/catalog.ts`. Um protocolo diferente é um adaptador em `src/main/ai/`.

## Segurança

- As chaves são cifradas pelo Windows (DPAPI) e só o processo principal as usa. A interface nunca as recebe, e elas não vão para o Vault.
- A interface roda isolada, sem acesso ao sistema de arquivos ou ao Node.
- Links abrem no navegador. Imagens remotas nas respostas não são carregadas.

## Código e testes

| Pasta | Conteúdo |
| --- | --- |
| `src/main/engine` | plano, execução, avaliação, limites |
| `src/main/ai` | adaptadores das APIs |
| `src/main/vault` | formato das notas, permissões, gravação, índice de busca |
| `src/renderer` | interface |

`npm test` roda os testes do motor, do Vault e dos adaptadores. `npm run e2e` abre o aplicativo e percorre o uso completo com provedores simulados por um servidor local.
