---
slug: agentes-de-ia-sin-supervision
language: es
translationOf: what-ai-agents-ship-unattended
title: "Qué hacen los agentes de IA sin supervisión, y qué sigue necesitando a una persona"
seoTitle: "Agentes de IA sin supervisión: qué hacen solos, en cifras"
description: "En 26 días, el 93.5 % de las ejecuciones de mis agentes de IA sin supervisión terminó sin preguntarme nada. Qué entregaron solos y qué siguió esperándome."
tldr:
  - Del 6 de noviembre al 1 de diciembre de 2026, 1366 de 1461 ejecuciones de Claude Code sin supervisión (el 93.5 %) terminaron sin preguntarme nada.
  - El agente revisor aprobó a la primera el 56.8 % de los cambios fusionados y devolvió el resto para corregirlo antes.
  - Una persona sigue haciendo falta para accesos, dinero, decisiones que no se pueden deshacer y la elección de qué construir.
  - La única cifra que no puedo darte es cuántos errores se le escaparon al revisor y siguen escondidos.
topic: Para fundadores
intro: "Dejé que agentes de IA para programar trabajaran en mi software durante 26 días sin vigilarlos. El 93.5 % de sus ejecuciones no me preguntó nada. Aquí está lo que entregaron solos, cada cuánto un segundo agente devolvió el trabajo y la lista corta de cosas que siguieron esperándome."
coverAlt: "Un robot pequeño saca él solo un carrito de paquetes terminados por una puerta abierta, mientras un segundo robot espera con educación junto a una puerta cerrada con llave y una persona se acerca con la llave."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T21:00:00Z
newsletter: false
---

Sin supervisión, los agentes de IA para programar pueden hacer la mayor parte del trabajo rutinario
de software: leer una tarea, escribir el cambio, probarlo, pasarlo a un segundo agente que lo revisa
e incorporarlo al código cuando las pruebas automáticas pasan. En mi configuración, del 6 de
noviembre al 1 de diciembre de 2026, 1366 de 1461 ejecuciones (el 93.5 %) terminaron sin
preguntarme nada. Lo que todavía necesita a una persona es una lista corta: los accesos y cuentas
que solo tienes tú, el dinero, los cambios que no se pueden deshacer y la elección de qué construir
después.

Los agentes son Claude Code, el agente de programación de Anthropic, que {product}, la herramienta
que construí para esto, arranca sobre mis issues de GitHub. Un issue de GitHub es una tarea por
escrito: «el botón de exportar falla con nombres largos, arréglalo». Cada ejecución toma un issue y
termina con un cambio listo o con una pregunta para mí.

## ¿Qué entregaron los agentes sin mí?

En esos 26 días trabajaron en 856 issues, y 754 de ellos terminaron con código fusionado, es decir,
incorporado al producto. En total se fusionaron 859 pull requests. Un pull request es una propuesta
de cambio al código, que se revisa antes de entrar.

