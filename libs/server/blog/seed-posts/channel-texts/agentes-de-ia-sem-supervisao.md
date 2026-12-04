# Textos para canais: O que agentes de IA entregam sem supervisão

O Hacker News é lido em inglês, então a versão em português troca ele pelo TabNews. O Reddit fica,
mas em subreddits brasileiros.

## X

1.366 de 1.461 execuções do Claude Code sem supervisão (93,5%) terminaram sem me perguntar nada. O
que os agentes entregaram sozinhos, com que frequência o agente revisor devolveu o trabalho e o que
ainda esperou por uma pessoa:

https://<site>/pt-BR/blog/agentes-de-ia-sem-supervisao?utm_source=x

## LinkedIn

Por 26 dias, agentes de IA para programar trabalharam no meu software sem eu acompanhar. 93,5% das
execuções deles não me perguntaram nada.

O que entregaram sozinhos: 859 mudanças incorporadas, em 754 das 856 tarefas que pegaram.

O que ainda precisou de mim:

- coisas que só o dono pode fazer, como uma conta em outro serviço ou uma senha (85 vezes);
- decisões que não dá para desfazer, como mudar dados reais de clientes (4 vezes);
- decidir o que construir. Os agentes escrevem muitas das tarefas, mas quem escolhe os recursos que
  são construídos sou eu.

A parte mais lenta do sistema fui eu. 64 desses pedidos que só o dono podia atender continuam em
aberto.

Todos os números, incluindo o que eu não consigo medir:

https://<site>/pt-BR/blog/agentes-de-ia-sem-supervisao?utm_source=linkedin

## Reddit

Subreddits: r/brdev, r/empreendedorismo

**Título:** Deixei o Claude Code fazer merge do próprio trabalho por 26 dias. 93,5% das execuções
não me perguntaram nada. Isto foi o que ainda precisou de mim.

**Texto:**

Configuração: cada execução pega uma issue do GitHub e escreve a mudança, um agente revisor separado
tem que aprovar, e o merge só acontece quando todas as verificações e a main estão verdes. De 6 de
novembro a 1º de dezembro de 2026.

- 1.461 execuções, 1.366 (93,5%) terminaram sem nenhuma pergunta.
- 859 pull requests incorporados, em 754 de 856 issues trabalhadas.
- Vereditos do revisor: 56,8% dos PRs incorporados passaram na primeira revisão; 244 precisaram de
  mais uma rodada, 87 de duas, 40 de três ou mais.
- Depois do merge: 1 reversão no período inteiro, em todos os meus repositórios, e a mudança
  desfeita não era de um agente. A main passou de verde para vermelho 38 vezes depois de um merge.
- 54 merges dos meus agentes deixaram a main no vermelho, 21 deles em 13 de novembro. Desde 18 de
  novembro, uma regra trava cada merge enquanto a main está no vermelho.

O que ainda foi para uma pessoa: 85 pedidos de “isso só o dono pode fazer” (contas, senhas,
pagamentos), 4 decisões que não dá para desfazer e 1 possível injeção de instruções (um texto que
tentava dar ordens ao agente), em que o agente parou em vez de obedecer.

O que eu não consigo medir: os erros que passaram pelo revisor e ninguém encontrou ainda. Só
registro reversões e testes falhando.

O texto: https://<site>/pt-BR/blog/agentes-de-ia-sem-supervisao?utm_source=reddit

## TabNews

**Título:** O que agentes de IA para programar fizeram sozinhos em 26 dias, e o que ainda precisou
de uma pessoa

**Resumo:** 93,5% de 1.461 execuções sem supervisão terminaram sem perguntar nada. O resto pediu
acessos, pagamentos e quatro decisões de verdade, e uma vez o agente se recusou a obedecer um texto
que tentava dar ordens a ele.

https://<site>/pt-BR/blog/agentes-de-ia-sem-supervisao?utm_source=tabnews

## Telegram

26 dias de agentes de IA para programar trabalhando sem eu olhar: 93,5% das execuções não me
perguntaram nada.

O resto pediu coisas que só eu posso fazer (contas, senhas, pagamentos), 4 decisões de verdade, e
uma vez um agente parou porque um texto tentava dar ordens a ele. Desse eu gostei.

A parte mais lenta do sistema, como sempre, sou eu.

https://<site>/pt-BR/blog/agentes-de-ia-sem-supervisao?utm_source=telegram
