---
slug: cuanto-cuesta-desarrollar-software-con-agentes-de-ia
language: es
translationOf: what-ai-agents-cost-to-build-your-software
title: "Cuánto cuesta desarrollar software con agentes de IA, con mis propias cifras"
seoTitle: "Cuánto cuesta desarrollar software con agentes de IA"
description: "Desarrollar software con agentes de IA cuesta una suscripción a Claude, una máquina y horas de una persona. Agentes: mediana de $5.59 por cambio fusionado."
tldr:
  - Cualquier opción necesita tu propia suscripción a Claude (de $20 a $200 al mes) y una máquina donde trabajen los agentes.
  - "El trabajo de los agentes es barato: una mediana de $5.59 de Claude por cambio incorporado, en 859 de los míos, a precios de lista de la API, aunque yo pagaba una suscripción."
  - "El gasto de verdad es una persona: alguien que responde a los agentes, lee lo que entregan y mantiene la máquina en marcha."
  - "{product} es gratis si lo usas tú mismo, cuando se abra el código fuente. La instalación cuesta $1500 ($900 para los primeros cinco clientes) y el servicio gestionado, desde $2000 al mes."
topic: Para fundadores
intro: "Desarrollar software con agentes de IA cuesta una suscripción a Claude, una máquina y el tiempo de una persona. El trabajo de los agentes es la parte pequeña: en noviembre, cada cambio que mis agentes incorporaron al código usó una mediana de $5.59 de Claude a precios de lista de la API, aunque yo pagaba una suscripción. Aquí están todos los gastos, con mis propias cifras."
coverAlt: "En una balanza, un robot pequeño que apila bloques de juguete para hacer una casita sube en el platillo ligero, mientras el platillo pesado baja con un gran reloj de arena y una silla de oficina vacía con una taza de café en el asiento."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T12:00:00Z
newsletter: false
---

Desarrollar software con agentes de IA cuesta tres cosas: tu propia suscripción a Claude (de $20 a
$200 al mes), una máquina donde trabajen los agentes y el tiempo de una persona. Esa persona los
configura, responde sus preguntas y lee lo que entregan. El trabajo de los agentes es la parte
pequeña. Entre el 6 de noviembre y el 1 de diciembre de 2026, mis agentes incorporaron 859 cambios
al código, y cada uno usó una mediana de $5.59 de Claude a precios de lista de la API, aunque yo
pagaba una suscripción fija. Lo caro es la persona, ya seas tú, tu desarrollador o yo.

Todas las cifras en dólares de este artículo son dólares estadounidenses.

## ¿Cuánto pagas en cada opción?

Yo uso agentes de IA en mi propia máquina con {product}, la herramienta que construí para eso. Le
pasa a Claude Code (el agente de programación de Anthropic) las tareas de tu lista de una en una,
revisa el resultado y acepta el cambio en tu código solo cuando pasa todas las comprobaciones.
Puedes tenerlo de cuatro formas:

| Opción                               | Pagas                                            | Quién hace el trabajo                          |
| ------------------------------------ | ------------------------------------------------ | ---------------------------------------------- |
| Tú mismo                             | $0 por {product}                                 | Tú o tu desarrollador                          |
| Instalación en tus servidores        | $1500 una vez ($900 los primeros cinco clientes) | Yo lo instalo, tú lo usas                      |
| Gestionado                           | Desde $2000 al mes, cancelas cuando quieras      | Yo lo llevo por ti                             |
| Flujo de trabajo con IA para equipos | Desde $6000                                      | Para un equipo con sus propios desarrolladores |

A cualquier fila súmale tu propia suscripción a Claude y tu propia máquina. En ninguna opción te
revendo Claude, y las secciones siguientes explican por qué.

«Tú mismo» significa el producto completo, con todas sus funciones, bajo la licencia AGPL-3.0:
puedes usarlo y modificarlo gratis, y si ofreces a otras personas una copia modificada como
servicio, compartes tus cambios. Podrás descargarlo cuando se abra el código fuente. Hasta entonces,
las otras tres filas son la forma de tenerlo.

La instalación incluye {product} instalado en tu máquina y hasta cinco de tus repositorios
conectados (un repositorio es el código de un proyecto con todo su historial). También incluye las
reglas ajustadas a tu trabajo, la primera semana revisada juntos y 30 días de ayuda por correo. El
precio de $900 es un piloto para los primeros cinco clientes: aceptas que haya detalles sin pulir y
me cuentas qué falló. Después de esos cinco, se acaba.

## ¿Cuánto cuesta la suscripción a Claude?

Anthropic vende tres planes que incluyen Claude Code: Pro a $20 al mes, Max a $100 y Ultra a $200
([claude.com/pricing](https://claude.com/pricing), consultado el 1 de diciembre de 2026). Cada uno
tiene una cuota semanal, un límite de uso que se renueva una vez por semana. Anthropic no publica
cuántas horas son. Según la misma página, lo rápido que llegas al límite «depends on the model you
use», es decir, depende del modelo que uses.

La suscripción está a tu nombre, con tu sesión iniciada en tu máquina. Los términos de Anthropic
dicen: «You also may not make your Account available to anyone else»
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), sección 2, consultado el 1 de
diciembre de 2026). O sea, no puedes dejar que nadie más use tu cuenta. Por eso nunca ejecuto tu
trabajo con mi suscripción. El resto de las reglas está en
[Agentes de IA para programar: ¿hacerlo tú mismo o contratar a alguien?](/es/blog/agentes-de-ia-para-programar-tu-mismo-o-contratar).

## ¿Cuánto cuesta la máquina?

