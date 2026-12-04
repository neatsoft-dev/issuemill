---
slug: desenvolvimento-de-software-terceirizado-com-ia
language: pt-BR
translationOf: managed-ai-development-week-by-week
title: "Desenvolvimento de software terceirizado com IA: como funciona, semana a semana"
seoTitle: "Desenvolvimento de software terceirizado com IA na prática"
description: "Desenvolvimento de software terceirizado com IA: agentes trabalham na sua máquina, e uma pessoa cuida deles e presta contas toda semana."
tldr:
  - "No serviço terceirizado, agentes de IA avançam todo dia pela sua lista de tarefas na sua própria máquina, e uma pessoa os mantém trabalhando para você."
  - "Toda semana, essa pessoa responde o que os agentes perguntam, lê tudo o que foi incorporado ao código e conta para você, em palavras simples, o que mudou."
  - "Você continua escrevendo as tarefas, definindo a ordem e tomando as decisões que só você pode tomar: quatro, no meu próprio primeiro mês."
  - "Minhas quatro primeiras semanas foram de consertar o motor a um ritmo estável, com uma parada e um susto no caminho."
topic: Para fundadores
intro: "No desenvolvimento de software terceirizado com IA, agentes avançam pela sua lista de tarefas na sua máquina, e uma pessoa cuida deles para você, responde às perguntas deles e presta contas toda semana. Veja como são essas semanas, com o meu próprio primeiro mês como exemplo."
coverAlt: "Numa estufa, robôs pequenos cuidam de quatro canteiros cujas plantas ficam mais altas da esquerda para a direita, um robô cochila numa rede acima do terceiro canteiro e uma pessoa com uma prancheta caminha entre as fileiras."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T14:00:00Z
newsletter: false
---

O desenvolvimento de software terceirizado com IA, do jeito que eu ofereço, não entrega um projeto
fechado: é um serviço gerenciado que você paga por mês. Funciona assim: agentes de IA avançam todo
dia pela sua lista de tarefas, na sua própria máquina, e uma pessoa cuida deles para você. Essa
pessoa mantém a máquina funcionando, responde o que os agentes perguntam, lê toda semana tudo o que
foi incorporado ao código e conta para você, em palavras simples, o que mudou. Na minha oferta essa
pessoa sou eu, a partir de US$ 2.000 (dólares americanos) por mês, e você pode cancelar em qualquer
mês. Abaixo conto como são as semanas, pelo meu próprio primeiro mês com a mesma configuração.

## O que roda enquanto ninguém está olhando?

A ferramenta é o {product}. Ele pega a próxima tarefa da sua lista, passa para o Claude Code (o
agente de programação da Anthropic) e deixa um segundo agente, o agente revisor, conferir o
trabalho. A mudança só é incorporada, ou seja, aceita na cópia principal do seu código, quando o
revisor aprovou e os testes automáticos passaram. Os desenvolvedores chamam esse passo de merge.
Depois o {product} pega a próxima tarefa.

As suas tarefas ficam guardadas como issues do GitHub: uma nota curta para cada coisa que você
quer, no mesmo lugar onde o seu código já está. As etiquetas (labels) que você coloca nelas definem
a ordem. Uma tarefa que os agentes não conseguem terminar sem você chega primeiro a mim, e a você só
quando é uma decisão que só você pode tomar.

Tudo roda na sua máquina, com a sua própria assinatura do Claude. Os termos da Anthropic dizem: “You
also may not make your Account available to anyone else”
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), seção 2, consultado em 1º de
dezembro de 2026), ou seja, você não pode deixar mais ninguém usar a sua conta. Por isso eu nunca
rodo o seu trabalho na minha assinatura. O resto das regras está em
[Agentes de IA para programar: fazer você mesmo ou contratar alguém?](/pt-BR/blog/agentes-de-ia-para-programar-voce-mesmo-ou-contratar).

## Semana um: encaixa na sua configuração?

A minha primeira semana teve só três dias, porque comecei na sexta-feira, 6 de novembro. Nesses
dias, 204 execuções principais de agentes incorporaram 79 mudanças. Quase todo o meu esforço foi
para o motor, o programa que distribui as tarefas aos agentes e confere o trabalho deles: até 12 de
novembro eu o alterei 89 vezes, e 37 dessas alterações eram correções. A fila começava a mesma
tarefa duas vezes. Uma mudança que já tinha passado nos testes esperava uma mensagem do GitHub que
nunca chegou.

A sua primeira semana não vai ser igual à minha, porque o motor já tem essas correções. Ela vai ter
as próprias surpresas: um teste que precisa de uma senha que ninguém anotou, um repositório (o
código de um projeto) com regras estranhas, uma tarefa escrita para alguém que já conhece o
contexto. No serviço gerenciado, eu instalo o {product} na sua máquina, passo essa semana
encontrando essas coisas e consertando, e lemos juntos o que foi incorporado.

## Semana dois: velocidade, e o primeiro susto

A minha segunda semana foi a mais movimentada: 520 execuções principais e 344 mudanças
incorporadas. A preços de tabela da API, o trabalho dessa semana teria custado US$ 2.811. Eu pagava
uma assinatura do Claude, então esse número é quanto o mesmo trabalho custaria cobrado por palavra,
e a minha conta de verdade foi a assinatura.

