---
slug: agentes-de-ia-para-programar-tu-mismo-o-contratar
language: es
translationOf: run-ai-coding-agents-yourself-or-hire-someone
title: "Agentes de IA para programar: ¿hacerlo tú mismo o contratar a alguien?"
seoTitle: "Agentes de IA para programar: ¿tú mismo o contratar?"
description: "Usa agentes de IA para programar tú mismo si alguien de tu lado disfruta manteniendo una máquina; si no, contrata a alguien. Tu cuenta de Claude es tuya."
tldr:
  - Usa los agentes de IA tú mismo si alguien de tu lado disfruta manteniendo una máquina en marcha y puede aguantar un primer mes movido.
  - Contrata a alguien si nadie lo disfruta, o si las horas de esa persona cuestan más que la tarifa.
  - "En los dos casos, los agentes trabajan en tu máquina con tu propia suscripción a Claude: los términos de Anthropic dejan cada cuenta en manos de su titular."
  - "Mi primer mes: 37 correcciones al motor en la primera semana, 4.7 días parado por la cuota semanal y una regla nueva tras un día en que 21 cambios dejaron el código principal con pruebas que fallan."
topic: Para fundadores
intro: "Usa los agentes de IA tú mismo si alguien de tu lado disfruta manteniendo una máquina y tiene un mes movido por delante; si nadie disfruta con ello, contrata a alguien. Aquí tienes una comparación justa, lo que me costó mi propio primer mes y por qué tu suscripción a Claude sigue siendo tuya en cualquier caso."
coverAlt: "Dos talleres iguales, cada uno con un robot pequeño trabajando en un banco: en el izquierdo, una persona tumbada bajo el banco arregla con una llave una tubería que gotea; en el derecho, una persona lee en un sillón mientras un robot ayudante con caja de herramientas arregla la misma fuga."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T13:00:00Z
newsletter: false
---

Usa los agentes de IA para programar tú mismo si alguien de tu lado, tú o un desarrollador, disfruta
manteniendo una máquina en marcha y puede aguantar un primer mes movido. Contrata a alguien que los
gestione si nadie lo disfruta, o si las horas de esa persona cuestan más que la tarifa. El software
es el mismo en los dos casos: {product} es gratis, y los agentes trabajan en tu máquina con tu
propia suscripción a Claude, porque los términos de Anthropic dejan cada suscripción en manos de su
titular.

Yo construyo {product} y vendo ayuda con él, así que léelo teniendo eso en cuenta. Voy a defender
primero la opción de hacerlo tú mismo, porque tiene buenos argumentos.

## ¿Por qué usar los agentes tú mismo?

No cuesta nada más que tu tiempo. {product} es gratis bajo la licencia AGPL-3.0, con todas las
funciones y nada reservado para un plan de pago, y podrás instalarlo tú mismo cuando se abra el
código fuente. Tu factura es tu suscripción a Claude y una máquina. A cuánto suma eso lo cuento en
[Cuánto cuesta desarrollar software con agentes de IA](/es/blog/cuanto-cuesta-desarrollar-software-con-agentes-de-ia).

Nadie se interpone entre tú y tu código. Los agentes trabajan en tu máquina, en tu GitHub, con tu
cuenta. Ves cada tarea que toman y cada cambio que hacen, en el momento en que lo hacen.

Aprendes cómo funciona. Los agentes de IA van a formar parte de cómo se hace software a partir de
ahora, y un equipo que los ha usado durante un mes sabe qué pedirles. Eso no me lo puedes comprar
en un informe semanal.

Si tienes un desarrollador que lee esta lista y se emociona, para aquí y deja que lo haga él.

## ¿Qué me costó de verdad hacerlo yo mismo?

Escribí el motor, el programa que reparte las tareas entre mis agentes y revisa su trabajo, así que
tenía todas las ventajas. Aun así, el primer mes tuvo baches.

### Una semana de correcciones

En la primera semana hice 89 cambios al motor que rodea a los agentes, y 37 eran correcciones. La
cola empezaba la misma tarea dos veces. Una tarea terminada seguía bloqueada como si un agente la
tuviera todavía. Un cambio que había pasado todas las comprobaciones se quedaba sin fusionar
(sin incorporarse al código) porque un mensaje de GitHub nunca llegó. Nada de eso depende de que
la IA sea lista o tonta. Es fontanería, y la fontanería necesita a alguien a quien le guste la
fontanería.

### Cuatro días y medio sin hacer nada

Una suscripción a Claude tiene una cuota semanal, un límite de uso que se renueva una vez por
semana. Mi motor estaba configurado para detenerse al 90 % de ella. El 20 de noviembre lo hizo, y
los agentes estuvieron parados unos 4.7 días hasta la renovación. Después, un límite diario de gasto
en cero los mantuvo apagados hasta el 27 de noviembre. No había nada roto. Solo estaba esperando,
con mucha educación, a que yo me diera cuenta.

### 54 fusiones que dejaron main en rojo

