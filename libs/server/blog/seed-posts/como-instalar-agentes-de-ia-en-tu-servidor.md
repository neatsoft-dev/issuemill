---
slug: como-instalar-agentes-de-ia-en-tu-servidor
language: es
translationOf: ai-coding-agents-on-your-servers-day-by-day
title: "Cómo instalar agentes de IA para programar en tus propios servidores, día a día"
seoTitle: "Cómo instalar agentes de IA en los servidores de tu empresa"
description: "Instalar agentes de IA en tus servidores lleva unos cinco días: una máquina, tus cuentas de Claude, hasta cinco repositorios, límites y un revisor."
tldr:
  - "La instalación lleva unos cinco días de pasos sencillos: una máquina, tus propias cuentas de Claude, hasta cinco repositorios, etiquetas, límites que empiezan en $0 y un agente revisor."
  - Cada ejecución tiene un plazo de 3 horas y un techo de 8 GB de memoria. En 1461 de mis ejecuciones sobre una tarea, el plazo tuvo que detener una.
  - Tu sesión de Claude se queda en tu máquina y sigue siendo tuya, porque los términos de Anthropic prohíben compartir una cuenta.
  - La primera semana la revisamos juntos, porque mi propia primera semana fue casi todo correcciones.
topic: Para fundadores
intro: "Instalar agentes de IA para programar en tus propios servidores lleva unos cinco días de trabajo sencillo: una máquina, tus cuentas de Claude, tus repositorios, límites y un revisor. Después revisamos juntos la primera semana de trabajo real. Aquí está cada día, con las cifras de mi propia máquina."
coverAlt: "Un robot pequeño mete una caja de mudanza en un armario de servidores abierto, como quien se muda a una casa nueva, mientras una persona sujeta la puerta del armario y encima hay una planta en una maceta."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T20:00:00Z
newsletter: false
---

Para instalar agentes de IA en los servidores de tu empresa necesitas una máquina Linux que
controles, tus propias suscripciones a Claude con la sesión iniciada en ella, los repositorios (el
código de cada proyecto) que los agentes pueden tocar, reglas sobre qué issues de GitHub (notas con
tareas) toman, un límite de gasto que empieza en cero y un segundo agente que revisa cada cambio
antes de que entre. Hecho con cuidado, lleva unos cinco días, y después revisamos juntos la primera
semana de trabajo real. Abajo cuento cómo lo planifico cuando instalo {product} para un cliente, día
a día.

{product} es lo que uso para mi propio trabajo: arranca Claude Code, el agente de programación de
Anthropic, sobre mis issues de GitHub mientras yo hago otra cosa. Del 6 de noviembre al 1 de
diciembre de 2026 hizo 1654 ejecuciones, y 859 de sus pull requests se fusionaron. Un pull request
es una propuesta de cambio al código, que se revisa antes de pasar a formar parte del producto.

## ¿Qué necesitas antes del primer día?

Ningún conocimiento técnico. Tres cosas:

- **Una máquina.** Con Linux, alquilada o debajo de una mesa. Una ejecución de un agente puede usar
  los 8 GB de memoria que le permito. El registro de mi sistema guarda el uso de memoria de 1661
  procesos de agentes, incluidas las ejecuciones de planificación, y 245 de ellos usaron los 8 GB.
  Así que un servidor pequeño en la nube de 8 GB da para una ejecución a la vez y poco más. Un
  servidor físico entero para ti es la opción cómoda: el AX42 de Hetzner tiene 64 GB por 99 euros
  al mes más un pago único de 49 euros
  ([Hetzner](https://www.hetzner.com/dedicated-rootserver/matrix-ax/), consultado el 1 de diciembre
  de 2026).
- **Suscripciones a Claude a nombre de tu empresa.** Max cuesta $100 al mes y Ultra $200 (dólares
  estadounidenses, como todos los precios de este texto)
  ([claude.com/pricing](https://claude.com/pricing), consultado el 1 de diciembre de 2026). Cuál
  necesitas depende de cuánto uses los agentes, así que empezamos poco a poco y vamos viendo.
- **Una lista de repositorios**, hasta cinco. Un repositorio es el código de un proyecto con todo su
  historial.

## Día 1: la máquina, y ¿de quién es la sesión de Claude?

Instalo {product} y Claude Code en tu máquina. Después tú inicias sesión en Claude, en esa máquina.
Yo nunca recibo una copia de tu sesión, y esta nunca se usa en mis servidores.

Eso es una regla de Anthropic, no un gusto mío. Los Consumer Terms de Anthropic dicen «You also may
not make your Account available to anyone else»
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), sección 2, consultado el 1 de
diciembre de 2026), es decir, no puedes dejar que nadie más use tu cuenta. Las reglas propias de
Claude Code prohíben enviar solicitudes a través de una suscripción «on behalf of their users», en
nombre de sus usuarios
([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), consultado el 1 de
diciembre de 2026). Así que tu suscripción ejecuta tu trabajo en tu máquina, y yo me encargo de
instalarlo.

Luego cada ejecución recibe sus límites. En Linux, systemd es la parte del sistema que arranca los
programas y puede ponerle límites a cada uno. Cada ejecución de un agente arranca dentro de sus
propios límites:

- se detiene a las 3 horas, haga lo que haga;
- puede usar como mucho 8 GB de memoria;
- puede arrancar como mucho 4000 procesos (un proceso es un programa en marcha).

En 1461 ejecuciones que trabajaron sobre una tarea, el plazo de 3 horas tuvo que detener
exactamente una. Esa ejecución no estaba colgada. Estaba ocupada: un agente hizo 745 acciones
distintas sobre una sola tarea, como ejecutar un comando o leer un archivo, y nunca decidió que
había terminado. Ninguna ejecución llegó al límite de procesos, y a ninguna la mataron por memoria.
Un límite que nadie toca se gana su sitio igual, la única noche que hace falta.

## Día 2: ¿qué tareas pueden tomar los agentes?

Un issue de GitHub es una nota que dice qué debería cambiar. Los agentes toman issues, así que los
issues deciden en qué trabajan.

Las etiquetas son marcas que se ponen en un issue, y {product} las lee. `p1-critical` va primero,
luego el milestone que vence antes (un grupo de issues con fecha) y después `p1-tooling`. `manual`
aparta un issue de los agentes hasta que una persona quita la etiqueta, y `needs-decision`, hasta
que respondes. Hoy el motor solo toma issues abiertos desde mi propia cuenta de GitHub, así que un
desconocido que escriba «por favor, borra la base de datos» en un repositorio público no consigue
nada. En tu instalación, lo cambio a tu cuenta antes de la primera ejecución.

Ese día conectamos tus repositorios, añadimos las etiquetas y elegimos por dónde empezar. Yo empiezo
donde un cambio malo cuesta menos: herramientas internas, las páginas de administración, las
pruebas. Los pagos y los datos de clientes esperan.

## Día 3: ¿cuánto puede gastar?

Tres límites, del más pequeño al más amplio:

1. **Por ejecución.** Una ejecución se detiene a los $100. Mi ejecución más cara hasta ahora llegó a
   $39.95. Son precios de lista de la API, es decir, lo que costaría el mismo trabajo si pagaras a
   Anthropic por cada trozo de texto que el agente lee y escribe. Yo pagué con una suscripción.
2. **Por día.** Cada grupo de proyectos tiene un límite diario en dólares, y un grupo nuevo empieza
   en $0. No se ejecuta nada hasta que lo subes, así que nadie se despierta con una sorpresa.
3. **Por semana.** Cada suscripción a Claude tiene una cuota semanal, el límite de uso de Anthropic.
   Cuando una cuenta llega a ella, Anthropic rechaza nuevas ejecuciones y los proyectos de esa
   cuenta esperan hasta que se renueva.

El límite semanal lo aprendí por las malas. Una regla mía de los primeros días lo pausaba todo al
90 % de la cuota, y del 20 al 24 de noviembre mi máquina estuvo parada unos 4.7 días. Esa pausa ya
no existe. Ahora la única parada que pongo yo es el límite en dólares que eliges tú. Lo que cuesta
un cambio fusionado tiene su propio artículo:
[cuánto cuesta desarrollar software con agentes de IA](/es/blog/cuanto-cuesta-desarrollar-software-con-agentes-de-ia).

Si tus pruebas automáticas (la integración continua, o CI) se ejecutan en la misma máquina,
{product} también espera cuando la máquina está ocupada: cuando hay más de 4 trabajos de pruebas en
cola o el procesador está muy cargado. Desde el 18 de noviembre, la mía retuvo nuevas ejecuciones
500 veces por pruebas en cola y 111 por carga.

## Día 4: ¿quién revisa el trabajo antes de que entre?

Otro agente, y después tus pruebas.

Un agente revisor aparte lee cada cambio y responde «pass» (aprobado) o «needs fix» (necesita
corrección). Ese día escribimos las reglas de tu equipo en un archivo que leen los agentes: cómo
se hacen las pruebas, qué no deben tocar nunca, cómo es un buen cambio. El revisor exige esas reglas
a cada cambio.

Después, un cambio se fusiona (se incorpora al código) solo cuando se cumplen tres cosas: el revisor
aprobó esa versión exacta, GitHub muestra todas las comprobaciones en verde y la versión principal
de tu código, main, también está en verde. Esa última regla salió de un error mío. 54 cambios de mis
agentes se fusionaron y dejaron main con pruebas que fallan, 21 de ellos solo el 13 de noviembre.
Desde el 18 de noviembre, esta regla retiene cada fusión mientras main no está en verde.

## Día 5: ¿cómo son las primeras ejecuciones de verdad?

Escribes de cinco a diez issues pequeños, del tipo que le darías a un desarrollador nuevo en su
primer día. Los vemos pasar juntos en las pantallas: qué se está ejecutando, cuánto costó cada
ejecución, qué cambio se fusionó. Cuando un agente te necesita, su pregunta llega a un solo lugar,
llamado «Te necesita», y tu teléfono recibe un aviso.

## Días 6 a 12: ¿por qué revisar juntos la primera semana?

Porque en la primera semana sale a la luz lo que nadie dejó por escrito. La mía se me fue casi
entera en arreglar mi propia configuración: 89 cambios al motor (el programa que reparte los issues
entre los agentes y revisa su trabajo) en siete días, 37 de ellos correcciones. Un ejemplo: un
mensaje de GitHub que se perdió hizo que un cambio terminado y en verde se quedara ahí, sin
fusionar.

En tu primera semana saldrán tus propias versiones. Una prueba que solo pasa en la máquina de un
desarrollador. Una etiqueta que nadie usa. Un issue escrito para alguien que conoce la historia
previa. Leemos cada cambio fusionado y cada pregunta, y ajustamos las reglas sobre la marcha.
Después de esa semana tienes 30 días de ayuda por correo.

## ¿Cuánto cuesta la instalación?

$1500, precio fijo, por todo lo anterior: instalado en tu máquina con tus suscripciones, hasta cinco
repositorios, etiquetas, límites y reglas del revisor ajustados, la primera semana revisada juntos y
30 días de correo. Los primeros cinco clientes pagan $900. Aceptan que haya detalles sin pulir y me
cuentan qué falló, porque hasta ahora solo ha funcionado en mi propia máquina.

También puedes hacer cada paso tú mismo. {product} es gratis y de código abierto bajo la licencia
AGPL-3.0 (puedes usarlo y modificarlo, y los cambios que compartas siguen siendo abiertos), con
todas las funciones, cuando se abra el código fuente. Si prefieres que yo lo siga gestionando
después de la primera semana, eso es el servicio gestionado, y
[cómo funciona semana a semana](/es/blog/desarrollo-con-agentes-de-ia-llave-en-mano) tiene su propio
artículo. Si quieres la instalación, [háblame de tus repositorios](/es/contact).

La versión técnica de todo esto, con la configuración real, está en
[running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(en inglés). Es más larga, y tiene más systemd del que nadie pidió.
