---
slug: crear-software-con-ia-sin-saber-programar
language: es
translationOf: non-technical-founder-ai-agents
title: "¿Puedes crear tu producto con agentes de IA sin saber programar?"
seoTitle: "¿Se puede crear software con IA sin saber programar?"
description: "Sí, puedes crear software con IA sin saber programar, si alguien técnico pone los límites y tú decides qué construir. Mis agentes me preguntaron 89 cosas."
tldr:
  - Sí, un fundador que no sabe programar puede crear software con agentes de IA, si alguien técnico pone los límites una vez.
  - Tu parte es decidir qué construir, escribirlo con claridad y responder cuando los agentes preguntan.
  - En 26 días, mis agentes me pidieron 85 cosas que solo yo podía hacer y 4 decisiones de verdad.
  - Lo que no te puedes saltar es la primera semana, porque es cuando la configuración falla de formas que solo nota un desarrollador.
topic: Para fundadores
intro: "Sí, un fundador sin perfil técnico puede crear su producto con agentes de IA, con dos condiciones: alguien técnico pone los límites una vez, y tú haces la parte que solo puede hacer el dueño. Así fue esa parte para mí durante 26 días, con cifras reales."
coverAlt: "Una persona dibuja una casa sencilla en una hoja grande sobre un escritorio, mientras detrás unos robots pequeños construyen la casa de verdad con bloques, y un robot se da la vuelta sosteniendo dos puertas distintas para que la persona elija."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T22:00:00Z
newsletter: false
---

Sí, se puede crear software con agentes de IA sin saber programar, con dos condiciones. Alguien
técnico pone los límites una vez: plazos, topes de gasto, un revisor y una regla que dice cuándo
puede entrar un cambio. Y tú haces la parte que solo puede hacer el dueño: decidir qué construir,
escribirlo con claridad y responder cuando los agentes preguntan. Los agentes escriben, prueban y
revisan el código ellos mismos.

La segunda parte la conozco bien, porque en mi propia configuración el dueño soy yo. Del 6 de
noviembre al 1 de diciembre de 2026, Claude Code, el agente de programación de Anthropic, avanzó
por mi lista de tareas con {product}, la herramienta que construí para hacerlo funcionar. 859 de sus
cambios se incorporaron a mis productos, y me pidió 85 cosas que solo yo podía hacer y 4 decisiones
de verdad.

Antes, una advertencia. Yo soy desarrollador, así que estas cifras vienen de un dueño que sabe leer
el código. Más abajo digo dónde importó eso.

## ¿Qué hacen los agentes sin ti?

Casi todo lo que hay entre «esta es la tarea» y «ya está incorporada». Una ejecución lee una tarea,
escribe el código, ejecuta las pruebas y le pasa el cambio a un segundo agente que lo revisa. Cuando
el revisor dice «pass» (aprobado) y todas las pruebas automáticas están en verde, el cambio entra.
Nadie hace clic en nada.

De 1461 ejecuciones que trabajaron sobre una tarea, 1366 terminaron sin hacerme ni una pregunta. La
mayor parte de lo que hicieron solo lo vi después, en la lista de lo que se había incorporado.

## ¿Qué te queda a ti?

Tres trabajos.

### Decidir qué construir

Los agentes toman las tareas de issues de GitHub. Un issue es una nota breve en GitHub: qué debería
cambiar y cómo sabrás que está hecho. Los agentes también escriben muchos de mis issues, pero las
funciones que se construyen las decido yo.

Cómo escribes esas notas importa más que cualquier otra cosa que hagas. Una buena se lee como un
mensaje a un empleado nuevo: «En la página de la factura, el total ignora el descuento. Debería
restarlo. Está hecho cuando una factura con un 10 % de descuento muestra el total correcto». Una
mala dice «las facturas están raras».

Mis propias cifras lo confirman. Las correcciones pequeñas y claras a mis herramientas se
incorporaron sin una sola pregunta 134 veces de 143. En las funciones más grandes y planificadas
hubo más preguntas, y 193 de 224 se incorporaron sin ninguna.

### Hacer lo que solo puede hacer el dueño

Algunos pasos te necesitan porque los agentes no deberían tener las llaves. Crear una cuenta en
otro servicio. Pagarla. Poner una contraseña o un ajuste secreto donde el software pueda leerlo. Un
agente que necesita algo así se detiene, dice exactamente qué necesita y espera.

