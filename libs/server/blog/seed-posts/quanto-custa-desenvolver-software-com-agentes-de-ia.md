---
slug: quanto-custa-desenvolver-software-com-agentes-de-ia
language: pt-BR
translationOf: what-ai-agents-cost-to-build-your-software
title: "Quanto custa desenvolver software com agentes de IA, com os meus próprios números"
seoTitle: "Quanto custa desenvolver software com agentes de IA"
description: "Quanto custa desenvolver software com agentes de IA: assinatura do Claude, máquina e horas de uma pessoa. Agentes: mediana de US$ 5,59 por mudança aceita."
tldr:
  - "Qualquer opção precisa da sua própria assinatura do Claude (de US$ 20 a US$ 200 por mês) e de uma máquina onde os agentes trabalham."
  - "O trabalho dos agentes é barato: mediana de US$ 5,59 de Claude por mudança incorporada, em 859 das minhas, a preços de tabela da API, enquanto eu pagava uma assinatura."
  - "O custo de verdade é uma pessoa: alguém que responde aos agentes, lê o que eles entregam e mantém a máquina funcionando."
  - "O {product} será gratuito para você rodar sozinho quando o código for aberto. A instalação custa US$ 1.500 (US$ 900 para os cinco primeiros) e o serviço gerenciado, a partir de US$ 2.000 por mês."
topic: Para fundadores
intro: "Desenvolver software com agentes de IA custa uma assinatura do Claude, uma máquina e o tempo de uma pessoa. O trabalho dos agentes é a parte pequena: em novembro, cada mudança que meus agentes incorporaram ao código custou, na mediana, US$ 5,59 de Claude a preços de tabela da API, enquanto eu pagava uma assinatura. Aqui estão todos os custos, com os meus próprios números."
coverAlt: "Numa balança de pratos, um robô pequeno que empilha blocos de brinquedo para montar uma casinha sobe no prato leve, enquanto o prato pesado desce com uma grande ampulheta e uma cadeira de escritório vazia com uma caneca de café no assento."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T12:00:00Z
newsletter: false
---

Quanto custa desenvolver software com agentes de IA? Três coisas: a sua própria assinatura do
Claude (de US$ 20 a US$ 200 por mês), uma máquina onde os agentes trabalham e o tempo de uma pessoa.
Essa pessoa configura os agentes, responde às perguntas deles e lê o que eles entregam. O trabalho
dos agentes é a parte pequena. Entre 6 de novembro e 1º de dezembro de 2026, meus agentes
incorporaram 859 mudanças ao código, e a mediana foi de US$ 5,59 de Claude por mudança. Esse valor é
o preço de tabela da API, ou seja, quanto custaria pagar à Anthropic por uso, enquanto eu pagava uma
assinatura fixa. A parte cara é a pessoa, seja ela você, o seu desenvolvedor ou eu.

Os valores em dólares deste texto são dólares americanos.

## Quanto você paga em cada opção?

Eu rodo agentes de IA na minha própria máquina com o {product}, a ferramenta que construí para
isso. Ele passa ao Claude Code (o agente de programação da Anthropic) uma tarefa por vez da sua
lista, confere o resultado e só aceita a mudança no seu código quando todas as verificações passam.
Você pode ter isso de quatro formas:

| Opção                                 | Você paga                                            | Quem faz o trabalho                          |
| ------------------------------------- | ---------------------------------------------------- | -------------------------------------------- |
| Você mesmo                            | US$ 0 pelo {product}                                 | Você ou o seu desenvolvedor                  |
| Instalação nos seus servidores        | US$ 1.500 uma vez (US$ 900 para os cinco primeiros)  | Eu instalo, você usa                         |
| Gerenciado                            | A partir de US$ 2.000 por mês, cancele quando quiser | Eu cuido de tudo para você                   |
| Fluxo de trabalho com IA para equipes | A partir de US$ 6.000                                | Para uma equipe com desenvolvedores próprios |

