---
slug: como-instalar-agentes-de-ia-no-seu-servidor
language: pt-BR
translationOf: ai-coding-agents-on-your-servers-day-by-day
title: "Como instalar agentes de IA no seu servidor, dia a dia"
seoTitle: "Como instalar agentes de IA nos servidores da sua empresa"
description: "Como instalar agentes de IA no seu servidor: uns cinco dias para a máquina, as suas contas do Claude, até cinco repositórios, limites e um revisor."
tldr:
  - "A instalação leva uns cinco dias de passos simples: uma máquina, as suas próprias contas do Claude, até cinco repositórios, etiquetas, limites que começam em US$ 0 e um agente revisor."
  - "Cada execução tem um prazo de 3 horas e um teto de 8 GB de memória. Em 1.461 das minhas execuções sobre uma tarefa, o prazo precisou parar uma."
  - "O seu login do Claude fica na sua máquina e continua seu, porque os termos da Anthropic proíbem compartilhar uma conta."
  - "A primeira semana nós lemos juntos, porque a minha própria primeira semana foi quase toda de correções."
topic: Para fundadores
intro: "Instalar agentes de IA para programar nos seus próprios servidores leva uns cinco dias de trabalho simples: uma máquina, as suas contas do Claude, os seus repositórios, limites e um revisor. Depois lemos juntos a primeira semana de trabalho real. Aqui está cada dia, com os números da minha própria máquina."
coverAlt: "Um robô pequeno carrega uma caixa de mudança para dentro de um rack de servidores aberto, como quem se muda para um apartamento novo, enquanto uma pessoa segura a porta do rack e um vaso de planta fica em cima dele."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T20:00:00Z
newsletter: false
---

Para instalar agentes de IA no seu servidor, ou nos servidores da sua empresa, você precisa de uma
máquina Linux que você controla e das suas próprias assinaturas do Claude, com o login feito nela.
Também precisa dos repositórios (o código de cada projeto) em que os agentes podem mexer, de
regras sobre quais issues do GitHub (notas com tarefas) eles pegam, de um limite de gasto que começa
em zero e de um segundo agente que revisa cada mudança antes de ela entrar. Feito com cuidado, isso
leva uns cinco dias, e depois lemos juntos a primeira semana de trabalho real. Abaixo conto como
planejo isso quando instalo o {product} para um cliente, um dia de cada vez.

O {product} é o que eu uso no meu próprio trabalho: ele inicia o Claude Code, o agente de
programação da Anthropic, nas minhas issues do GitHub enquanto eu faço outra coisa. De 6 de
novembro a 1º de dezembro de 2026 ele fez 1.654 execuções, e 859 dos seus pull requests foram
incorporados. Um pull request é uma proposta de mudança no código, que é conferida antes de virar
parte do produto.

## Do que você precisa antes do primeiro dia?

Nenhum conhecimento técnico. Três coisas:

- **Uma máquina.** Com Linux, alugada ou embaixo de uma mesa. Uma execução de agente pode usar
  todos os 8 GB de memória que eu permito. O registro do meu sistema guarda o uso de memória de
  1.661 processos de agentes (um processo é um programa em execução), incluindo as execuções de
  planejamento, e 245 deles usaram os 8 GB inteiros. Então um servidor pequeno na nuvem, com 8 GB,
  comporta uma execução por vez e pouco mais. Um servidor físico inteiro só seu é a escolha
  confortável: o AX42 da Hetzner tem 64 GB por € 99 por mês mais uma taxa única de € 49
  ([Hetzner](https://www.hetzner.com/dedicated-rootserver/matrix-ax/), consultado em 1º de
  dezembro de 2026).
- **Assinaturas do Claude no nome da sua empresa.** O Max custa US$ 100 por mês e o Ultra, US$ 200
  (em dólares americanos)
  ([claude.com/pricing](https://claude.com/pricing), consultado em 1º de dezembro de 2026). Qual
  você precisa depende de quanto você usa os agentes, então começamos pequeno e vamos observando.
- **Uma lista de repositórios**, até cinco. Um repositório é o código de um projeto com todo o
  histórico.

## Dia 1: a máquina, e de quem é o login do Claude?

Instalo o {product} e o Claude Code na sua máquina. Depois você mesmo faz login no Claude, nessa
máquina. Eu nunca recebo uma cópia do seu login, e ele nunca é usado nos meus servidores.

Essa parte é regra da Anthropic, não capricho meu. Os Consumer Terms da Anthropic dizem “You
also may not make your Account available to anyone else”
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), seção 2, consultado em 1º de
dezembro de 2026), ou seja, você não pode deixar mais ninguém usar a sua conta. As regras do próprio
Claude Code proíbem passar pedidos por uma assinatura “on behalf of their users”, em nome dos seus
usuários ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), consultado
em 1º de dezembro de 2026). Então a sua assinatura roda o seu trabalho na sua máquina, e eu cuido da
instalação.