Também foi a semana em que aprendi o que “main no vermelho” significa em grande volume. Cada
repositório tem uma cópia principal do código, chamada main, e testes rodam nela depois de cada
mudança; “no vermelho” quer dizer que eles falham. Meus agentes só incorporavam mudanças cujos
próprios testes passavam, mas nada os impedia de incorporar enquanto a main estava no vermelho. Só
no dia 13 de novembro, 21 merges dos meus agentes deixaram a main no vermelho. Desde 18 de
novembro, todo merge espera enquanto a main está no vermelho, a partir do momento em que os testes
da main mostram isso.

É isso que “lê toda semana o que foi incorporado” quer dizer na prática. É menos “admirar o
resultado” e mais “notar o padrão antes que ele custe um fim de semana”.

## Semana três: a pausa pela cota

Na terceira semana foram incorporadas 304 mudanças, e depois o motor ficou em silêncio. Uma
assinatura do Claude tem uma cota semanal, um limite de uso que se renova uma vez por semana. Em 20
de novembro o meu motor chegou a 90% dela e se pausou sozinho, como eu tinha programado, por cerca
de 4,7 dias. Um limite diário de gasto zerado o manteve desligado até 27 de novembro.

Nada estava quebrado, e por isso ninguém percebeu. Um serviço gerenciado é principalmente isso:
alguém cujo trabalho é perceber o silêncio.

## Semana quatro: estável

Na quarta semana foram incorporadas 99 mudanças, com o motor rodando só a partir de 27 de novembro.
Em 28 de novembro troquei a parada por porcentagem por um limite diário em dólares para cada grupo
de projetos, então agora o motor para num gasto que eu escolhi. Depois das três primeiras semanas, o
objetivo era o tédio, e a quarta semana foi entediante: entram tarefas, saem mudanças revisadas.

## O que diz o relatório semanal?

Este é o relatório que a minha semana de 16 de novembro teria gerado, escrito para um fundador, não
para um desenvolvedor. Nunca o enviei, porque o único leitor era eu, mas é este o formato que você
recebe:

> Esta semana os agentes incorporaram 304 mudanças. A maioria foi no fluxo de cadastro e nas
> páginas de configurações que você pediu. Duas tarefas esperam por você: uma chave de teste de um
> provedor de pagamentos e uma escolha entre dois layouts para a página de preços (eu escolheria o
> primeiro; os motivos estão na nota). Desde sexta-feira os agentes ficaram parados, porque o motor
> se pausou sozinho perto da cota semanal da assinatura; eles voltam depois da renovação. Na
> próxima semana quero dividir a tarefa de relatórios, que voltou três vezes para correções.

O fluxo de cadastro, a página de preços, a chave de pagamento e a tarefa de relatórios são exemplos
para mostrar o formato; a minha semana se espalhou pelos meus próprios projetos. O número e a
sexta-feira parada são reais. E isto também: em todo o meu primeiro mês, em todos os meus
repositórios, exatamente uma mudança foi desfeita, e ela não era dos agentes.

Se você quer semanas assim sem ser quem cuida delas,
[me conte o que está construindo](/pt-BR/contact). Se for pequeno o bastante para você se dar
melhor cuidando sozinho, eu digo isso também.

## O que você ainda faz?

Três coisas, e nenhuma precisa de um desenvolvedor.

Você escreve as tarefas como issues do GitHub, em palavras simples: o que você quer e como vai saber
que funciona. Uma tarefa clara sai mais barata: no meu mês, uma mudança que o agente revisor
devolveu nem que fosse uma vez custou, na mediana, cerca do dobro (US$ 8,00 contra US$ 4,19).

Você define a ordem. Uma etiqueta ou um marco (milestone, um grupo de tarefas com data) diz o que
vem primeiro, e o motor segue isso: a regra está escrita no código dele.

Você toma as decisões que só o dono pode tomar. No meu primeiro mês, em 1.461 execuções principais
de agentes, houve quatro decisões de verdade. Respondi três delas em menos de seis horas, e uma
continua em aberto, o que diz algo sobre mim, e não sobre o sistema.

## Melhora a cada semana?

A minha melhorou, quase sempre. Meço cada semana pelas tarefas incorporadas a cada US$ 100 de
trabalho dos agentes a preços de tabela. O número foi de 10,1 nos meus três primeiros dias para 12,7
na terceira semana, e depois caiu um pouco, para 12,6, na quarta. Uma retrospectiva diária, que é
mais uma execução de agente, lê as execuções do dia, anota o que desperdiçou tempo (esperar testes,
revisões rejeitadas, tarefas pouco claras) e abre uma correção para o pior item. Não consigo provar
quanto da melhora vem dela, porque ela rodou desde o primeiro dia, mas eu não trabalharia sem ela.

A sua pode andar mais rápido ou mais devagar. O seu código, as suas tarefas e os seus testes não
são os meus, então eu prometo o trabalho e os relatórios, nunca um número. A parte dos custos
está em
[Quanto custa desenvolver software com agentes de IA](/pt-BR/blog/quanto-custa-desenvolver-software-com-agentes-de-ia),
e a configuração técnica por trás de tudo, em
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(em inglês).
