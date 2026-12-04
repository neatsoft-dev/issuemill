---
slug: agentes-de-ia-para-programar-voce-mesmo-ou-contratar
language: pt-BR
translationOf: run-ai-coding-agents-yourself-or-hire-someone
title: "Agentes de IA para programar: fazer você mesmo ou contratar alguém?"
seoTitle: "Agentes de IA para programar: você mesmo ou contratar?"
description: "Use agentes de IA para programar você mesmo se alguém da sua equipe gosta de cuidar de uma máquina; senão, contrate alguém. Sua conta do Claude é sua."
tldr:
  - "Rode os agentes de IA você mesmo se alguém do seu lado gosta de manter uma máquina funcionando e aguenta um primeiro mês agitado."
  - "Contrate alguém se ninguém gosta disso, ou se as horas dessa pessoa custam mais do que o preço do serviço."
  - "Nos dois casos, os agentes rodam na sua máquina com a sua própria assinatura do Claude: os termos da Anthropic deixam cada conta com quem é dono dela."
  - "Meu primeiro mês: 37 correções no motor na primeira semana, 4,7 dias parado pela cota semanal e uma regra nova depois que 21 mudanças num só dia quebraram os testes da versão principal do código."
topic: Para fundadores
intro: "Rode os agentes de IA você mesmo se alguém do seu lado gosta de cuidar de uma máquina e tem um mês agitado pela frente; se ninguém gosta, contrate alguém. Aqui está uma comparação justa, quanto o meu próprio primeiro mês me custou e por que a sua assinatura do Claude continua sua em qualquer caso."
coverAlt: "Duas oficinas iguais, cada uma com um robô pequeno trabalhando numa bancada: na da esquerda, uma pessoa deitada embaixo da bancada conserta um cano que vaza com uma chave; na da direita, uma pessoa lê numa poltrona enquanto um robô com uma caixa de ferramentas conserta o mesmo vazamento."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T13:00:00Z
newsletter: false
---

Rode os agentes de IA para programar você mesmo se alguém do seu lado, você ou um desenvolvedor,
gosta de manter uma máquina funcionando e aguenta um primeiro mês agitado. Contrate alguém para
cuidar deles se ninguém gosta disso, ou se as horas dessa pessoa custam mais do que o preço do
serviço. O software é o mesmo nos dois casos: o {product} é gratuito, e os agentes rodam na sua
máquina com a sua própria assinatura do Claude, porque os termos da Anthropic deixam cada assinatura
com quem é dono dela.

Eu construo o {product} e vendo ajuda com ele, então leia este texto sabendo disso. Vou defender
primeiro a opção de fazer você mesmo, porque ela tem bons argumentos.

## Por que rodar os agentes você mesmo?

Não custa nada além do seu tempo. O {product} é gratuito sob a licença AGPL-3.0, com todos os
recursos e nada guardado para um plano pago, e você vai poder rodá-lo por conta própria quando o
código-fonte for aberto. A sua conta é a assinatura do Claude e uma máquina. Quanto isso dá, eu
conto em
[Quanto custa desenvolver software com agentes de IA](/pt-BR/blog/quanto-custa-desenvolver-software-com-agentes-de-ia).

Ninguém fica entre você e o seu código. Os agentes trabalham na sua máquina, no seu GitHub, na sua
conta. Você vê cada tarefa que eles pegam e cada mudança que fazem, na hora em que fazem.

Você aprende como a coisa funciona. Agentes de IA vão fazer parte de como se faz software daqui para
a frente, e uma equipe que trabalhou com eles por um mês sabe o que pedir. Isso você não compra de
mim num relatório semanal.

Se você tem um desenvolvedor que lê essa lista e fica animado, pare por aqui e deixe que ele cuide
disso.

## Quanto rodar tudo sozinho me custou de verdade?

Eu escrevi o motor, o programa que distribui as tarefas aos meus agentes e confere o trabalho
deles, então eu tinha todas as vantagens. Mesmo assim, o primeiro mês teve seus solavancos.

### Uma semana de correções

Na primeira semana fiz 89 mudanças no motor em volta dos agentes, e 37 delas eram correções. A fila
começava a mesma tarefa duas vezes. Uma tarefa terminada continuava travada, como se um agente ainda
estivesse com ela. Uma mudança que tinha passado em todas as verificações ficava parada sem merge
(ou seja, sem ser incorporada ao código) porque uma mensagem do GitHub nunca chegou. Nada disso tem
a ver com a IA ser esperta ou burra. É encanamento, e encanamento precisa de alguém que goste de
encanamento.

### Quatro dias e meio sem fazer nada

Uma assinatura do Claude tem uma cota semanal, um limite de uso que se renova uma vez por semana. O
meu motor estava configurado para parar em 90% dela. Em 20 de novembro ele parou, e os agentes
ficaram parados por cerca de 4,7 dias até a renovação. Depois, um limite diário de gasto zerado os
manteve desligados até 27 de novembro. Nada estava quebrado. O motor só estava esperando, muito
educadamente, que eu percebesse.

### 54 merges que deixaram a main no vermelho

