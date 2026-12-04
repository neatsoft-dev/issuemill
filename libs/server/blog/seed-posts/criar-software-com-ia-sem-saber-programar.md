---
slug: criar-software-com-ia-sem-saber-programar
language: pt-BR
translationOf: non-technical-founder-ai-agents
title: "Dá para criar software com IA sem saber programar?"
seoTitle: "Dá para criar software com IA sem saber programar?"
description: "Sim, dá para criar software com IA sem saber programar, se alguém técnico põe os limites e você decide o que construir. Meus agentes me pediram 89 coisas."
tldr:
  - "Sim, um fundador que não sabe programar pode criar software com agentes de IA, se alguém técnico montar as proteções uma vez."
  - "A sua parte é decidir o que construir, escrever isso com clareza e responder quando os agentes perguntam."
  - "Em 26 dias, meus agentes me pediram 85 coisas que só eu podia fazer e 4 decisões de verdade."
  - "O que você não pode pular é a primeira semana, porque é nela que a configuração quebra de jeitos que só um desenvolvedor percebe."
topic: Para fundadores
intro: "Sim, um fundador sem perfil técnico pode criar o produto com agentes de IA, com duas condições: alguém técnico monta as proteções uma vez, e você faz a parte que só o dono pode fazer. Veja como foi essa parte para mim em 26 dias, com números reais."
coverAlt: "Numa mesa, uma pessoa desenha uma casa simples numa folha grande, enquanto atrás dela robôs pequenos constroem a casa de verdade com blocos, e um robô se vira segurando duas portas diferentes para a pessoa escolher."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T22:00:00Z
newsletter: false
---

Sim, dá para criar software com IA sem saber programar, com duas condições. Alguém técnico monta as
proteções uma vez: prazos, limites de gasto, um revisor e uma regra que diz quando uma mudança pode
entrar. E você faz a parte que só o dono pode fazer: decidir o que construir, escrever isso com
clareza e responder quando os agentes perguntam. Os agentes de IA escrevem, testam e revisam o
código sozinhos.

Eu conheço bem a segunda parte, porque na minha própria configuração o dono sou eu. De 6 de novembro
a 1º de dezembro de 2026, o Claude Code, o agente de programação da Anthropic, foi avançando pela
minha lista de tarefas com o {product}, a ferramenta que construí para rodá-lo. 859 mudanças dele
foram incorporadas aos meus produtos, e ele me pediu 85 coisas que só eu podia fazer e 4 decisões de
verdade.

Antes, um aviso. Eu sou desenvolvedor, então esses números vêm de um dono que sabe ler o código.
Mais abaixo digo onde isso fez diferença.

## O que os agentes fazem sem você?

Quase tudo entre “aqui está a tarefa” e “já foi incorporado”. Uma execução lê uma tarefa, escreve o
código, roda os testes e passa a mudança para um segundo agente, que a revisa. Quando o revisor diz
“pass” (aprovado) e todos os testes automáticos passam, a mudança entra. Ninguém clica em nada.

De 1.461 execuções que trabalharam numa tarefa, 1.366 terminaram sem me fazer uma única pergunta. A
maior parte do que elas fizeram, eu só vi depois, na lista do que foi incorporado.

## O que sobra para você?

Três trabalhos.

### Decidir o que construir

Os agentes pegam as tarefas das issues do GitHub. Uma issue é uma nota curta no GitHub: o que deve
mudar e como você vai saber que ficou pronto. Agentes também escrevem muitas das minhas issues, mas
sou eu quem decide quais recursos são construídos.

O jeito como você escreve essas notas importa mais do que qualquer outra coisa que você faz. Uma
boa parece uma mensagem para um funcionário novo: “Na página da fatura, o total ignora o desconto.
Ele deveria subtraí-lo. Está pronto quando uma fatura com 10% de desconto mostrar o total certo.”
Uma ruim diz “as faturas estão esquisitas”.

Os meus próprios números concordam. Correções pequenas e claras nas minhas ferramentas foram
incorporadas sem uma única pergunta 134 vezes em 143. Recursos maiores e planejados geraram mais
perguntas, e 193 de 224 foram incorporados sem nenhuma.

### Fazer o que só o dono pode fazer

Alguns passos precisam de você porque os agentes não deveriam ter as chaves. Criar uma conta em
outro serviço. Pagar por ela. Colocar uma senha ou uma configuração secreta onde o software consiga
ler. Quando precisa de uma dessas coisas, o agente para, diz exatamente do que precisa e espera.