En 26 días recibí 85 de estas peticiones. No guardé registro de qué trataba cada una, así que no
puedo desglosarlas por tipo.

Lo que sí te puedo decir es que el lento era yo. De las que he respondido, la mitad esperó 9.6 horas
o más. 64 siguen abiertas. Los agentes son pacientes. Simplemente pasan a otras tareas mientras la
tuya espera.

### Tomar las decisiones que no se pueden deshacer

Los agentes deciden las cosas pequeñas solos y apuntan por qué. Se detienen y preguntan antes de
cualquier cosa que no se arregle con un simple deshacer, como cambiar datos reales de clientes que
la tarea no mencionaba.

Eso pasó 4 veces. Respondí tres en 1.1, 4.8 y 5.8 horas. Son las preguntas que necesitan a un
dueño, y son raras.

## ¿Qué no te puedes saltar?

A alguien técnico, al menos al principio.

Mi propia primera semana se me fue casi entera en arreglar la configuración que rodea a los agentes:
89 cambios en siete días, 37 de ellos correcciones. Algunas tareas se empezaban dos veces. Un cambio
terminado se quedó sin incorporar porque se perdió un mensaje de GitHub. Esos problemas no se ven
desde fuera. Todo parece estar en marcha.

El peor me engañó hasta a mí, y eso que soy desarrollador. 54 cambios de mis agentes se incorporaron
y dejaron la versión principal del código con pruebas que fallan, 21 de ellos solo el 13 de
noviembre. Desde el 18 de noviembre, una regla retiene cada nuevo cambio mientras las pruebas
fallan. Desde fuera, parecía que el trabajo salía. Por debajo, el código sobre el que construye todo
el mundo se rompía una y otra vez.

Así que la configuración necesita a una persona capaz de ver eso. Después de la primera semana, yo
contaría con una revisión semanal de lo que se incorporó.

## ¿Cómo consigues a esa persona?

De tres formas, de la más barata a la más cara (precios en dólares estadounidenses):

- **Un desarrollador que ya conoces** lo instala. {product} es gratis y de código abierto bajo la
  licencia AGPL-3.0, con todas las funciones, cuando se abra el código fuente.
- **Lo instalo yo por ti**: $1500, precio fijo, en tu máquina con tus propias suscripciones a
  Claude, hasta cinco repositorios (un repositorio es el código de un proyecto), la primera semana
  revisada juntos y 30 días de ayuda por correo. Los primeros cinco clientes pagan $900.
- **Lo llevo yo por ti**, desde $2000 al mes: lo mantengo funcionando, respondo lo que preguntan los
  agentes, leo cada semana lo que se incorporó y te cuento en palabras sencillas qué pasó. Puedes
  cancelar cualquier mes.

La diferencia entre las dos últimas es, sobre todo, quién responde a los agentes a las 3 de la
mañana. Escribí más sobre esa elección en
[agentes de IA para programar: ¿hacerlo tú mismo o contratar a alguien?](/es/blog/agentes-de-ia-para-programar-tu-mismo-o-contratar).
Si quieres hablar de tu producto, [escríbeme](/es/contact).

## ¿Cuánto cuesta mantenerlo en marcha?

Dos facturas: una suscripción a Claude, $100 al mes por Max o $200 por Ultra
([claude.com/pricing](https://claude.com/pricing), consultado el 1 de diciembre de 2026), y una
máquina donde funcione. La suscripción tiene que ser tuya, en tu máquina. Los términos de Anthropic
dicen «You also may not make your Account available to anyone else»
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), sección 2, consultado el 1 de
diciembre de 2026), es decir, no puedes dejar que nadie más use tu cuenta.

Para que te hagas una idea del trabajo que recibes: un cambio incorporado costó, de mediana, $5.59 a
precios de lista de la API, que es lo que costaría el mismo trabajo pagado por uso en vez de por
suscripción. El desglose completo está en
[cuánto cuesta desarrollar software con agentes de IA](/es/blog/cuanto-cuesta-desarrollar-software-con-agentes-de-ia).

## ¿Qué vigilaría yo en tu lugar?

El número de preguntas por semana. Cuando sube, es que tus issues se han vuelto vagos. Cuando baja a
cero durante mucho tiempo, comprueba que los agentes sigan funcionando. El silencio es o una semana
muy buena o una máquina muy callada.
