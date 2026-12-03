# Textos para canales: Claude Code sin supervisión en issues de GitHub, cómo lo monté

Hacker News y los subreddits en inglés no llegan a lectores hispanohablantes, así que para la
versión en español van en su lugar r/devsarg y r/programacion: r/devsarg es la comunidad de
desarrolladores en español más activa de Reddit, y r/programacion reúne a programadores de España y
de toda Latinoamérica.

## X

De 1461 ejecuciones del lead de Claude Code sin supervisión en mis issues de GitHub, 95 me
preguntaron algo. El montaje: una unidad systemd con plazo, el código elige el issue, y un agente
revisor y la CI en verde antes del merge.

https://<site>/es/blog/claude-code-sin-supervision?utm_source=x

## LinkedIn

La primera semana que dejé a Claude Code trabajar sin supervisión en mis issues de GitHub, le hice
89 commits al motor que lo rodea. 37 eran arreglos.

Lo que fallaba: la cola arrancaba el mismo elemento dos veces. Las reservas caducadas seguían
acaparando issues. Por un webhook que no llegó, un pull request en verde no se fusionaba. Las
ejecuciones llegaban al plazo antes de hacer el traspaso.

Cada fallo se convirtió en una regla en el código. Esa es toda la lección: un agente sin supervisión
necesita reglas aburridas en el código mucho más a menudo que un prompt mejor.

En total, en 26 días, hizo 1654 ejecuciones y se fusionaron 859 de sus pull requests. Escribí todo
el montaje: la unidad systemd, las etiquetas que deciden qué va después, el brief, el control del
revisor, el límite diario y si esto está permitido con una suscripción a Claude.

https://<site>/es/blog/claude-code-sin-supervision?utm_source=linkedin

## Reddit (en español)

Subreddits: r/devsarg, r/programacion

**Título:** Cómo ejecuto Claude Code sin supervisión en mis issues de GitHub: plazos con systemd,
issues elegidos por código y un agente revisor antes del merge

**Texto:**

Llevo 26 días con `claude -p` trabajando en mis propios issues de GitHub en una sola máquina: 1654
ejecuciones y 859 pull requests fusionados. Lo que hizo que funcionara, en resumen:

- Cada ejecución es una unidad transitoria `systemd-run --user` con `RuntimeMaxSec=10800`,
  `KillMode=control-group`, `MemoryMax=8G` y `TasksMax=4000`. Claude Code no tiene un tope de
  tiempo propio; su documentación remite a un supervisor de procesos, y systemd lo es.
- Claude Code arranca con un entorno vacío. En modo `-p`, una `ANTHROPIC_API_KEY` definida gana a
  tu suscripción, así que el entorno vacío evita que una key que se haya colado te acabe facturando.
- El código elige el siguiente issue por etiquetas (`p1-critical` primero, `manual` /
  `needs-decision` / `in-progress` nunca, `p4-low` solo dentro de un milestone) y solo encola issues
  que abrí yo.
- La ejecución termina con una respuesta según un JSON schema: `done`, `parked`, `waiting` o
  `blocked`. La lee el código.
- Un agente revisor aparte aprueba un commit concreto. La ejecución no fusiona: el código vuelve a
  leer el PR más tarde y solo lo fusiona si el head sigue siendo ese commit y todos los checks están
  en verde.
- Un hook `PostToolUse` imprime un archivo stop, y así se le pide a la ejecución que vaya cerrando
  15 minutos antes del plazo.

De 1461 ejecuciones del lead, la mediana duró 13.8 minutos y 95 (el 6.5 %) me hicieron una
pregunta. La primera semana se fue sobre todo en arreglar el bucle alrededor del agente: 37 de 89
commits eran arreglos.

El artículo completo, con la configuración real y las condiciones de Anthropic citadas:
https://<site>/es/blog/claude-code-sin-supervision?utm_source=reddit

## Telegram

Claude Code lleva 26 días trabajando de noche en mis issues de GitHub: 859 pull requests fusionados.

Lo gracioso: la primera semana le hice 89 commits al motor que lo rodea, y 37 eran arreglos. Una
cola que arrancaba el mismo elemento dos veces, reservas caducadas, ejecuciones que llegaban al
plazo antes de hacer el traspaso.

Escribí todo el montaje: la unidad systemd, las etiquetas, el control del revisor y lo que dicen las
condiciones de Anthropic sobre ejecutarlo con una suscripción:

https://<site>/es/blog/claude-code-sin-supervision?utm_source=telegram
