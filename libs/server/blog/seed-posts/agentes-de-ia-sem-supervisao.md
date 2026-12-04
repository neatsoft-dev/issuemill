---
slug: agentes-de-ia-sem-supervisao
language: pt-BR
translationOf: what-ai-agents-ship-unattended
title: "O que agentes de IA entregam sem supervisão, e o que ainda precisa de uma pessoa"
seoTitle: "Agentes de IA sem supervisão: o que entregam, em números"
description: "Em 26 dias, 93,5% das execuções dos meus agentes de IA sem supervisão terminaram sem me perguntar nada. O que entregaram sozinhos e o que esperou por mim."
tldr:
  - "De 6 de novembro a 1º de dezembro de 2026, 1.366 de 1.461 execuções do Claude Code sem supervisão (93,5%) terminaram sem me perguntar nada."
  - "O agente revisor aprovou de primeira 56,8% das mudanças incorporadas e devolveu as outras para correção antes."
  - "Uma pessoa ainda é necessária para logins, dinheiro, decisões que não dá para desfazer e a escolha do que construir."
  - "O único número que não posso dar é quantos erros passaram pelo revisor e ainda estão escondidos."
topic: Para fundadores
intro: "Deixei agentes de IA para programar trabalharem no meu software por 26 dias sem acompanhar o que faziam. 93,5% das execuções deles não me perguntaram nada. Aqui está o que eles entregaram sozinhos, com que frequência um segundo agente devolveu o trabalho e a lista curta de coisas que ainda esperaram por mim."
coverAlt: "Um robô pequeno empurra sozinho um carrinho de pacotes prontos por uma porta aberta, enquanto um segundo robô espera educadamente ao lado de uma porta trancada e uma pessoa se aproxima com a chave."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T21:00:00Z
newsletter: false
---

Agentes de IA sem supervisão conseguem fazer a maior parte do trabalho rotineiro de software: ler
uma tarefa, escrever a mudança, testá-la, passá-la para um segundo agente revisar e incorporá-la ao
código quando os testes automáticos passam. Na minha configuração, de 6 de novembro a 1º de
dezembro de 2026, 1.366 de 1.461 execuções (93,5%) terminaram sem me perguntar nada. O que ainda
precisa de uma pessoa é uma lista curta: logins e contas que só você tem, dinheiro, mudanças que não
dá para desfazer e a escolha do que construir em seguida.

Os agentes são o Claude Code, o agente de programação da Anthropic, que o {product}, a ferramenta
que construí para isso, coloca para trabalhar nas minhas issues do GitHub. Uma issue do GitHub é uma
tarefa por escrito: “o botão de exportar quebra com nomes longos, conserte”. Cada execução pega uma
issue e termina com uma mudança pronta ou com uma pergunta para mim.

## O que os agentes entregaram sem mim?

Nesses 26 dias eles trabalharam em 856 issues, e 754 delas terminaram com código incorporado ao
produto. No total, 859 pull requests foram incorporados. Um pull request é uma proposta de mudança
no código, conferida antes de entrar. Os desenvolvedores chamam essa entrada de merge.