Em 26 dias recebi 85 desses pedidos. Não guardei registro do assunto de cada um, então não consigo
separá-los por tipo para você.

O que posso dizer é que o lento era eu. Dos que já respondi, metade esperou 9,6 horas ou mais. 64
continuam em aberto. Os agentes são pacientes. Eles só passam para outras tarefas enquanto a sua
espera.

### Tomar as decisões que não dá para desfazer

Os agentes decidem as coisas pequenas sozinhos e anotam por quê. Eles param e perguntam antes de
qualquer coisa que um simples desfazer não conserta, como mudar dados reais de clientes que a tarefa
não mencionou.

Isso aconteceu 4 vezes. Respondi três delas em 1,1 hora, 4,8 horas e 5,8 horas. São as perguntas
que precisam de um dono, e elas são raras.

## O que você não pode pular?

Alguém técnico, pelo menos no começo.

Passei quase toda a minha primeira semana consertando a configuração em volta dos agentes: 89
mudanças nela em sete dias, 37 delas correções. Tarefas começavam duas vezes. Uma mudança pronta
ficou parada sem ser incorporada porque uma mensagem do GitHub se perdeu. De fora, esses problemas
não aparecem. Tudo parece ocupado.

O pior deles enganou até a mim, e eu sou desenvolvedor. 54 mudanças dos meus agentes foram
incorporadas e quebraram os testes da versão principal do código, 21 delas só no dia 13 de
novembro. Desde 18 de novembro, uma regra trava cada nova incorporação enquanto os testes falham.
De fora, parecia que o trabalho estava saindo. Por baixo, o código sobre o qual todo mundo constrói
vivia quebrando.

Então a configuração precisa de uma pessoa que consiga ver isso. Depois da primeira semana, eu
planejaria uma leitura semanal do que foi incorporado.

## Como você consegue essa pessoa?

De três jeitos, do mais barato para o mais caro (valores em dólares americanos):

- **Um desenvolvedor que você já conhece** faz a instalação. O {product} é gratuito e de código
  aberto sob a licença AGPL-3.0, com todos os recursos, quando o código-fonte for aberto.
- **Eu instalo para você**: US$ 1.500, preço fixo, na sua máquina com as suas próprias assinaturas
  do Claude, até cinco repositórios (um repositório é o código de um projeto), a primeira semana
  lida em conjunto e 30 dias de ajuda por e-mail. Os cinco primeiros clientes pagam US$ 900.
- **Eu cuido para você**, a partir de US$ 2.000 por mês: mantenho tudo funcionando, respondo o que
  os agentes perguntam, leio toda semana o que foi incorporado e conto em palavras simples o que
  aconteceu. Dá para cancelar em qualquer mês.

A diferença entre as duas últimas é principalmente quem responde aos agentes às 3 da manhã. Escrevi
mais sobre essa escolha em
[agentes de IA para programar: fazer você mesmo ou contratar alguém?](/pt-BR/blog/agentes-de-ia-para-programar-voce-mesmo-ou-contratar).
Se quiser conversar sobre o seu produto, [me escreva](/pt-BR/contact).

## Quanto custa manter tudo rodando?

Duas contas: uma assinatura do Claude, US$ 100 por mês no Max ou US$ 200 no Ultra
([claude.com/pricing](https://claude.com/pricing), consultado em 1º de dezembro de 2026), e uma
máquina onde tudo roda. A assinatura tem que ser sua, na sua máquina. Os termos da Anthropic dizem
“You also may not make your Account available to anyone else”
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), seção 2, consultado em 1º de
dezembro de 2026), ou seja, você não pode deixar mais ninguém usar a sua conta.

Para você ter uma ideia do trabalho que recebe: uma mudança incorporada custou, na mediana, US$ 5,59
a preços de tabela da API, que é quanto o mesmo trabalho custaria pago por uso em vez de por
assinatura. O detalhamento completo está em
[quanto custa desenvolver software com agentes de IA](/pt-BR/blog/quanto-custa-desenvolver-software-com-agentes-de-ia).

## O que eu observaria no seu lugar?

O número de perguntas por semana. Quando ele sobe, as suas issues ficaram vagas. Quando cai para
zero por muito tempo, confira se os agentes ainda estão rodando. Silêncio ou é uma semana muito boa,
ou uma máquina muito quieta.