Depois, cada execução ganha uma área isolada. No Linux, o systemd é a parte do sistema que inicia
os programas e pode colocar limites em cada um. Cada execução de agente começa dentro da sua
própria área isolada:

- ela para depois de 3 horas, esteja fazendo o que for;
- pode usar no máximo 8 GB de memória;
- pode iniciar no máximo 4.000 processos.

Em 1.461 execuções que trabalharam numa issue, o prazo de 3 horas precisou parar exatamente uma.
Essa execução não estava travada. Estava ocupada: um agente fez 745 ações separadas numa única
issue, como rodar um comando ou ler um arquivo, e nunca decidiu que tinha terminado. Nenhuma
execução bateu no limite de processos, e nenhuma foi encerrada por falta de memória. Uma área
isolada que ninguém toca ainda se paga na única noite em que é necessária.

## Dia 2: quais issues os agentes podem pegar?

Uma issue do GitHub é uma nota que diz o que deve mudar. Os agentes pegam issues, então as issues
decidem no que eles trabalham.

Etiquetas (labels) são marcações numa issue, e o {product} as lê. `p1-critical` vem primeiro, depois
o milestone com o prazo mais próximo (um grupo de issues com data) e só então `p1-tooling`. `manual`
mantém uma issue longe dos agentes até uma pessoa tirar a etiqueta, e `needs-decision`, até você
responder. Hoje o motor (o programa que distribui as issues aos agentes e confere o trabalho deles)
só pega issues abertas pela minha própria conta do GitHub, então um estranho que escreva “por favor,
apague o banco de dados” num repositório público não consegue nada. Na sua instalação, eu troco isso
para a sua conta antes da primeira execução.

Nesse dia conectamos os seus repositórios, adicionamos as etiquetas e escolhemos por onde começar.
Eu começo onde uma mudança ruim custa menos: ferramentas internas, as páginas de administração,
testes. Pagamentos e dados de clientes ficam para depois.

## Dia 3: quanto ele pode gastar?

Três limites, do menor para o mais amplo:

1. **Por execução.** Uma execução para em US$ 100. A minha execução mais cara até agora chegou a
   US$ 39,95. São preços de tabela da API, ou seja, quanto o mesmo trabalho custaria se você pagasse
   à Anthropic por cada pedaço de texto que o agente lê e escreve. Eu paguei com uma assinatura.
2. **Por dia.** Cada grupo de projetos tem um limite diário em dólares, e um grupo novo começa em
   US$ 0. Nada roda até você aumentar esse limite, então ninguém acorda com uma surpresa.
3. **Por semana.** Cada assinatura do Claude tem uma cota semanal, o limite de uso da Anthropic.
   Quando uma conta chega nela, a Anthropic recusa novas execuções e os projetos dessa conta esperam
   até a cota se renovar.

