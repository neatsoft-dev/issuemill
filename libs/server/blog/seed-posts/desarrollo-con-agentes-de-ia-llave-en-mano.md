---
slug: desarrollo-con-agentes-de-ia-llave-en-mano
language: es
translationOf: managed-ai-development-week-by-week
title: "Desarrollo con agentes de IA llave en mano: cómo funciona, semana a semana"
seoTitle: "Desarrollo con agentes de IA llave en mano, semana a semana"
description: "Desarrollo con agentes de IA llave en mano: un servicio mensual en el que los agentes trabajan en tu máquina y una persona los gestiona y te informa."
tldr:
  - "En un servicio llave en mano, los agentes de IA avanzan cada día por tu lista de tareas en tu propia máquina, y una persona los mantiene trabajando para ti."
  - "Cada semana, esa persona responde lo que preguntan los agentes, lee todo lo que se fusionó y te cuenta en palabras sencillas qué cambió."
  - "Tú sigues escribiendo las tareas, decidiendo el orden y tomando las decisiones que solo tú puedes tomar: cuatro, en mi propio primer mes."
  - "Mis primeras cuatro semanas pasaron de arreglar el motor a un ritmo estable, con un parón y un susto por el camino."
topic: Para fundadores
intro: "En un servicio de desarrollo con agentes de IA llave en mano, los agentes avanzan por tu lista de tareas en tu máquina, y una persona los gestiona por ti, responde sus preguntas y te informa cada semana. Así son esas semanas, con mi propio primer mes como ejemplo."
coverAlt: "En un invernadero, robots pequeños cuidan cuatro bancales cuyas plantas crecen más altas de izquierda a derecha, un robot duerme la siesta en una hamaca sobre el tercer bancal y una persona con una carpeta camina entre las filas."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T14:00:00Z
newsletter: false
---

Un servicio de desarrollo con agentes de IA llave en mano no te entrega un proyecto terminado: es un
servicio gestionado que pagas cada mes. Funciona así: los agentes de IA avanzan cada día por tu
lista de tareas en tu propia máquina, y una persona los gestiona por ti. Esa persona mantiene la
máquina funcionando, responde lo que preguntan los agentes, lee cada semana todo lo que se fusionó
(es decir, lo que se incorporó al código) y te cuenta en palabras sencillas qué cambió. En mi oferta
esa persona soy yo, desde $2000 (dólares estadounidenses) al mes, y puedes cancelar cualquier mes.
Abajo cuento cómo son las semanas, a través de mi propio primer mes con la misma configuración.

## ¿Qué funciona mientras nadie mira?

La herramienta es {product}. Toma la siguiente tarea de tu lista, se la pasa a Claude Code (el
agente de programación de Anthropic) y deja que un segundo agente, el agente revisor, revise el
trabajo. El cambio se fusiona, o sea, se acepta en la copia principal de tu código, solo cuando el
revisor lo aprobó y las pruebas automáticas están en verde. Después toma la siguiente tarea.

Tus tareas se guardan como issues de GitHub: una nota breve por cada cosa que quieres, en el mismo
sitio donde ya está tu código. Las etiquetas que les pones marcan el orden. Una tarea que los
agentes no pueden terminar sin ti me llega primero a mí, y a ti solo cuando es una decisión que solo
tú puedes tomar.

Todo funciona en tu máquina, con tu propia suscripción a Claude. Los términos de Anthropic dicen:
«You also may not make your Account available to anyone else»
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), sección 2, consultado el 1 de
diciembre de 2026), es decir, no puedes dejar que nadie más use tu cuenta. Por eso nunca ejecuto tu
trabajo con mi suscripción. El resto de las reglas está en
[Agentes de IA para programar: ¿hacerlo tú mismo o contratar a alguien?](/es/blog/agentes-de-ia-para-programar-tu-mismo-o-contratar).

## Semana uno: ¿encaja con tu configuración?

Mi primera semana duró solo tres días, porque empecé el viernes 6 de noviembre. En esos días, 204
ejecuciones principales de agentes fusionaron 79 cambios. Casi todo mi esfuerzo fue para el motor,
el programa que reparte las tareas entre los agentes y revisa su trabajo: hasta el 12 de noviembre
lo cambié 89 veces, y 37 de esos cambios eran correcciones. La cola empezaba la misma tarea dos
veces. Un cambio en verde esperaba un mensaje de GitHub que nunca llegó.

Tu primera semana no será la mía, porque el motor ya tiene esas correcciones. Tendrá sus propias
sorpresas: una prueba que necesita una contraseña que nadie apuntó, un repositorio con reglas raras,
una tarea escrita para una persona que conoce el contexto. En el servicio gestionado instalo
{product} en tu máquina, dedico esa semana a encontrar esas cosas y arreglarlas, y leemos juntos lo
que se fusionó.

## Semana dos: velocidad, y el primer susto

Mi segunda semana fue la más intensa: 520 ejecuciones principales y 344 cambios fusionados. A
precios de lista de la API, el trabajo de esa semana habría costado $2811. Yo pagaba una suscripción
a Claude, así que esa cifra es lo que costaría el mismo trabajo cobrado por palabra, y mi factura
real fue la suscripción.

