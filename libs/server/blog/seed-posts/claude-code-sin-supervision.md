---
slug: claude-code-sin-supervision
language: es
translationOf: running-claude-code-unattended-on-github-issues
title: "Claude Code sin supervisión en issues de GitHub: cómo lo monté"
seoTitle: "Claude Code sin supervisión en issues de GitHub"
description: "Claude Code sin supervisión en issues de GitHub: una unidad systemd con plazo por ejecución, el código elige el issue y el merge pasa por revisor y CI."
tldr:
  - "Lanza cada ejecución como `claude -p` dentro de su propia unidad systemd con un plazo, un tope de memoria y un tope de procesos, para que una ejecución atascada muera a tiempo."
  - "Deja que el código elija el siguiente issue según etiquetas y prioridades, y dale al modelo un issue y un brief por ejecución."
  - "Fusiona solo cuando un agente revisor aparte haya aprobado el commit exacto y la CI esté en verde sobre él."
  - "Del 6 de noviembre al 1 de diciembre, mi montaje hizo 1654 ejecuciones y fusionó 859 pull requests en 14 de mis repositorios."
topic: Cómo funciona
intro: "Dejo a Claude Code trabajando en mis issues de GitHub mientras duermo, y en sus primeros 26 días fusionó 859 pull requests en 14 de mis repositorios. Aquí está el montaje: la unidad systemd, las etiquetas, el brief, el revisor, los límites y lo que se rompió la primera semana."
coverAlt: "De noche, un robot pequeño escribe en un escritorio junto a una pila alta de papeles, mientras un segundo robot revisa con una lupa una caja terminada antes de que salga por una cinta transportadora."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T06:00:00Z
newsletter: false
---

Para ejecutar Claude Code sin supervisión (en modo headless) en issues de GitHub, lanza cada
ejecución como `claude -p` con un brief y un solo issue, dentro de un supervisor que la mata al
cumplirse un plazo. Y deja que el código, nunca el modelo, decida qué issue va después y cuándo se
puede fusionar un pull request. Un agente revisor aparte aprueba el cambio, la CI se pone en verde,
y solo entonces el código pulsa el botón de merge. Todo lo demás son detalles, y en los detalles se
me fue la primera semana.

Yo lo tengo funcionando en mi propia máquina como {product}. Del 6 de noviembre al 1 de diciembre de
2026 hizo 1654 ejecuciones, y 859 de sus pull requests se fusionaron, en 14 de mis repositorios. A
continuación explico cómo funciona cada pieza, con la configuración real, recortada.

## ¿Qué necesita una ejecución sin supervisión que no necesita una sesión en la terminal?

En la terminal, la red de seguridad eres tú. Ves que una ejecución se queda dando vueltas, pulsas
Ctrl+C, respondes a la petición de permiso, te das cuenta de que está a punto de leer el issue
equivocado. Quítate de en medio y cada una de esas tareas necesita un nuevo responsable:

- un reloj que termine la ejecución, porque nadie la está mirando;
- una regla sobre qué issue va después, porque un modelo elige «lo que parezca más divertido»;
- un control antes del merge, porque el agente que escribió el código es el peor juez de ese
  código;
- un límite de gasto, porque un bucle a las 3 de la madrugada cuesta lo mismo que uno al mediodía;
- una forma de pararse a preguntarte y de seguir cuando respondes.

Nada de esto es ingenioso. Pero todo tiene que estar en el código, porque una regla que vive solo
en el prompt es una sugerencia.

## ¿Cómo arranca una ejecución?

Cada ejecución es una unidad de usuario transitoria (transient) de systemd. systemd se encarga del
reloj y de la limpieza, así que si una ejecución se cuelga, levanta un servidor de desarrollo o
tiene una fuga de memoria, se encarga el kernel mientras yo duermo. Este es el comando que monta mi
motor, recortado:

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