Cada um dos meus repositórios (um repositório é o código de um projeto com todo o histórico) tem uma
cópia principal do código, chamada main, e testes automáticos rodam nela depois de cada mudança.
Quando esses testes falham, os desenvolvedores dizem que a main está “no vermelho”. Meus agentes só
faziam o merge de uma mudança quando os testes dela passavam, mas nada impedia o merge seguinte
enquanto a main estava no vermelho. 54 mudanças dos meus agentes foram incorporadas e deixaram a
main no vermelho, 21 delas só no dia 13 de novembro. Desde 18 de novembro, uma regra trava cada
merge enquanto a main está no vermelho, então uma mudança ruim não recebe mais outras vinte por
cima. Alguns merges ainda escapam: a regra só vê que a main está no vermelho quando os testes dela
terminam, e um merge pode entrar enquanto eles ainda estão rodando.

Esse é o retrato honesto de fazer você mesmo: a ferramenta funciona, e o primeiro mês ensina em que
a sua configuração é diferente da minha.

## O que muda se você contratar alguém?

Contratar muda quem passa por esse mês, e mais nada. A sua máquina, o seu código, o seu GitHub e a
sua assinatura do Claude continuam seus. Se você parar de me pagar, a instalação fica na sua máquina
e o {product} continua gratuito.

Ofereço dois níveis (valores em dólares americanos):

- Instalação nos seus servidores, US$ 1.500 uma única vez. Instalo na sua máquina com a sua
  assinatura do Claude, conecto até cinco repositórios, ajusto as regras ao seu trabalho, leio com
  você os resultados da primeira semana e respondo e-mails por 30 dias. Os cinco primeiros clientes
  pagam US$ 900: eles aceitam que nem tudo esteja polido e me contam o que quebrou. Depois desses
  cinco, esse preço acaba.
- Gerenciado, a partir de US$ 2.000 por mês. Eu cuido de tudo para você: mantenho funcionando,
  respondo o que os agentes perguntam, leio toda semana o que foi incorporado e conto para você em
  palavras simples. Dá para cancelar em qualquer mês.

Também existe uma oferta para equipes a partir de US$ 6.000, para empresas que têm desenvolvedores
próprios e querem regras, revisão e treinamento para o seu fluxo de trabalho com IA. Ela começa com
uma conversa gratuita.

Se você está inclinado a contratar, [me conte o que está construindo](/pt-BR/contact). Prefiro
convencer você a fazer sozinho do que vender um mês de que você não precisa.

## Por que a sua assinatura do Claude continua sua?

Porque os termos dizem isso, e porque é mais seguro para você.

Os Consumer Terms da Anthropic, que cobrem os planos Pro, Max e Ultra, dizem: “You also may not make
your Account available to anyone else”
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), seção 2, consultado em 1º de
dezembro de 2026), ou seja, você não pode deixar mais ninguém usar a sua conta. A página jurídica do
próprio Claude Code acrescenta que produtos construídos sobre ele não podem passar pedidos por uma
assinatura “on behalf of their users” (em nome dos seus usuários), e que “Customers may not pay for,
resell, or intermediate Claude usage”: clientes não podem pagar, revender nem intermediar o uso do
Claude ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), consultado em
1º de dezembro de 2026).

A minha leitura: a sua assinatura fica com o login feito na sua máquina, para o seu trabalho. Eu
nunca rodo as suas tarefas na minha assinatura, e nunca coloco a sua num servidor meu. Também não
existe uma versão do {product} na nuvem para você assinar. Não sou seu advogado, e a Anthropic pode
aplicar as regras “without prior notice”, sem aviso prévio (mesma página), então leia essas duas
páginas você mesmo antes de montar um negócio em cima delas.

## As três opções lado a lado

|                                        | Você mesmo | Instalação                                                  | Gerenciado                                     |
| -------------------------------------- | ---------- | ----------------------------------------------------------- | ---------------------------------------------- |
| O que você me paga                     | Nada       | US$ 1.500 uma vez, ou US$ 900 se for um dos cinco primeiros | A partir de US$ 2.000 por mês                  |
| Quem conserta quando quebra            | Você       | Eu por 30 dias, depois você                                 | Eu                                             |
| Quem responde aos agentes              | Você       | Você                                                        | Eu, e você nas decisões que só você pode tomar |
| Quem lê o que foi incorporado          | Você       | Nós dois na primeira semana, depois você                    | Eu, com um relatório simples para você         |
| A sua assinatura do Claude e a máquina | Suas       | Suas                                                        | Suas                                           |

## Quando fazer você mesmo é a melhor escolha?

Quando você tem um desenvolvedor que ia curtir o encanamento que contei acima. Quando o seu trabalho
é pequeno o bastante para uma parada pela cota semanal não custar nada. Quando aprender como os
agentes trabalham faz parte do objetivo. Nos três casos, economize o dinheiro.

Contrate alguém quando a pessoa que cuidaria disso é você, um fundador cuja hora vale mais com os
clientes do que lendo por que um merge ficou travado. Ou quando você tentou, perdeu um fim de
semana, e agora os agentes estão muito ocupados fazendo algo que você não pediu.

Como é um mês gerenciado, semana a semana, eu conto em
[Desenvolvimento de software terceirizado com IA: como funciona, semana a semana](/pt-BR/blog/desenvolvimento-de-software-terceirizado-com-ia).
Se você for pelo outro caminho e quiser a parte técnica, comece por
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(em inglês).