Em todas as linhas, some a sua própria assinatura do Claude e a sua própria máquina. Em nenhuma
opção eu revendo o Claude para você, e as próximas seções explicam por quê.

“Você mesmo” quer dizer o produto inteiro, com todos os recursos, sob a licença AGPL-3.0: você pode
usar e modificar de graça, e se oferecer uma cópia modificada a outras pessoas como serviço,
compartilha as suas mudanças. Você vai poder baixá-lo quando o código-fonte for aberto. Até lá, as
outras três linhas são o jeito de tê-lo.

A instalação inclui o {product} instalado na sua máquina e até cinco dos seus repositórios
conectados (um repositório é o código de um projeto com todo o histórico). Também inclui as regras
ajustadas ao seu trabalho, a primeira semana lida em conjunto e 30 dias de ajuda por e-mail. O preço
de US$ 900 é um piloto para os cinco primeiros clientes: você aceita que nem tudo esteja polido e me
conta o que quebrou. Depois desses cinco, ele acaba.

## Quanto custa a assinatura do Claude?

A Anthropic vende três planos que incluem o Claude Code: Pro por US$ 20 por mês, Max por US$ 100 e
Ultra por US$ 200 ([claude.com/pricing](https://claude.com/pricing), consultado em 1º de dezembro
de 2026). Cada um tem uma cota semanal, um limite de uso que se renova uma vez por semana. A
Anthropic não publica quantas horas isso dá. Segundo a mesma página, a velocidade com que você chega
ao limite “depends on the model you use”, ou seja, depende do modelo que você usa.

A assinatura fica no seu nome, com o login feito na sua máquina. Os termos da Anthropic dizem: “You
also may not make your Account available to anyone else”
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), seção 2, consultado em 1º de
dezembro de 2026). Ou seja, você não pode deixar mais ninguém usar a sua conta. Por isso eu nunca
rodo o seu trabalho na minha assinatura. O resto das regras está em
[Agentes de IA para programar: fazer você mesmo ou contratar alguém?](/pt-BR/blog/agentes-de-ia-para-programar-voce-mesmo-ou-contratar).

## Quanto custa a máquina?

