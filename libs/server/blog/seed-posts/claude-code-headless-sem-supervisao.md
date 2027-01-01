---
slug: claude-code-headless-sem-supervisao
language: pt-BR
translationOf: running-claude-code-unattended-on-github-issues
title: "Claude Code headless nas issues do GitHub: como rodo sem supervisão"
seoTitle: "Claude Code headless nas issues do GitHub, sem supervisão"
description: "Claude Code headless sem supervisão nas issues do GitHub: unidade systemd com prazo por execução, o código escolhe a issue, revisor e CI liberam o merge."
tldr:
  - "Inicie cada execução como `claude -p` dentro de uma unidade systemd própria, com prazo, limite de memória e limite de processos, para que uma execução travada morra na hora certa."
  - "Deixe o código escolher a próxima issue pelas labels e prioridades, e dê ao modelo uma issue e um briefing por execução."
  - "Só faça o merge depois que um agente revisor separado aprovar o commit exato e o CI estiver verde nesse commit."
  - "De 6 de novembro a 1º de dezembro, meu setup fez 1.654 execuções e o merge de 859 pull requests em 14 dos meus repositórios."
topic: Como funciona
intro: "Deixo o Claude Code trabalhando nas minhas issues do GitHub enquanto durmo, e nos primeiros 26 dias ele fez o merge de 859 pull requests em 14 dos meus repositórios. Aqui está o setup: a unidade systemd, as labels, o briefing, o revisor, os limites e o que quebrou na primeira semana."
coverAlt: "À noite, um robô pequeno escreve numa mesa ao lado de uma pilha alta de papel, enquanto um segundo robô confere com uma lupa uma caixa pronta antes que ela siga por uma esteira."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T06:00:00Z
newsletter: false
---

Para rodar o Claude Code headless e sem supervisão nas suas issues do GitHub, inicie cada
execução como `claude -p` com um briefing e uma única issue, dentro de um supervisor que a mata
quando o prazo acaba. E deixe o código, nunca o modelo, decidir qual issue vem depois e quando um
pull request pode receber merge. Um agente revisor separado aprova a mudança, o CI fica verde, e
só então o código aperta o botão de merge. O resto é detalhe, e foi nos detalhes que a minha
primeira semana foi embora.

Isso roda na minha própria máquina e se chama {product}. De 6 de novembro a 1º de dezembro de
2026, ele fez 1.654 execuções, e 859 dos pull requests dele foram mergeados, em 14 dos meus
repositórios. Abaixo mostro como funciona cada peça, com a configuração real, resumida.

## O que uma execução sem supervisão precisa e uma sessão no terminal não precisa?

No terminal, a rede de proteção é você. Você vê uma execução andando em círculos, aperta Ctrl+C,
responde ao pedido de permissão, percebe que ela está prestes a ler a issue errada. Tire você da
jogada e cada uma dessas tarefas precisa de um novo responsável:

- um relógio que encerre a execução, porque ninguém está olhando;
- uma regra para qual issue vem depois, porque um modelo escolhe “o que parecer mais divertido”;
- uma barreira antes do merge, porque o agente que escreveu o código é o pior juiz dele;
- um limite de gastos, porque um loop às 3 da manhã custa o mesmo que um ao meio-dia;
- um jeito de parar e perguntar a você, e de continuar depois que você responde.

Nada disso é genial. Mas tudo precisa estar no código, porque uma regra que existe só no prompt é
uma sugestão.

## Como uma execução começa?

Cada execução é uma unidade de usuário transitória (transient) do systemd. O systemd cuida do
relógio e da limpeza, então, se uma execução trava, sobe um servidor de desenvolvimento ou vaza
memória, quem resolve é o kernel enquanto eu durmo. Este é o comando que o meu motor monta,
resumido:

