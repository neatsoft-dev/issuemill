# Textos para canais: Como instalar agentes de IA no seu servidor, dia a dia

O Hacker News é lido em inglês, então a versão em português troca ele pelo TabNews. O Reddit fica,
mas em subreddits brasileiros.

## X

Em 1.461 execuções do Claude Code sem supervisão numa tarefa, o meu prazo de 3 horas precisou parar
uma. Veja como instalar tudo no seu próprio servidor, dia a dia: máquina, seu login do Claude,
etiquetas, limites a partir de US$ 0, revisor.

https://<site>/pt-BR/blog/como-instalar-agentes-de-ia-no-seu-servidor?utm_source=x

## LinkedIn

Passei quase toda a minha primeira semana com agentes de IA para programar sem supervisão
consertando a configuração em volta deles: 89 mudanças em sete dias, 37 delas correções.

Por isso hoje planejo qualquer instalação em cinco dias, um passo por dia:

1. A máquina, com o seu próprio login do Claude, feito por você. Os termos da Anthropic proíbem
   compartilhar uma conta, então o seu login nunca é usado no servidor de outra pessoa.
2. Quais repositórios, e quais issues do GitHub os agentes podem pegar.
3. Limites de gasto, começando em US$ 0 (dólares americanos).
4. Um agente revisor e a regra que diz quando uma mudança pode entrar.
5. As primeiras tarefas de verdade.

Depois, uma semana lendo juntos cada mudança incorporada, porque é nessa semana que aparece o que
ninguém deixou por escrito.

Escrevi para fundadores e responsáveis por operações, com cada número da minha própria máquina:

https://<site>/pt-BR/blog/como-instalar-agentes-de-ia-no-seu-servidor?utm_source=linkedin

## Reddit

Subreddits: r/brdev, r/empreendedorismo

**Título:** Como é instalar agentes de IA para programar no seu próprio servidor, passo a passo,
com números de 26 dias das minhas próprias execuções

**Texto:**

Há 26 dias rodo o Claude Code sem supervisão nas minhas próprias issues do GitHub, numa única
máquina Linux: 1.654 execuções, 859 pull requests incorporados. A configuração, na ordem em que eu
faria de novo:

- **A máquina.** Uma execução pode usar os 8 GB de memória que eu permito, e 245 dos 1.661 processos
  de agentes no registro do meu sistema usaram. Então um servidor na nuvem com 8 GB comporta uma
  execução por vez e pouco mais.
- **O login do Claude fica nessa máquina, feito pelo dono.** Os Consumer Terms da Anthropic: “You
  also may not make your Account available to anyone else”.
- **Limites por execução.** Cada execução é uma unidade do systemd com prazo de 3 horas, teto de
  8 GB de memória e teto de 4.000 processos. O prazo parou 1 de 1.461 execuções numa tarefa: um
  agente ocupado com 745 chamadas de ferramentas numa única issue. Nenhuma execução morreu por falta
  de memória, e nenhuma bateu no teto de processos.
- **As etiquetas decidem o que os agentes pegam**, e hoje o motor só pega issues abertas por mim.
- **Os limites de gasto começam em US$ 0** (dólares americanos), por grupo de projetos e por dia.
  Uma regra minha dos primeiros dias pausava tudo em 90% da cota semanal e deixou a máquina parada
  por cerca de 4,7 dias.
- **Um agente revisor, mais verificações verdes, mais a main verde** antes de qualquer merge. 54
  merges dos meus agentes quebraram os testes da main, 21 deles num único dia. Desde 18 de
  novembro, a regra “a main tem que estar verde” trava cada merge enquanto ela não está.
- **Leia com atenção a primeira semana.** A minha teve 89 commits na configuração, 37 deles
  correções.

O texto completo:
https://<site>/pt-BR/blog/como-instalar-agentes-de-ia-no-seu-servidor?utm_source=reddit

## TabNews

**Título:** Como instalar agentes de IA para programar no seu próprio servidor, dia a dia

**Resumo:** Uma máquina, o login do Claude do próprio dono, etiquetas, limites de gasto que começam
em zero e um agente revisor. Em 1.461 execuções, o prazo de 3 horas só precisou parar uma.

https://<site>/pt-BR/blog/como-instalar-agentes-de-ia-no-seu-servidor?utm_source=tabnews

## Telegram

Como instalar agentes de IA para programar no seu próprio servidor, dia a dia.

O meu número favorito: em 1.461 execuções numa tarefa, o prazo de 3 horas parou exatamente uma.
Essa execução não estava travada. Estava ocupada: 745 ações separadas numa única tarefa, e nunca
decidiu que tinha terminado.

O resto: o seu próprio login do Claude na sua própria máquina, etiquetas, limites a partir de US$ 0,
um agente revisor e uma primeira semana lida com atenção.

https://<site>/pt-BR/blog/como-instalar-agentes-de-ia-no-seu-servidor?utm_source=telegram