Qualquer computador que fique ligado serve, e o seu é o mais barato. Eu uso o meu. Um servidor
alugado tem preço mensal fixo: na Hetzner, um servidor na nuvem com 4 núcleos e 8 GB de memória
custa € 30,49 por mês, e um dedicado com 8 núcleos e 64 GB custa € 99 por mês mais € 49 de taxa de
instalação ([Hetzner cloud](https://www.hetzner.com/cloud/regular-performance) e
[dedicated](https://www.hetzner.com/dedicated-rootserver/matrix-ax/), consultado em 1º de dezembro
de 2026, sem o IVA europeu). Dou a cada agente até 8 GB de memória, então, se você quiser vários
trabalhando ao mesmo tempo, eu alugaria o maior.

## Quanto custa o trabalho dos agentes?

A unidade que vale a pena pagar é uma mudança incorporada. O agente propõe uma mudança no seu
código como um pull request (uma proposta de mudança). Quando ela passa em todas as verificações e
entra na cópia principal do código, os desenvolvedores dizem que foi feito o merge. Aqui eu digo
simplesmente que ela foi incorporada. É um recurso, uma correção ou uma limpeza que você tem de
verdade.

De 6 de novembro a 1º de dezembro, meus agentes incorporaram 859 pull requests em 14 dos meus
repositórios. A mediana foi de US$ 5,59 de Claude por pull request, e 9 em cada 10 usaram menos
de US$ 14,76. São preços de tabela da API: quanto o Claude Code calcula que o mesmo trabalho
custaria se você pagasse à Anthropic por palavra processada. Eu pagava uma assinatura, então a minha
conta foi a assinatura, e o valor em dólares serve de régua para comparar trabalhos. É assim que eu
uso.

O que mexe no preço é o tamanho da mudança e quantas vezes o agente revisor (um segundo agente cujo
único trabalho é conferir o que o primeiro fez) a devolve:

| Como era a mudança            | Custo mediano |
| ----------------------------- | ------------- |
| Menos de 100 linhas alteradas | US$ 2,40      |
| 2.000 linhas ou mais          | US$ 15,10     |
| Aprovada na primeira revisão  | US$ 4,19      |
| Devolvida três vezes ou mais  | US$ 10,69     |

Então a coisa mais barata que você pode fazer pela sua conta é escrever tarefas pequenas e claras. A
mudança mais cara que tive custou US$ 65,29: cinco execuções, duas rodadas de correções e mais de
7.000 linhas novas. Uma tarefa desse tamanho são duas tarefas disfarçadas de uma só.

O trabalho que não chegou a ser incorporado me custou US$ 385,55 nessas mesmas semanas, mais ou
menos um dólar a cada dezoito. Agentes tentam coisas que não dão certo, como gente, só que mais
rápido e sem emburrar.

## O que muda com uma assinatura em vez de uma fatura?

Com uma assinatura você nunca vê uma fatura de US$ 6.970, que é quanto todas as minhas execuções
desses 26 dias teriam custado a preços de tabela. Você vê a cota semanal. Quando ela acaba, os
agentes esperam a renovação. Em novembro, os meus ficaram parados por cerca de 4,7 dias seguidos,
porque o meu motor (o programa que distribui as tarefas aos agentes) parou em 90% da cota da semana
e esperou a renovação. Desde então troquei isso por um limite diário em dólares que eu escolho.

Essa é a troca honesta: a assinatura põe um teto no seu gasto, e a cota põe um teto na sua
velocidade.

## Quanto custa o tempo de uma pessoa?

Esta é a linha que mais importa, e ela não está na página de preços da Anthropic. Agentes que
trabalham sem supervisão ainda precisam de alguém para três trabalhos.

### Responder às perguntas deles

Das minhas 1.461 execuções principais de agentes, 95 pararam para me perguntar algo. Dos pedidos
que ficaram registrados, 85 eram coisas que só eu podia fazer, como adicionar uma senha que só eu
tinha, e quatro eram decisões de verdade. Quando respondi a um pedido do primeiro tipo, levei uma
mediana de 9,6 horas, o que mostra que eu também tenho uma vida. Enquanto isso, a tarefa
espera; os agentes seguem com outras.

### Ler o que foi incorporado

Alguém precisa saber o que mudou no próprio produto. As verificações automáticas pegam código
quebrado. Elas não pegam um recurso que funciona perfeitamente e não era o que você queria.

### Manter a máquina funcionando

Na minha primeira semana fiz 89 mudanças no motor em volta dos agentes, e 37 delas eram correções.
Fui eu que escrevi a coisa, e mesmo assim levou uma semana para ela parar de me surpreender toda
manhã.

Se você tem um desenvolvedor que gosta desse trabalho, o tempo dele é o custo e o {product} é de
graça. Se não tem, essa pessoa pode ser eu: a instalação, se você quiser tocar sozinho depois da
primeira semana, ou o serviço gerenciado, se preferir nunca pensar nisso.
[Me conte o que você quer construir](/pt-BR/contact) e eu digo qual opção serve, mesmo que a
resposta seja “nenhuma”.

## Qual opção sai mais barata para você?

Conte primeiro as horas da pessoa, depois todo o resto. Mesmo o plano mais caro do Claude e o
servidor maior que citei somam cerca de US$ 300 por mês. O trabalho dos agentes fica em poucos
dólares por mudança. O dinheiro vai embora nas horas gastas respondendo, lendo e consertando, então
a opção mais barata é aquela em que essas horas custam menos.

Para um fundador sem desenvolvedor, isso costuma significar as horas de outra pessoa. Para uma
equipe com um engenheiro sênior entediado que adora servidores, sai de graça, e eu invejo você.

Como é de verdade um mês gerenciado, eu contei
[semana a semana](/pt-BR/blog/desenvolvimento-de-software-terceirizado-com-ia). A parte técnica por
trás de cada número daqui está em
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(em inglês).
