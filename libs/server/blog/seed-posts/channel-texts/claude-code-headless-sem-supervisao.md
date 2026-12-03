# Textos para canais: Claude Code headless nas issues do GitHub, como rodo sem supervisão

Hacker News e os subreddits em inglês não chegam aos desenvolvedores brasileiros, então a versão em
português vai para o TabNews e o r/brdev. O TabNews é a comunidade brasileira de desenvolvedores
onde se publicam artigos técnicos completos, e post que só leva para um link costuma ser mal
recebido; por isso o texto abaixo traz o conteúdo e deixa o link no campo “Fonte”. O r/brdev é o
maior subreddit de desenvolvedores do Brasil.

## X

De 1.461 execuções do lead do Claude Code sem supervisão nas minhas issues do GitHub, 95 me
perguntaram alguma coisa. O setup: uma unidade systemd com prazo, o código escolhe a issue, e um
agente revisor e o CI verde antes do merge.

https://<site>/pt-BR/blog/claude-code-headless-sem-supervisao?utm_source=x

## LinkedIn

Na primeira semana em que deixei o Claude Code trabalhar sem supervisão nas minhas issues do
GitHub, fiz 89 commits no motor em volta dele. 37 eram correções.

Os problemas: a fila iniciava o mesmo item duas vezes. Reservas velhas mantinham issues presas. Um
webhook que se perdeu deixou um pull request verde sem merge. Execuções chegavam ao prazo antes da
passagem de bastão.

Cada um virou uma regra no código. A lição inteira é essa: um agente sem supervisão precisa de
regras chatas no código muito mais vezes do que de um prompt melhor.

Em 26 dias, foram 1.654 execuções e 859 pull requests mergeados. Escrevi o setup completo: a
unidade systemd, as labels que decidem o que vem depois, o briefing, a revisão por um agente
revisor, o limite diário e se isso é permitido com uma assinatura do Claude.

https://<site>/pt-BR/blog/claude-code-headless-sem-supervisao?utm_source=linkedin

## TabNews

**Título:** Como rodo o Claude Code headless nas minhas issues do GitHub: prazo com systemd, issue
escolhida pelo código e revisor antes do merge

**Fonte:** https://<site>/pt-BR/blog/claude-code-headless-sem-supervisao?utm_source=tabnews

**Texto:**

Faz 26 dias que o `claude -p` trabalha nas minhas próprias issues do GitHub, numa única máquina:
1.654 execuções e 859 pull requests mergeados. O que fez isso funcionar, em resumo:

- Cada execução é uma unidade transitória `systemd-run --user` com `RuntimeMaxSec=10800`,
  `KillMode=control-group`, `MemoryMax=8G` e `TasksMax=4000`. O Claude Code não tem um limite de
  tempo total próprio; a documentação dele aponta para um supervisor de processos, e o systemd é
  um.
- O Claude Code começa com um ambiente vazio. No modo `-p`, uma `ANTHROPIC_API_KEY` presente ganha
  da sua assinatura, então o ambiente vazio impede que uma key esquecida vire cobrança.
- O código escolhe a próxima issue pelas labels (`p1-critical` primeiro, `manual` /
  `needs-decision` / `in-progress` nunca, `p4-low` só dentro de um milestone) e só coloca na fila
  issues que eu abri.
- A execução termina com uma resposta num JSON schema: `done`, `parked`, `waiting` ou `blocked`.
  Quem lê é o código.
- Um agente revisor separado aprova um commit específico. A execução não faz o merge: o código relê
  o PR mais tarde e só faz o merge se o head ainda for aquele commit e todos os checks estiverem
  verdes.
- Um hook `PostToolUse` mostra o conteúdo de um arquivo stop, e é assim que a execução recebe o
  pedido para encerrar 15 minutos antes do prazo.

De 1.461 execuções do lead, a mediana levou 13,8 minutos e 95 (6,5%) me fizeram uma pergunta. A
primeira semana foi quase toda para corrigir o loop em volta do agente: 37 de 89 commits eram
correções.

O artigo completo, com a configuração real e os termos da Anthropic citados, está no link da fonte.

## Reddit (em português)

Subreddit: r/brdev

**Título:** Como rodo o Claude Code headless nas minhas issues do GitHub: prazo com systemd, issue
escolhida pelo código e revisor antes do merge

**Texto:**

Faz 26 dias que o `claude -p` trabalha nas minhas próprias issues do GitHub, numa única máquina:
1.654 execuções e 859 pull requests mergeados. O que fez isso funcionar, em resumo:

- Cada execução é uma unidade transitória `systemd-run --user` com `RuntimeMaxSec=10800`,
  `KillMode=control-group`, `MemoryMax=8G` e `TasksMax=4000`. O Claude Code não tem um limite de
  tempo total próprio; a documentação dele aponta para um supervisor de processos, e o systemd é
  um.
- O Claude Code começa com um ambiente vazio. No modo `-p`, uma `ANTHROPIC_API_KEY` presente ganha
  da sua assinatura, então o ambiente vazio impede que uma key esquecida vire cobrança.
- O código escolhe a próxima issue pelas labels (`p1-critical` primeiro, `manual` /
  `needs-decision` / `in-progress` nunca, `p4-low` só dentro de um milestone) e só coloca na fila
  issues que eu abri.
- A execução termina com uma resposta num JSON schema: `done`, `parked`, `waiting` ou `blocked`.
  Quem lê é o código.
- Um agente revisor separado aprova um commit específico. A execução não faz o merge: o código relê
  o PR mais tarde e só faz o merge se o head ainda for aquele commit e todos os checks estiverem
  verdes.
- Um hook `PostToolUse` mostra o conteúdo de um arquivo stop, e é assim que a execução recebe o
  pedido para encerrar 15 minutos antes do prazo.

De 1.461 execuções do lead, a mediana levou 13,8 minutos e 95 (6,5%) me fizeram uma pergunta. A
primeira semana foi quase toda para corrigir o loop em volta do agente: 37 de 89 commits eram
correções.

O artigo completo, com a configuração real e os termos da Anthropic citados:
https://<site>/pt-BR/blog/claude-code-headless-sem-supervisao?utm_source=reddit

## Telegram

O Claude Code está há 26 dias trabalhando à noite nas minhas issues do GitHub: 859 pull
requests mergeados.

A parte engraçada: na primeira semana, fiz 89 commits no motor em volta dele, e 37 eram correções.
Uma fila que iniciava o mesmo item duas vezes, reservas velhas, execuções chegando ao prazo antes
da passagem de bastão.

Escrevi o setup inteiro: a unidade systemd, as labels, a revisão por um agente revisor e o que os
termos da Anthropic dizem sobre rodar isso com uma assinatura:

https://<site>/pt-BR/blog/claude-code-headless-sem-supervisao?utm_source=telegram