Sirve cualquier equipo que se quede encendido, y el tuyo es el más barato. Yo uso mi propio equipo.
Un servidor alquilado tiene un precio mensual fijo: en Hetzner, un servidor en la nube de 4 núcleos
con 8 GB de memoria cuesta 30.49 euros al mes, y uno dedicado de 8 núcleos con 64 GB cuesta 99 euros
al mes más 49 euros de alta ([Hetzner cloud](https://www.hetzner.com/cloud/regular-performance) y
[dedicated](https://www.hetzner.com/dedicated-rootserver/matrix-ax/), consultado el 1 de diciembre
de 2026, sin IVA). A cada agente le doy hasta 8 GB de memoria, así que si quieres varios trabajando
a la vez, yo alquilaría el grande.

## ¿Cuánto cuesta el trabajo de los agentes?

La unidad por la que vale la pena pagar es un cambio fusionado. El agente propone un cambio a tu
código como un pull request (una propuesta de cambio). Cuando pasa todas las comprobaciones y se
acepta en la copia principal del código, decimos que se fusionó. Eso es una función, una corrección
o una limpieza que de verdad tienes.

Del 6 de noviembre al 1 de diciembre, mis agentes fusionaron 859 pull requests en 14 de mis
repositorios. La mediana fue de $5.59 de Claude por pull request, y 9 de cada 10 usaron menos de
$14.76. Son precios de lista de la API: lo que Claude Code calcula que costaría el mismo trabajo si
pagaras a Anthropic por cada palabra procesada. Yo pagaba una suscripción, así que mi factura fue la
suscripción, y la cifra en dólares sirve de vara de medir para comparar trabajos. Así la uso yo.

Lo que mueve el precio es el tamaño del cambio y cuántas veces lo devuelve el agente revisor (un
segundo agente cuyo único trabajo es revisar lo que hizo el primero):

| Cómo era el cambio              | Costo mediano |
| ------------------------------- | ------------- |
| Menos de 100 líneas cambiadas   | $2.40         |
| 2000 líneas o más               | $15.10        |
| Aprobado en la primera revisión | $4.19         |
| Devuelto tres veces o más       | $10.69        |

Así que lo más barato que puedes hacer por tu factura es escribir tareas pequeñas y claras. El
cambio más caro que tuve costó $65.29: cinco ejecuciones, dos rondas de correcciones y más de 7000
líneas nuevas. Una tarea de ese tamaño son dos tareas disfrazadas de una.

El trabajo que no llegó a fusionarse me costó $385.55 en esas mismas semanas, más o menos un
dólar de cada dieciocho. Los agentes prueban cosas que no salen, como las personas, solo que más
rápido y sin poner mala cara.

## ¿Qué cambia con una suscripción en vez de una factura?

Con una suscripción nunca ves una factura de $6970, que es lo que habrían costado todas mis
ejecuciones de esos 26 días a precios de lista. Lo que ves es la cuota semanal. Cuando se agota, los
agentes esperan a que se renueve. En noviembre, los míos estuvieron parados unos 4.7 días seguidos,
porque mi motor (el programa que reparte las tareas entre los agentes) se detuvo al 90 % de la cuota
de la semana y esperó la renovación. Desde entonces lo cambié por un límite diario en dólares que
elijo yo.

Ese es el trato honesto: la suscripción pone tope a tu gasto, y la cuota pone tope a tu velocidad.

## ¿Cuánto cuesta el tiempo de una persona?

Esta es la partida que más importa, y no aparece en la página de precios de Anthropic. Los agentes
que trabajan sin supervisión siguen necesitando a alguien para tres cosas.

### Responder sus preguntas

De mis 1461 ejecuciones principales de agentes, 95 se detuvieron para preguntarme algo. De las
peticiones que quedaron registradas, 85 eran cosas que solo yo podía hacer, como añadir una
contraseña que solo tenía yo, y cuatro eran decisiones de verdad. Cuando respondí una petición del
primer tipo, tardé 9.6 horas de mediana, lo que demuestra que soy una persona con vida propia.
Mientras tanto, la tarea espera; los agentes siguen con otras.

### Leer lo que se fusionó

Alguien tiene que saber qué cambió en su propio producto. Las comprobaciones automáticas detectan
código roto. No detectan una función que funciona perfectamente y no es lo que querías.

### Mantener la máquina en marcha

En mi primera semana hice 89 cambios al motor que rodea a los agentes, y 37 eran correcciones. Lo
escribí yo, y aun así tardé una semana en que dejara de sorprenderme cada mañana.

Si tienes un desarrollador al que le gusta ese trabajo, su tiempo es el costo y {product} es gratis.
Si no lo tienes, esa persona puedo ser yo: la instalación, si quieres usarlo tú después de la
primera semana, o el servicio gestionado, si prefieres no pensar nunca en ello.
[Cuéntame qué quieres construir](/es/contact) y te diré qué opción encaja, incluso si es
«ninguna».

## ¿Qué opción te sale más barata?

Cuenta primero las horas de la persona y después todo lo demás. Incluso el plan más caro de Claude
y el servidor grande que mencioné suman unos $300 al mes. El trabajo de los agentes son pocos
dólares por cambio. El dinero se va en las horas que alguien pasa respondiendo, leyendo y
arreglando, así que la opción más barata es aquella en la que esas horas cuestan menos.

Para un fundador sin desarrollador, eso suele significar las horas de otra persona. Para un equipo
con un ingeniero sénior aburrido al que le encantan los servidores, sale gratis, y te envidio.

Cómo es un mes gestionado de verdad lo conté
[semana a semana](/es/blog/desarrollo-con-agentes-de-ia-llave-en-mano). La parte técnica detrás de
cada cifra de aquí está en
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(en inglés).