Cada uno de mis repositorios tiene una copia principal del código, llamada main, y las pruebas
automáticas se ejecutan sobre ella después de cada cambio. Cuando esas pruebas fallan, los
desarrolladores dicen que main está «en rojo». Mis agentes solo fusionaban un cambio cuando sus
propias pruebas pasaban, pero nada impedía la siguiente fusión mientras main estaba en rojo. 54
cambios de mis agentes se fusionaron y dejaron main en rojo, 21 de ellos solo el 13 de noviembre.
Desde el 18 de noviembre, una regla retiene cada fusión mientras main está en rojo, así que un
cambio malo ya no recibe otros veinte encima. Alguno todavía se cuela: la regla solo ve que main
está en rojo cuando terminan sus pruebas, y una fusión puede entrar mientras siguen ejecutándose.

Esa es la imagen honesta de hacerlo tú mismo: la herramienta funciona, y el primer mes te enseña en
qué se diferencia tu configuración de la mía.

## ¿Qué cambia si contratas a alguien?

Contratar cambia quién pasa ese mes, y nada más. Tu máquina, tu código, tu GitHub y tu suscripción a
Claude siguen siendo tuyos. Si dejas de pagarme, la instalación se queda en tu máquina y {product}
sigue siendo gratis.

Ofrezco dos niveles (todos los precios, en dólares estadounidenses):

- Instalación en tus servidores, $1500 una sola vez. Lo instalo en tu máquina con tu suscripción a
  Claude, conecto hasta cinco repositorios (un repositorio es el código de un proyecto y su
  historial), ajusto las reglas a tu trabajo, reviso contigo los resultados de la primera semana y
  respondo correos durante 30 días. Los primeros cinco clientes pagan $900: aceptan que haya
  detalles sin pulir y me cuentan qué falló. Después de esos cinco, ese precio se acaba.
- Gestionado, desde $2000 al mes. Lo llevo yo por ti: lo mantengo funcionando, respondo lo que
  preguntan los agentes, leo cada semana lo que se fusionó y te lo cuento en palabras sencillas.
  Puedes cancelar cualquier mes.

También hay una oferta para equipos desde $6000, para empresas que tienen sus propios
desarrolladores y quieren reglas, revisión y formación para su flujo de trabajo con IA. Empieza con
una llamada gratuita.

Si te inclinas por contratar, [cuéntame qué estás construyendo](/es/contact). Prefiero convencerte
de hacerlo tú mismo antes que venderte un mes que no necesitas.

## ¿Por qué tu suscripción a Claude sigue siendo tuya?

Porque los términos lo dicen, y porque para ti es más seguro.

Los Consumer Terms de Anthropic, que cubren los planes Pro, Max y Ultra, dicen: «You also may not
make your Account available to anyone else»
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), sección 2, consultado el 1 de
diciembre de 2026), es decir, no puedes dejar que nadie más use tu cuenta. La página legal de Claude
Code añade que los productos construidos sobre él no pueden enviar solicitudes a través de una
suscripción «on behalf of their users» (en nombre de sus usuarios), y que «Customers may not pay
for, resell, or intermediate Claude usage»: los clientes no pueden pagar, revender ni hacer de
intermediarios del uso de Claude
([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), consultado el 1 de
diciembre de 2026).

Mi lectura: tu suscripción tiene la sesión iniciada en tu máquina, para tu trabajo. Nunca ejecuto
tus tareas con mi suscripción, y nunca pongo la tuya en un servidor mío. Tampoco hay una versión en
la nube de {product} en la que registrarse. No soy tu abogado, y Anthropic puede aplicar sus reglas
«without prior notice», sin previo aviso (misma página), así que lee esas dos páginas tú mismo antes
de montar un negocio sobre ellas.

## Las tres opciones, lado a lado

|                                      | Tú mismo | Instalación                                         | Gestionado                                            |
| ------------------------------------ | -------- | --------------------------------------------------- | ----------------------------------------------------- |
| Lo que me pagas                      | Nada     | $1500 una vez, o $900 si eres de los cinco primeros | Desde $2000 al mes                                    |
| Quién lo arregla cuando se rompe     | Tú       | Yo durante 30 días, después tú                      | Yo                                                    |
| Quién responde a los agentes         | Tú       | Tú                                                  | Yo, y tú para las decisiones que solo tú puedes tomar |
| Quién lee lo que se fusionó          | Tú       | Los dos la primera semana, después tú               | Yo, con un informe sencillo para ti                   |
| Tu suscripción a Claude y tu máquina | Tuyas    | Tuyas                                               | Tuyas                                                 |

## ¿Cuándo es mejor hacerlo tú mismo?

Cuando tienes un desarrollador que disfrutaría con la fontanería que acabo de contar. Cuando tu
trabajo es lo bastante pequeño como para que un parón por la cuota semanal no te cueste nada. Cuando
aprender cómo trabajan los agentes es parte del objetivo. En los tres casos, ahórrate el dinero.

Contrata a alguien cuando la persona que lo llevaría eres tú, un fundador cuya hora vale más con los
clientes que leyendo por qué se retuvo una fusión. O cuando lo intentaste, perdiste un fin de semana
y ahora los agentes están muy ocupados haciendo algo que no les pediste.

Cómo va un mes gestionado, semana a semana, lo cuento en
[Desarrollo con agentes de IA llave en mano: cómo funciona, semana a semana](/es/blog/desarrollo-con-agentes-de-ia-llave-en-mano).
Si vas por el otro camino y quieres la parte técnica, empieza por
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
(en inglés).
