# Textos para canales: Qué hacen los agentes de IA sin supervisión

Hacker News se lee en inglés, así que la versión en español lo cambia por Menéame. Reddit se queda,
pero en subreddits que hablan español.

## X

1366 de 1461 ejecuciones de Claude Code sin supervisión (el 93.5 %) terminaron sin preguntarme nada.
Qué entregaron los agentes solos, cada cuánto el agente revisor devolvió el trabajo y qué siguió
esperando a una persona:

https://<site>/es/blog/agentes-de-ia-sin-supervision?utm_source=x

## LinkedIn

Durante 26 días, agentes de IA para programar trabajaron en mi software sin que yo los vigilara.
El 93.5 % de sus ejecuciones no me preguntó nada.

Lo que entregaron solos: 859 cambios fusionados, en 754 de las 856 tareas que tomaron.

Lo que siguió necesitándome:

- cosas que solo puede hacer el dueño, como una cuenta en otro servicio o un ajuste secreto (85
  veces);
- decisiones que no se pueden deshacer, como cambiar datos reales de clientes (4 veces);
- decidir qué construir. Los agentes escriben muchas de las tareas, pero las funciones que se
  construyen las elijo yo.

La parte más lenta del sistema fui yo. 64 de esas peticiones que solo podía atender el dueño
siguen abiertas.

Todas las cifras, incluida la que no puedo medir:

https://<site>/es/blog/agentes-de-ia-sin-supervision?utm_source=linkedin

## Reddit

Subreddits: r/programacion, r/devsarg, r/taquerosprogramadores

**Título:** Dejé que Claude Code fusionara su propio trabajo durante 26 días. El 93.5 % de las
ejecuciones no me preguntó nada. Esto es lo que sí necesitó de mí.

**Texto:**

Configuración: cada ejecución toma un issue de GitHub y escribe el cambio, un agente revisor aparte
tiene que aprobarlo, y solo se fusiona cuando todas las comprobaciones y la rama principal están en
verde. Del 6 de noviembre al 1 de diciembre de 2026.

- 1461 ejecuciones, 1366 (el 93.5 %) terminaron sin ninguna pregunta.
- 859 pull requests fusionados, en 754 de 856 issues trabajados.
- Veredictos del revisor: el 56.8 % de los PR fusionados pasó en la primera revisión; 244
  necesitaron una ronda más, 87 dos, 40 tres o más.
- Después de fusionar: 1 reversión en todo el periodo en todos mis repositorios, y no de un PR de
  los agentes. Main pasó de verde a rojo 38 veces después de una fusión.
- 54 fusiones de mis agentes dejaron main en rojo, 21 de ellas el 13 de noviembre.
  Desde el 18 de noviembre, una regla retiene cada fusión mientras main está en rojo.

Lo que siguió yendo a una persona: 85 peticiones de «esto solo lo puede hacer el dueño» (cuentas,
secretos, pagos), 4 decisiones que no se pueden deshacer y 1 posible inyección de instrucciones
(texto que intentaba dar órdenes al agente) en la que el agente se detuvo en vez de obedecer.

Lo que no puedo medir: los errores que pasaron el filtro del revisor y nadie ha encontrado todavía.
Solo registro reversiones y pruebas que fallan.

El artículo: https://<site>/es/blog/agentes-de-ia-sin-supervision?utm_source=reddit

## Menéame

**Título:** Qué hicieron solos unos agentes de IA para programar en 26 días, y qué siguió
necesitando a una persona

**Entradilla:** El 93.5 % de 1461 ejecuciones sin supervisión terminó sin preguntar nada. El resto
pidió accesos, pagos y cuatro decisiones de verdad, y una vez el agente se negó a obedecer un texto
que intentaba darle órdenes.

https://<site>/es/blog/agentes-de-ia-sin-supervision?utm_source=meneame

## Telegram

26 días de agentes de IA para programar trabajando sin que yo mirara: el 93.5 % de las ejecuciones
no me preguntó nada.

El resto pidió cosas que solo puedo hacer yo (cuentas, secretos, pagos), 4 decisiones de verdad, y
una vez un agente se detuvo porque un texto intentaba darle órdenes. Esa me gustó.

La parte más lenta del sistema, como siempre, soy yo.

https://<site>/es/blog/agentes-de-ia-sin-supervision?utm_source=telegram