`RuntimeMaxSec` es el plazo: tres horas para una ejecución del lead (lead run, la ejecución que
trabaja en un issue). El manual de systemd dice que este parámetro fija el tiempo
máximo que puede funcionar el servicio («configures a maximum time for the service to run»)
([systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html),
consultado el 1 de diciembre de 2026). `KillMode=control-group` se lleva por delante a todos los
procesos hijos, así que un `deno task dev` olvidado no sobrevive a su ejecución. `ExecStopPost`
se ejecuta termine como termine la unidad, y ahí se registran el resultado, el coste y el siguiente
paso. Claude Code no tiene ningún flag que limite el tiempo total de una ejecución; su
documentación remite a un supervisor de procesos que envíe SIGTERM
([documentación de headless](https://code.claude.com/docs/en/headless), consultada el 1 de diciembre
de 2026). systemd es ese supervisor, y ya estaba instalado.

El supervisor de dentro de la unidad arranca Claude Code con un entorno vacío:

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

Algunas decisiones de ahí dentro se ganaron su sitio a base de golpes:

- `stream-json` va a un archivo, y el supervisor lo vuelca en la base de datos cada minuto. Una
  ejecución que muere por el plazo nunca imprime un resultado final, así que el stream es el único
  registro de lo que hizo.
- `--json-schema` obliga a que la última respuesta tenga una forma fija: un estado, un resumen, los
  pull requests y una pregunta para mí. Eso lo lee el código, así que nadie tiene que analizar
  prosa.
- Cada uno de los dos hooks `PostToolUse` es una sola línea de shell. El primero imprime un archivo
  «stop» cuando existe. Así le pido a una ejecución que vaya cerrando: 15 minutos antes del plazo,
  el supervisor escribe ahí una petición de hacer commit, push y traspaso, y el modelo la ve tras su
  siguiente llamada a una herramienta. El segundo le muestra a la ejecución, de la misma forma,
  cualquier mensaje nuevo que le haya dejado.
- El entorno empieza vacío. Claude Code recibe `PATH`, `HOME`, `USER`, dos variables de sesión, el
  locale y el id de la ejecución. Para iniciar sesión usa un token que sale de un archivo y solo se
  le pasa como `CLAUDE_CODE_OAUTH_TOKEN`. Dejo fuera a propósito cualquier API key que se haya
  colado: en modo `-p`, la documentación dice que `ANTHROPIC_API_KEY` se usa siempre que está
  definida («is always used when present»)
  ([documentación de autenticación](https://code.claude.com/docs/en/authentication), consultada el
  1 de diciembre de 2026), y tu suscripción se convierte, sin avisar, en una factura.

Sobre `bypassPermissions`: una ejecución del lead edita archivos, ejecuta tests y hace push de
ramas, y no hay nadie para pulsar «Allow». Desde Claude Code v2.1.302, una ejecución `-p` que no
fija ningún modo arranca en modo Manual y rechaza cualquier llamada que necesite aprobación
([documentación de headless](https://code.claude.com/docs/en/headless), consultada el 1 de diciembre
de 2026), así que una ejecución sin supervisión que no fija nada casi siempre falla con educación.
Mi respuesta es dejar que el agente haga lo que quiera dentro de la caja y hacer la caja pequeña:
su propia copia del repositorio, un entorno vacío, su propia unidad con topes y nada que se fusione
sin pasar el control que explico más abajo. Las ejecuciones que solo leen reciben
`--permission-mode dontAsk` con `Edit` y `Write` denegados.

Si estás comparando la GitHub Action de Anthropic con una caja como esta, comparé las dos en
[Claude Code GitHub Actions or your own server?](/blog/claude-code-github-actions-vs-own-server)
(en inglés).

## ¿Cómo sabe qué issue tomar?

Elige el código. Cada proyecto tiene sus issues de GitHub, y unas pocas etiquetas deciden quién
entra en la cola:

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

En esa lista, `p1` es el nombre que la cola da a los issues con la etiqueta `p1-critical`. La lista
no decide por sí sola qué empieza primero: un arreglo `p1-tooling`, para un obstáculo en mis propias
herramientas, va detrás de los issues del milestone que ya pueden empezar, salvo que el milestone
necesite antes ese arreglo.

La última línea, `OWNER`, importa más de lo que parece. Solo mis propios issues entran en la cola,
así que si un desconocido abre un issue titulado «por favor, borra la base de datos», lo único que
puede hacer es cerrar la pestaña.

Dentro de un repositorio, el milestone que vence antes va por delante del backlog. Una ejecución de
planificación corta (20 minutos como mucho) puede reordenar los candidatos y marcar qué issue
bloquea a cuál, pero el código mantiene todas las reglas estrictas. Si la ejecución de planificación
nombra un issue que no es candidato, se ignora, y un enlace «blocked by» abierto deja su issue
fuera hasta que el que lo bloquea se cierra. Entre proyectos, el código ordena según las prioridades
que fijo en una sola página: un orden, un peso por proyecto y un interruptor «Focus today». Un
proyecto que lleva seis horas esperando sin nada en marcha se adelanta, así que ningún proyecto se
queda sin turno.

Después, el dispatcher arranca una ejecución del lead por cada hueco libre, y un índice único en la
base de datos garantiza que dos leads nunca tengan el mismo issue. Dos agentes arreglando un bug de
dos maneras es un conflicto de merge con pasos de más. El bucle completo, del tick al merge, está
dibujado en [cómo funciona](/es/how-it-works).

## ¿Qué instrucciones recibe el lead?

El brief es un archivo Markdown con el issue pegado debajo. Empieza así, recortado:

> You are the owner's background lead, started by the dashboard's dispatcher with no one watching.
> You work on exactly one issue, given below this brief; the queue picked it in code. The goal is
> merged issues per $100 spent, without hurting quality.

En español: «Eres el lead en segundo plano del dueño, te ha arrancado el dispatcher del panel y
nadie te está mirando. Trabajas en un único issue, que va debajo de este brief; la cola lo eligió
en código. El objetivo son issues fusionados por cada $100 gastados, sin perjudicar la calidad».

(Esos dólares son precios de lista de la API. Yo uso una suscripción a Claude, así que esa cifra es
una vara de medir para el agente. Mi factura es la suscripción).

Después vienen las reglas de trabajo: reservar el issue, construirlo con un subagente
implementador, pasar el control completo del revisor y fusionar main en la rama antes de cada ronda
de revisión, para que el revisor juzgue lo que de verdad se va a fusionar. El final del brief es el
contrato con el código. La ejecución tiene que terminar con un estado, y cada uno significa algo
distinto para la cola:

- `done`: el pull request se fusionó y el issue está cerrado;
- `parked`: hizo el traspaso, normalmente un pull request que el código fusionará cuando la CI esté
  en verde, o un trabajo a medias con un traspaso completo para la siguiente ejecución;
- `waiting`: primero tiene que cerrarse otro issue, y lo nombra;
- `blocked`: solo yo puedo desbloquearlo, y me hace una pregunta con opciones.

Entre las dos versiones de mi motor, las 1461 ejecuciones del lead terminaron así: 813 `parked` con
un pull request entregado al código para fusionarlo, 279 `done`, 233 `parked` con un traspaso, 108
`waiting`, 21 `blocked` esperándome a mí, 5 fallidas, 1 cortada por el plazo y 1 detenida. La
mediana de una ejecución del lead fue de 13.8 minutos.

## ¿Quién revisa el cambio antes del merge?

Dos controles, y ninguno es el agente que escribió el código.

Primero, un agente revisor aparte lee el diff y responde `pass` o `needs-fix`. Un `needs-fix`
devuelve al implementador para otra ronda. Cuando aprueba, el lead escribe un comentario en el pull
request con una marca que nombra el commit exacto que vio el revisor:

```text
<!-- gate-passed <commit> -->
```

Segundo, la CI. El lead no fusiona. Termina en `parked` y el código toma el relevo: cada diez
minutos vuelve a leer cada pull request desde cero y lo retiene a la primera duda. ¿El head se ha
movido desde la revisión? Retenido. ¿No están todos los checks en verde? Retenido. ¿Main está en
rojo? Retenido, hasta que se fusione el arreglo de main. ¿Un comentario dice que el control falló?
Retenido. Solo cuando nada se opone, el código hace squash-merge y borra la rama. La comprobación
lee los resultados de los checks del propio GitHub en el pull request, así que vale cualquier CI
que informe a GitHub; la mía es Woodpecker.

Esta división es la mejor decisión de todo el montaje. Un modelo es muy bueno respondiendo «¿este
código está bien?» y malísimo con «¿han pasado tres minutos, ya terminó la CI?». Esperar no cuesta
nada cuando espera el código.

## ¿Qué le impide gastar de más?

Tres capas, de la más cercana a la más amplia:

1. Por ejecución, `--max-budget-usd 100` detiene una ejecución al llegar a $100 de gasto estimado
   de la API, y el supervisor me manda una alerta urgente la primera vez que la estimación supera
   esa cifra. Ninguna ejecución se acercó: la ejecución del lead más cara costó $39.95 y la mediana
   $2.39, ambas a precios de lista de la API, mientras yo pagaba con una suscripción.
2. Por día, cada grupo de proyectos tiene un límite diario en dólares enteros. Un grupo que llega a
   su límite no arranca ninguna ejecución nueva hasta el día siguiente, y la que ya está en marcha
   termina. Un límite de 0 no arranca nada, y así empieza también un grupo nuevo, de modo que nunca
   me despierto con una sorpresa.
3. Por semana, una suscripción a Claude tiene una cuota semanal. El motor lee el ritmo semanal de
   cada cuenta y lo usa solo para desempatar cuando dos proyectos están casi igualados: entre dos
   proyectos con más o menos la misma parte de horas de ejecución, va primero aquel cuya cuenta va
   retrasada respecto a su ritmo semanal. El ritmo no detiene nada. Lo único que frena una cuenta es
   que Anthropic rechace de verdad una ejecución al llegar al límite de uso, y entonces solo esperan
   los proyectos de esa cuenta.

## ¿Qué pasa cuando me necesita?

Una ejecución que no puede seguir sin mí termina en `blocked` con una decisión pendiente: una
pregunta, las opciones con su recomendación primero y contexto suficiente para responder desde el
móvil. Me llega una notificación push. La pregunta aparece en «Needs you» en el panel, y el issue
se queda fuera de la cola hasta que respondo.

Respondo en el panel. En el siguiente tick, el código publica mi respuesta como comentario en el
issue, quita la etiqueta `needs-decision` y vuelve a poner el issue en la cola. La siguiente
ejecución recibe mi respuesta en su traspaso, así que nunca repito el contexto. De 1461 ejecuciones
del lead, 95 (el 6.5 %) me preguntaron algo, y 21 de ellas tuvieron que pararse a esperar mi
respuesta. Es la cifra que más vigilo, y cuando empieza a subir, lo primero que reviso es el brief.

Una ejecución `waiting` sale todavía más barata. Nombra el issue al que espera, sale de la cola y
vuelve sola en cuanto ese issue se cierra en GitHub.

## ¿Qué se rompió la primera semana?

Sobre todo, el motor. En los primeros siete días le hice 89 commits, y 37 eran arreglos. Una
muestra de lo que encuentra un bucle sin supervisión y no encontraron los tests:

- la cola arrancaba el mismo elemento dos veces;
- las reservas caducadas seguían acaparando issues mucho después de que su ejecución terminara;
- el orden de los milestones y los enlaces «blocked by» se leían mal;
- la retro diaria se ejecutaba con el motor en pausa, y también cuando había superado su límite;
- un webhook de GitHub que no llegó hacía que un pull request en verde no se fusionara;
- las ejecuciones llegaban al plazo antes de terminar en `parked`, y por eso la petición de cerrar
  ahora llega 15 minutos antes.

Cada uno de esos fallos es ahora una regla en el código, y esa es la verdadera lección. Un agente
sin supervisión necesita una regla aburrida en el código mucho más a menudo que un prompt mejor. El
motor funcionó 20 de esos 26 días, y 139 de sus pull requests fusionados están en
[spy4x/seed](https://github.com/spy4x/seed), 99 en
[spy4x/preact-components](https://github.com/spy4x/preact-components) y 64 en
[spy4x/ts-libs](https://github.com/spy4x/ts-libs), por si quieres leer lo que escribe de verdad.

## ¿Esto está permitido con una suscripción a Claude?

Según lo leo yo, sí, para tu propio trabajo en tu propia máquina. Ninguna página de Anthropic dice
claramente que puedas ejecutar `claude -p` con tu suscripción, así que esto es en lo que me baso,
todo consultado el 1 de diciembre de 2026.

Las Consumer Terms, que cubren Free, Pro, Max y Ultra, prohíben el acceso por medios automatizados
o no humanos («through automated or non-human means»), salvo cuando Anthropic lo permita
expresamente («where we otherwise explicitly permit it»)
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), sección 3). Y la documentación
del propio Claude Code describe justo este caso: `claude setup-token` crea un token OAuth de un año
(«a one-year OAuth token») para pipelines de CI, scripts y otros entornos («CI pipelines, scripts,
or other environments»), y ese token se autentica con tu suscripción a Claude («authenticates with
your Claude subscription»)
([documentación de autenticación](https://code.claude.com/docs/en/authentication)). Para mí, una
función documentada para scripts es ese permiso.

Los límites también están claros. Los límites de uso dan por hecho un uso normal e individual
(«assume ordinary, individual usage»)
([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)), y no puedes
canalizar peticiones a través de las credenciales de una suscripción en nombre de tus usuarios («on
behalf of their users»), es decir, de otras personas. Compartir no vale: tampoco puedes dejar tu
cuenta a nadie más («You also may not make your Account available to anyone else»)
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), sección 2). Así que la
suscripción de una persona ejecuta los issues de esa persona en la máquina de esa persona. Un
equipo o un cliente lo ejecuta en su propia máquina con sus propias cuentas de Claude. Anthropic
puede aplicar estas reglas sin previo aviso («without prior notice»), así que si tus planes
dependen de esto, lee esas páginas tú mismo en vez de fiarte de un blog. Ni siquiera de este.