Parte do trabalho você mesmo pode ler. 139 dessas mudanças incorporadas estão em
[spy4x/seed](https://github.com/spy4x/seed), 99 em
[spy4x/preact-components](https://github.com/spy4x/preact-components) e 64 em
[spy4x/ts-libs](https://github.com/spy4x/ts-libs). Quase todo o resto está em projetos privados
meus.

O trabalho que fluiu melhor era pequeno e bem escrito. Correções nas minhas próprias ferramentas
passaram quase sozinhas: 134 de 143 issues desse tipo foram incorporadas sem uma única pergunta.
As issues planejadas para uma versão geraram mais perguntas, e mesmo assim 193 de 224 foram
incorporadas sem nenhuma. Trabalho maior deixa mais espaço para dúvida, para agentes e para pessoas.

## Com que frequência um segundo agente devolveu o trabalho?

Mais ou menos quatro vezes em dez.

Toda mudança passa por um agente revisor separado antes de poder ser incorporada. Ele lê a mudança
e responde “pass” (aprovado) ou “needs fix” (precisa de correção). Contando os vereditos na issue de
cada mudança, das 859 mudanças incorporadas, 488 (56,8%) passaram de primeira. 244 precisaram de
mais uma rodada, 87 precisaram de duas e 40, de três ou mais.

Nenhuma dessas rodadas precisou de mim. O agente que escreveu a mudança a corrigiu e pediu outra
revisão. Mas cada rodada custa tempo e dinheiro: uma mudança que precisou de rodadas extras custou,
na mediana, cerca do dobro, como medi em
[what unattended Claude Code costs per merged PR](/blog/claude-code-cost-per-merged-pull-request)
(em inglês).

## O que quebrou depois do merge?

Menos do que eu temia, e mais do que zero.

Reverter é desfazer uma mudança já incorporada porque ela quebrou algo. Em todos os meus
repositórios (o código de cada projeto), no período inteiro, foi incorporada 1 reversão, e a mudança
que ela desfez não era de um agente.

O problema mais comum são testes falhando na versão principal do código, chamada main. A main é a
versão sobre a qual todo mundo constrói, então, quando ela falha, cada mudança seguinte é conferida
contra uma base quebrada. Isso aconteceu 38 vezes depois de um merge. O meu pior erro foi deixar as
mudanças continuarem entrando enquanto a main estava falhando. 54 merges dos meus agentes quebraram
os testes da main, 21 deles só no dia 13 de novembro. Desde 18 de novembro, uma regra trava
cada merge até os testes da main voltarem a passar.

O que não posso dizer é quantos erros passaram pelo revisor e ninguém encontrou ainda. Eu só
registro reversões e testes falhando. Um erro que se esconde bem também se esconde dos meus números.

## O que ainda precisa de uma pessoa?

95 das 1.461 execuções (6,5%) me perguntaram algo. Os agentes seguem regras escritas sobre quando
parar e perguntar:

- **Algo que só o dono pode fazer.** Uma senha ou uma configuração que falta, uma conta em outro
  serviço, um pagamento. Registrei 85 pedidos desse tipo.
- **Uma decisão que não dá para desfazer.** Por exemplo, mudar dados reais de clientes que a tarefa
  não citava. Registrei 4. Tudo o que é menor, o agente decide sozinho e anota por quê.
- **Um texto que tenta dar ordens.** Uma vez, um agente encontrou no material que recebeu um texto
  que parecia instruções dirigidas a ele, e parou para me mostrar em vez de obedecer. Desse eu
  gostei.

Depois tem a parte sobre a qual nenhuma execução pergunta, porque ela acontece antes de qualquer
execução: decidir o que construir. Agentes escrevem muitas das minhas issues, mas só pela minha
conta, e sou eu quem decide quais recursos são construídos.

A parte mais lenta do sistema sou eu. Dos pedidos do tipo “só o dono pode fazer” que já respondi,
metade esperou 9,6 horas ou mais. 64 continuam em aberto.

## Todo mundo já deixa os agentes incorporarem mudanças sozinhos?

Algumas equipes deixam, com salvaguardas. A Intercom escreveu que mais de 19% dos seus pull requests
“are auto-approved with no human reviewer in the loop”, ou seja, são aprovados automaticamente sem
nenhum revisor humano, e que o filtro deles recusa mudanças “too big, too complex, or too broad in
scope” (grandes, complexas ou amplas demais)
([Intercom](https://www.intercom.com/blog/ai-is-approving-our-pull-requests-heres-how-we-made-it-safe),
consultado em 1º de dezembro de 2026). O GitHub é mais cauteloso: por padrão, o próprio revisor de
IA dele “will not approve pull requests”, ou seja, não aprova pull requests
([GitHub changelog](https://github.blog/changelog/2026-09-01-copilot-code-review-can-now-approve-pull-requests),
consultado em 1º de dezembro de 2026).

A minha configuração vai além dos dois: os agentes fazem o merge sozinhos quando o revisor e os
testes concordam. Funciona nos meus projetos porque eu decido qual trabalho é construído, e uma
mudança só entra quando o revisor e os testes dizem sim.

## O que você deve delegar primeiro?

Trabalho pequeno, bem escrito e fácil de desfazer. Ferramentas internas, páginas de administração,
testes, limpezas. Deixe pagamentos, dados reais de clientes e qualquer coisa com senha para depois,
ou para uma pessoa.

Se quiser ajuda para escolher esse primeiro lote no seu próprio produto,
[me escreva](/pt-BR/contact). Ou comece com dez issues pequenas suas e conte as perguntas. Quando as
perguntas aumentam, as issues estavam pouco claras, e isso quase sempre se resolve do seu lado do
teclado.