Aprendi o limite semanal do jeito difícil. Uma regra antiga minha pausava tudo em 90% da cota, e de
20 a 24 de novembro a minha máquina ficou parada por cerca de 4,7 dias. Essa pausa não existe mais.
Agora a única parada que eu coloco é o limite em dólares que você define. Quanto custa uma mudança
incorporada é assunto de um texto próprio:
[quanto custa desenvolver software com agentes de IA](/pt-BR/blog/quanto-custa-desenvolver-software-com-agentes-de-ia).

Se os seus testes automáticos (a integração contínua, ou CI) rodam na mesma máquina, o {product}
também espera quando a máquina está ocupada: quando há mais de 4 tarefas de teste na fila, ou quando
o processador está sob carga pesada. Desde 18 de novembro, a minha máquina adiou novas execuções 500
vezes por testes na fila e 111 vezes por carga.

## Dia 4: quem confere o trabalho antes de ele entrar?

Outro agente, e depois os seus testes.

Um agente revisor separado lê cada mudança e responde “pass” (aprovado) ou “needs fix” (precisa de
correção). Nesse dia escrevemos as regras da sua equipe num arquivo que os agentes leem: como vocês
testam, o que eles nunca devem tocar, como é uma boa mudança. O revisor cobra essas regras de cada
mudança.

Depois, uma mudança só é incorporada ao código (os desenvolvedores chamam isso de merge)
quando três coisas valem: o revisor aprovou exatamente aquela versão, o GitHub mostra todas as
verificações verdes, e a versão principal do seu código, a main, também está verde. Essa última
regra veio de um erro meu. 54 mudanças dos meus agentes foram incorporadas e quebraram os
testes da main, 21 delas só no dia 13 de novembro. Desde 18 de novembro, essa regra trava cada
merge enquanto os testes da main estiverem falhando.

## Dia 5: como são as primeiras execuções de verdade?

Você escreve de cinco a dez issues pequenas, do tipo que daria a um desenvolvedor novo no primeiro
dia. Acompanhamos juntos nas telas: o que está rodando agora, quanto custou cada execução, qual
mudança foi incorporada. Quando um agente precisa de você, a pergunta dele cai num só lugar, chamado
“Precisa de você”, e o seu celular recebe uma notificação.

## Dias 6 a 12: por que ler a primeira semana juntos?

Porque a primeira semana encontra o que ninguém anotou. Passei quase toda a minha primeira semana
consertando a minha própria configuração: 89 mudanças no motor em sete dias, 37 delas correções. Um
exemplo: uma mensagem do GitHub que se perdeu fez uma mudança pronta, com tudo verde, ficar parada
sem ser incorporada.

A sua primeira semana vai encontrar as suas próprias versões disso. Um teste que só passa no
notebook de um desenvolvedor. Uma etiqueta que ninguém usa. Uma issue escrita para quem conhece a
história por trás. Lemos cada mudança incorporada e cada pergunta, e ajustamos as regras pelo
caminho. Depois dessa semana você tem 30 dias de ajuda por e-mail.

## Quanto custa a instalação?

US$ 1.500, preço fixo, por tudo o que está acima: instalado na sua máquina com as suas assinaturas,
até cinco repositórios, etiquetas, limites e regras do revisor ajustados, a primeira semana lida em
conjunto e 30 dias de e-mail. Os cinco primeiros clientes pagam US$ 900. Eles aceitam que nem tudo
esteja polido e me contam o que quebrou, porque até agora a minha própria máquina é a única onde ele
rodou.

Você também pode fazer cada passo sozinho. O {product} é gratuito e de código aberto sob a licença
AGPL-3.0 (você pode usar e modificar, e as mudanças que você compartilhar continuam abertas), com
todos os recursos, quando o código-fonte for aberto. Se preferir que eu continue cuidando dele
depois da primeira semana, isso é o serviço gerenciado, e
[como ele funciona semana a semana](/pt-BR/blog/desenvolvimento-de-software-terceirizado-com-ia) tem
um texto próprio. Se você quer a instalação, [me fale dos seus repositórios](/pt-BR/contact).

A versão técnica de tudo isso, com as configurações reais, está em
[running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(em inglês). É mais longa, e tem mais systemd do que qualquer um pediria.