Parte del trabajo lo puedes leer tú mismo. 139 de esos cambios fusionados están en
[spy4x/seed](https://github.com/spy4x/seed), 99 en
[spy4x/preact-components](https://github.com/spy4x/preact-components) y 64 en
[spy4x/ts-libs](https://github.com/spy4x/ts-libs). Casi todo el resto está en proyectos privados
míos.

Lo que mejor salió fue el trabajo pequeño y bien escrito. Las correcciones a mis propias
herramientas pasaron casi solas: 134 de 143 issues de ese tipo se fusionaron sin una sola pregunta.
En los issues planificados para una versión hubo preguntas más a menudo, y aun así 193 de 224 se
fusionaron sin ninguna. Un trabajo más grande deja más espacio para las dudas, tanto a los agentes
como a las personas.

## ¿Cada cuánto un segundo agente devolvió el trabajo?

Más o menos cuatro de cada diez veces.

Cada cambio pasa por un agente revisor aparte antes de poder fusionarse. Lee el cambio y responde
«pass» (aprobado) o «needs fix» (necesita corrección). Contando los veredictos en el issue de cada
cambio, de los 859 cambios fusionados, 488 (el 56.8 %) pasaron a la primera. 244 necesitaron una
ronda más, 87 necesitaron dos y 40, tres o más.

Ninguna de esas rondas me necesitó. El agente que escribió el cambio lo corrigió y pidió otra
revisión. Pero cada ronda cuesta tiempo y dinero: un cambio que necesitó rondas extra costó, de
mediana, más o menos el doble, como medí en
[what unattended Claude Code costs per merged PR](/blog/claude-code-cost-per-merged-pull-request)
(en inglés).

## ¿Qué se rompió después de fusionar?

Menos de lo que temía, pero no cero.

Revertir es deshacer un cambio ya fusionado porque rompió algo. En todos mis repositorios, en todo
el periodo, se fusionó una sola reversión, y no era de un cambio de los agentes.

El problema más habitual son las pruebas que fallan en la versión principal del código, main. Main
es la versión sobre la que construye todo el mundo, así que cuando falla, cada cambio siguiente se
comprueba contra una base rota. Eso pasó 38 veces después de una fusión. Mi peor error fue dejar que
los cambios se siguieran fusionando mientras main fallaba. 54 fusiones de mis agentes dejaron main
con pruebas que fallan, 21 de ellas solo el 13 de noviembre. Desde el 18 de noviembre, una regla
retiene cada fusión hasta que main vuelve a estar en verde.

Lo que no puedo decirte es cuántos errores se le escaparon al revisor y nadie ha encontrado todavía.
Solo registro reversiones y pruebas que fallan. Un error que se esconde bien también se esconde de
mis cifras.

## ¿Qué sigue necesitando a una persona?

95 de las 1461 ejecuciones (el 6.5 %) me preguntaron algo. Los agentes siguen reglas escritas sobre
cuándo parar y preguntar:

- **Algo que solo puede hacer el dueño.** Una contraseña o un ajuste que falta, una cuenta en otro
  servicio, un pago. Registré 85 casos así.
- **Una decisión que no se puede deshacer.** Por ejemplo, cambiar datos reales de clientes que la
  tarea no mencionaba. Registré 4. Todo lo más pequeño lo decide el agente solo y apunta por qué.
- **Un texto que intenta dar órdenes.** Una vez, un agente encontró en su entrada un texto que
  parecía instrucciones dirigidas a él, y se detuvo para enseñármelo en vez de obedecer. Esa me
  gustó.

Luego está la parte por la que ninguna ejecución pregunta, porque ocurre antes de cualquier
ejecución: decidir qué construir. Los agentes escriben muchos de mis issues, pero solo desde mi
cuenta, y las funciones que se construyen las decido yo.

La parte más lenta del sistema soy yo. De las peticiones de «solo puede hacerlo el dueño» que he
respondido, la mitad esperó 9.6 horas o más. 64 siguen abiertas.

## ¿Todo el mundo deja ya que los agentes fusionen solos?

Algunos equipos sí, con límites. Intercom escribió que más del 19 % de sus pull requests «are
auto-approved with no human reviewer in the loop», es decir, se aprueban automáticamente sin ningún
revisor humano, y que su filtro rechaza los cambios «too big, too complex, or too broad in scope»
(demasiado grandes, complejos o amplios)
([Intercom](https://www.intercom.com/blog/ai-is-approving-our-pull-requests-heres-how-we-made-it-safe),
consultado el 1 de diciembre de 2026). GitHub es más prudente: por defecto, su propio revisor de IA
«will not approve pull requests», no aprueba pull requests
([GitHub changelog](https://github.blog/changelog/2026-09-01-copilot-code-review-can-now-approve-pull-requests),
consultado el 1 de diciembre de 2026).

Mi configuración va más allá que las dos: los agentes fusionan solos cuando el revisor y las pruebas
están de acuerdo. Funciona en mis proyectos porque yo decido qué trabajo se construye, y un cambio
solo entra cuando el revisor y las pruebas dicen que sí.

## ¿Qué deberías delegar primero?

Trabajo pequeño, bien escrito y fácil de deshacer. Herramientas internas, páginas de
administración, pruebas, limpiezas. Deja los pagos, los datos reales de clientes y todo lo que
lleve contraseñas para más adelante, o para una persona.

Si quieres ayuda para elegir ese primer lote en tu propio producto, [escríbeme](/es/contact). O
empieza con diez issues pequeños tuyos y cuenta las preguntas. Cuando suben las preguntas, es que
los issues no estaban claros, y eso casi siempre se arregla de tu lado del teclado.