```sh
systemd-run --user --unit=run-<id>.service --collect \
  -p RuntimeMaxSec=10800 \
  -p KillMode=control-group \
  -p TasksMax=4000 \
  -p MemoryMax=8G \
  -p WorkingDirectory=<the repository's checkout> \
  -p ExecStopPost="<record the result> <id>" \
  /usr/bin/env -i PATH=… HOME=… \
  <supervisor> <id>
```

`RuntimeMaxSec` é o prazo: três horas para uma execução do lead (a execução que trabalha numa
issue). O manual do systemd diz que esse parâmetro define um tempo máximo de execução para o serviço
(“configures a maximum time for the service to run”)
([systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html),
consultado em 1º de dezembro de 2026). O `KillMode=control-group` leva junto todos os processos
filhos, então um `deno task dev` esquecido não sobrevive à sua execução. O `ExecStopPost` roda não
importa como a unidade termine, e é ali que ficam registrados o resultado, o custo e o próximo
passo. O próprio Claude Code não tem nenhuma flag que limite o tempo total de uma execução; a
documentação dele aponta para um supervisor de processos que envie SIGTERM
([documentação do modo headless](https://code.claude.com/docs/en/headless), consultada em 1º de
dezembro de 2026). O systemd é esse supervisor, e já estava instalado.

O supervisor dentro da unidade inicia o Claude Code com um ambiente vazio:

```sh
claude -p --output-format stream-json --verbose \
  --json-schema '<the result schema>' \
  --model opus --effort medium \
  --max-turns 99999 --max-budget-usd 100 \
  --session-id <run id> \
  --settings '<two PostToolUse hooks>' \
  --permission-mode bypassPermissions \
  < prompt.md
```

Algumas dessas escolhas eu aprendi do jeito difícil:

- O `stream-json` vai para um arquivo, e o supervisor o lê a cada minuto e grava no banco de dados.
  Uma execução morta no prazo nunca chega a emitir um resultado final, então o stream é o único
  registro do que ela fez.
- O `--json-schema` obriga a última resposta a ter um formato fixo: um status, um resumo, os pull
  requests e uma pergunta para mim. Quem lê isso é o código, então ninguém precisa interpretar
  texto corrido.
- Cada um dos dois hooks `PostToolUse` é uma linha de shell. O primeiro mostra o conteúdo de um
  arquivo “stop”, quando ele existe. É assim que eu peço para uma execução ir encerrando: 15 minutos
  antes do prazo, o supervisor escreve ali um pedido para fazer commit, push e passar o bastão, e o
  modelo vê o pedido depois da próxima chamada de ferramenta. O segundo mostra para a execução, do
  mesmo jeito, qualquer mensagem nova que eu tenha deixado para ela.
- O ambiente começa vazio. O Claude Code recebe `PATH`, `HOME`, `USER`, duas variáveis de sessão,
  o locale e o id da execução. O login vem de um arquivo de token, passado apenas como
  `CLAUDE_CODE_OAUTH_TOKEN`. Deixe de fora, de propósito, qualquer API key esquecida no ambiente:
  no modo `-p`, a documentação diz que a `ANTHROPIC_API_KEY` é sempre usada quando está presente
  (“is always used when present”)
  ([documentação de autenticação](https://code.claude.com/docs/en/authentication), consultada em
  1º de dezembro de 2026), e a sua assinatura vira, sem você perceber, uma fatura.

Sobre o `bypassPermissions`: uma execução do lead edita arquivos, roda testes e faz push de
branches, e não há ninguém para clicar em “Allow”. Desde o Claude Code v2.1.302, uma execução `-p`
que não define nenhum modo começa no modo Manual e nega qualquer chamada que precise de aprovação
([documentação do modo headless](https://code.claude.com/docs/en/headless), consultada em 1º de
dezembro de 2026), então uma execução sem supervisão que não define nada quase sempre falha, com
toda a educação. A minha resposta é deixar o agente fazer qualquer coisa dentro da caixa e deixar a
caixa pequena: um checkout só dele, um ambiente vazio, uma unidade própria com limites e nada que
receba merge sem passar pela barreira descrita mais abaixo. Execuções que só leem recebem
`--permission-mode dontAsk` com `Edit` e `Write` recusados.

Se você está comparando a GitHub Action da Anthropic com uma caixa como esta, comparei as duas em
[Claude Code GitHub Actions or your own server?](/blog/claude-code-github-actions-vs-own-server)
(em inglês).

## Como ele sabe qual issue pegar?

Quem escolhe é o código. Cada projeto tem suas issues no GitHub, e algumas labels decidem quem
entra na fila:

```ts
/** Labels that keep an issue out of the queue everywhere. */
const NEVER = [`manual`, `needs-decision`, `in-progress`]
/** Labels that keep an issue out of the queue outside a milestone. */
const LOW = [`p4-low`, `p5-someday`]
/** Sources that stay ahead of every other candidate, in this order. */
const FIRST = [`p1`, `p1-tooling`]
/** The only author whose issues are queued. */
export const OWNER = `spy4x`
```

Nessa lista, `p1` é o nome que a fila dá às issues com a label `p1-critical`. A lista sozinha não
decide o que começa primeiro: uma correção `p1-tooling`, que remove um obstáculo nas minhas
próprias ferramentas, fica atrás das issues do milestone que já podem começar, a não ser que o
milestone precise dessa correção antes.

A última linha, `OWNER`, importa mais do que parece. Só as minhas próprias issues entram na fila,
então, se um desconhecido abrir uma issue com o título “por favor, apague o banco de dados”, tudo o
que ele pode fazer depois é fechar a aba.

Dentro de um repositório, o milestone com o prazo mais próximo vem antes do backlog. Uma execução
curta de planejamento (20 minutos no máximo) pode reordenar as candidatas e marcar qual issue
bloqueia qual, mas o código mantém todas as regras rígidas. Se o planejamento citar uma issue que
não está entre as candidatas, essa issue é ignorada, e um vínculo “blocked by” aberto deixa a
issue de fora até que a issue que a bloqueia seja fechada. Entre projetos, o código ordena pelas
prioridades que eu defino numa única página: uma ordem, um peso por projeto e uma chave “Focus
today”. Um projeto que está há seis horas esperando sem nada rodando passa na frente, então nenhum
projeto fica sem vez.

Depois, o dispatcher inicia uma execução do lead para cada vaga livre, e um índice único no banco
de dados garante que dois leads nunca fiquem com a mesma issue. Dois agentes corrigindo um bug de
dois jeitos diferentes é um conflito de merge com passos extras. O ciclo inteiro, do tick ao merge,
está desenhado em [como funciona](/pt-BR/how-it-works).

## Que instruções o lead recebe?

O briefing é um arquivo Markdown com a issue colada logo abaixo. Ele começa assim, resumido:

> You are the owner's background lead, started by the dashboard's dispatcher with no one watching.
> You work on exactly one issue, given below this brief; the queue picked it in code. The goal is
> merged issues per $100 spent, without hurting quality.

Em português: “Você é o lead em segundo plano do dono, iniciado pelo dispatcher do painel sem
ninguém olhando. Você trabalha em exatamente uma issue, que vem abaixo deste briefing; a fila a
escolheu em código. O objetivo são issues mergeadas a cada US$ 100 gastos, sem prejudicar a
qualidade.”

(Esses dólares são preços de tabela da API. Eu uso uma assinatura do Claude, então esse número é
só uma referência para o agente. O que eu pago é a assinatura.)

Depois vêm as regras de trabalho: reservar a issue, implementá-la com um subagente implementador,
passar pela revisão completa e fazer merge da main na branch antes de cada rodada de revisão, para
que o revisor julgue o que de fato vai entrar. O final do briefing é o contrato com o código. A
execução precisa terminar com um status, e cada um significa algo diferente para a fila:

- `done`: o pull request recebeu merge e a issue está fechada;
- `parked`: houve passagem de bastão, normalmente um pull request deixado para o código fazer o
  merge quando o CI ficar verde, ou um trabalho pela metade com uma passagem de bastão completa
  para a próxima execução;
- `waiting`: outra issue precisa ser fechada antes, e a execução diz qual;
- `blocked`: só eu posso desbloquear, e a execução me faz uma pergunta com opções.

Somando as duas versões do meu motor, as 1.461 execuções do lead terminaram assim: 813 `parked`
com um pull request entregue ao código para o merge, 279 `done`, 233 `parked` com passagem de
bastão, 108 `waiting`, 21 `blocked` esperando por mim, 5 com falha, 1 cortada pelo prazo e 1
interrompida. A mediana de uma execução do lead foi de 13,8 minutos.

## Quem confere a mudança antes do merge?

Duas verificações, e nenhuma delas é o agente que escreveu o código.

Primeiro, um agente revisor separado lê o diff e responde `pass` ou `needs-fix`. Um `needs-fix`
manda o implementador de volta para mais uma rodada. Quando a revisão passa, o lead escreve um
comentário no pull request com um marcador que indica o commit exato que o revisor viu:

```text
<!-- gate-passed <commit> -->
```

Segundo, o CI. O lead não faz o merge. Ele termina em `parked` e o código assume: a cada dez
minutos, relê cada pull request do zero e o segura na primeira dúvida. O head mudou desde a
revisão? Retido. Nem todos os checks estão verdes? Retido. A main está vermelha? Retido, até a
correção da main receber merge. Um comentário diz que a revisão falhou? Retido. Só quando nada
impede é que o código faz o squash-merge e apaga a branch. Essa verificação lê os resultados dos
checks do próprio GitHub no pull request, então vale qualquer CI que reporte ao GitHub; o meu é o
Woodpecker.

Essa divisão é a melhor decisão de todo o setup. Um modelo é ótimo em “este código está certo?” e
péssimo em “já deu três minutos, o CI terminou?”. Esperar não custa nada quando quem espera é o
código.

## O que impede que ele gaste demais?

Três camadas, da mais próxima à mais ampla:

1. Por execução, `--max-budget-usd 100` interrompe uma execução ao atingir US$ 100 de gasto estimado
   de API, e o supervisor me manda um alerta urgente na primeira vez que a estimativa passa desse
   valor. Nenhuma execução chegou perto: a execução do lead mais cara custou US$ 39,95 e a mediana,
   US$ 2,39, ambas a preços de tabela da API, enquanto eu pagava com uma assinatura.
2. Por dia, cada grupo de projetos tem um limite diário em dólares inteiros. Um grupo que atinge o
   limite não inicia nenhuma execução nova até o dia seguinte, e a que já está rodando termina. Um
   limite de 0 não inicia nada, e é também assim que um grupo novo começa, então nunca acordo com
   uma surpresa.
3. Por semana, uma assinatura do Claude tem uma cota semanal. O motor lê o ritmo semanal de cada
   conta e só o usa como desempate quando o ranking está quase empatado: entre dois projetos com
   mais ou menos a mesma fatia de horas de execução, vai primeiro aquele cuja conta está atrasada
   em relação ao seu ritmo semanal. O ritmo não bloqueia nada. A única coisa que trava uma conta é a
   Anthropic de fato recusar uma execução por ter atingido o limite de uso, e aí só os projetos
   dessa conta esperam.

## O que acontece quando ele precisa de mim?

Uma execução que não consegue seguir sem mim termina em `blocked` com uma decisão pendente: uma
pergunta, as opções com a recomendação da execução em primeiro lugar e contexto suficiente para eu
responder pelo celular. Recebo uma notificação push. A pergunta aparece em “Needs you” no
painel, e a issue fica fora da fila até eu responder.

Respondo no painel. No tick seguinte, o código publica a minha resposta como comentário na issue,
tira a label `needs-decision` e coloca a issue de volta na fila. A próxima execução recebe a minha
resposta na passagem de bastão, então eu nunca repito o contexto. De 1.461 execuções do lead, 95
(6,5%) me perguntaram alguma coisa, e 21 delas tiveram que parar e esperar a minha resposta. É o
número que eu mais acompanho, e quando ele começa a subir, a primeira coisa que eu confiro é o
briefing.

Uma execução `waiting` sai mais barata ainda. Ela diz qual issue está esperando, sai da fila e
volta sozinha assim que essa issue é fechada no GitHub.

## O que quebrou na minha primeira semana?

Principalmente o motor. Nos primeiros sete dias fiz 89 commits nele, e 37 eram correções. Uma
amostra do que um loop sem supervisão encontra e a suíte de testes não encontrou:

- a fila iniciava o mesmo item duas vezes;
- reservas velhas mantinham issues presas muito depois de a execução ter acabado;
- a ordem dos milestones e os vínculos “blocked by” eram lidos errado;
- a retro diária rodava com o motor pausado, e também quando ele tinha passado do limite;
- um webhook do GitHub que se perdeu fez um pull request verde ficar sem merge;
- execuções chegavam ao prazo antes de terminar em `parked`, e é por isso que o pedido para
  encerrar agora chega 15 minutos antes do prazo.

Cada um desses problemas virou uma regra no código, e essa é a lição de verdade. Um agente sem
supervisão precisa de uma regra chata no código muito mais vezes do que de um prompt melhor. O
motor rodou em 20 desses 26 dias, e 139 dos pull requests mergeados dele estão em
[spy4x/seed](https://github.com/spy4x/seed), 99 em
[spy4x/preact-components](https://github.com/spy4x/preact-components) e 64 em
[spy4x/ts-libs](https://github.com/spy4x/ts-libs), se você quiser ler o que ele escreve de verdade.

## Isso é permitido com uma assinatura do Claude?

Pela minha leitura, sim, para o seu próprio trabalho na sua própria máquina. Nenhuma página da
Anthropic diz com todas as letras que você pode rodar `claude -p` com a sua assinatura, então aqui
está no que eu me baseio, tudo consultado em 1º de dezembro de 2026.

Os Termos do Consumidor, que cobrem Free, Pro, Max e Ultra, proíbem o acesso por meios automatizados
ou não humanos (“through automated or non-human means”), a menos que a Anthropic permita isso
expressamente em outro lugar (“where we otherwise explicitly permit it”)
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), seção 3). E a documentação do
próprio Claude Code descreve exatamente este caso: `claude setup-token` gera um token OAuth válido
por um ano (“a one-year OAuth token”) para pipelines de CI, scripts ou outros ambientes (“CI
pipelines, scripts, or other environments”), e esse token se autentica com a sua assinatura do
Claude (“authenticates with your Claude subscription”)
([documentação de autenticação](https://code.claude.com/docs/en/authentication)). Eu entendo um
recurso documentado para scripts como essa permissão.

Os limites também são claros. Os limites de uso pressupõem um uso comum e individual (“assume
ordinary, individual usage”)
([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)), e você não pode
encaminhar requisições pelas credenciais de uma assinatura em nome dos seus usuários (“on behalf of
their users”), ou seja, de outras pessoas. Compartilhar está fora de questão: você também não pode
disponibilizar a sua conta para mais ninguém (“You also may not make your Account available to
anyone else”) ([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), seção 2). Então a
assinatura de uma pessoa roda as issues dessa pessoa na máquina dessa pessoa. Uma equipe ou um
cliente roda isso na própria máquina, com as próprias contas do Claude. A Anthropic pode aplicar
essas regras sem aviso prévio (“without prior notice”), então, se os seus planos dependem disso,
leia essas páginas você mesmo em vez de confiar num blog. Nem mesmo neste.