También fue la semana en que aprendí qué significa «main en rojo» a gran escala. Cada repositorio
tiene una copia principal de su código, llamada main, y las pruebas se ejecutan sobre ella después
de cada cambio; «en rojo» significa que fallan. Mis agentes solo fusionaban cambios cuyas propias
pruebas pasaban, pero nada les impedía fusionar mientras main estaba en rojo. Solo el 13 de
noviembre, 21 fusiones de mis agentes dejaron main en rojo. Desde el 18 de noviembre, cada fusión
espera mientras main está en rojo, desde el momento en que sus pruebas lo muestran.

Esto es lo que significa en la práctica «lee cada semana lo que se fusionó». Es menos «admirar el
resultado» y más «ver el patrón antes de que te cueste un fin de semana».

## Semana tres: la pausa por la cuota

En la tercera semana se fusionaron 304 cambios, y luego el motor se quedó en silencio. Una
suscripción a Claude tiene una cuota semanal, un límite de uso que se renueva una vez por semana. El
20 de noviembre mi motor llegó al 90 % de ella y se pausó solo, como yo lo había programado, durante
unos 4.7 días. Un límite diario de gasto en cero lo mantuvo apagado hasta el 27 de noviembre.

No había nada roto, y por eso nadie se dio cuenta. Un servicio gestionado es sobre todo eso: alguien
cuyo trabajo es darse cuenta del silencio.

## Semana cuatro: estable

En la cuarta semana se fusionaron 99 cambios, con el motor funcionando solo desde el 27 de
noviembre. El 28 de noviembre cambié la parada por porcentaje por un límite diario en dólares para
cada grupo de proyectos, así que ahora el motor se detiene en un gasto que elegí yo. Después de las
tres primeras semanas, el objetivo era el aburrimiento, y la cuarta semana fue aburrida: entran
tareas, salen cambios revisados.

## ¿Qué dice el informe semanal?

Este es el informe que habría salido de mi semana del 16 de noviembre, escrito para un fundador y
no para un desarrollador. Nunca lo envié, porque el único lector era yo, pero así es el informe que
recibes:

> Esta semana los agentes fusionaron 304 cambios. La mayoría tocaron el registro de usuarios y las
> páginas de configuración que pediste. Dos tareas te esperan: una clave de prueba de un proveedor
> de pagos y una elección entre dos diseños para la página de precios (yo elegiría el primero; las
> razones, en la nota). Desde el viernes los agentes estuvieron parados, porque el motor se pausó
> solo cerca de la cuota semanal de la suscripción; vuelven a arrancar después de la renovación. La
> semana que viene quiero dividir la tarea de informes, que volvió tres veces para correcciones.

El registro de usuarios, la página de precios, la clave de pagos y la tarea de informes son
ejemplos para mostrar la forma; mi propia semana se repartió entre mis propios proyectos. La cifra y
el viernes parado son reales. Y esto también: en todo mi primer mes, en todos mis repositorios, se
deshizo exactamente un cambio, y no era de los agentes.

Si quieres semanas así sin ser tú quien las gestione,
[cuéntame qué estás construyendo](/es/contact). Si es tan pequeño que te iría mejor llevarlo tú
mismo, también te lo diré.

## ¿Qué sigues haciendo tú?

Tres cosas, y ninguna necesita un desarrollador.

Escribes las tareas como issues de GitHub, en palabras sencillas: qué quieres y cómo sabrás que
funciona. Una tarea clara sale más barata: en mi mes, un cambio que el agente revisor devolvió
aunque fuera una vez costó, de mediana, más o menos el doble ($8.00 frente a $4.19).

Decides el orden. Una etiqueta o un hito (un grupo de tareas con fecha) dice qué va primero, y el
motor lo cumple: la regla está escrita en su código.

Tomas las decisiones que solo puede tomar el dueño. En mi primer mes, en 1461 ejecuciones
principales de agentes, hubo cuatro decisiones de verdad. Respondí tres en menos de seis horas, y
una sigue abierta, lo que dice algo de mí más que del sistema.

## ¿Mejora cada semana?

La mía, casi siempre. Mido cada semana con las tareas fusionadas por cada $100 de trabajo de agentes
a precios de lista. La cifra pasó de 10.1 en mis primeros tres días a 12.7 en la tercera semana, y
luego bajó un poco, a 12.6, en la cuarta. Una retrospectiva diaria, que es una ejecución más de un
agente, lee las ejecuciones del día, apunta lo que hizo perder tiempo (esperar pruebas, revisiones
rechazadas, tareas poco claras) y abre una corrección para lo peor. No puedo demostrar cuánto de la
mejora se debe a ella, porque estuvo activa desde el primer día, pero no trabajaría sin ella.

La tuya puede avanzar más rápido o más despacio. Tu código, tus tareas y tus pruebas no son los
míos, así que prometo el trabajo y los informes, nunca una cifra. La parte de costos está en
[Cuánto cuesta desarrollar software con agentes de IA](/es/blog/cuanto-cuesta-desarrollar-software-con-agentes-de-ia),
y la configuración técnica que hay detrás, en
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(en inglés).
