# Textos para canales: Agentes de IA para programar: ¿hacerlo tú mismo o contratar a alguien?

Hacker News se lee en inglés, así que la versión en español lo cambia por Menéame. Reddit se queda,
pero en subreddits que hablan español.

## X

Escribí yo mismo el motor de mis agentes de IA, y la primera semana aun así necesitó 37
correcciones. Luego, 4.7 días parado por la cuota semanal. Y 21 fusiones en un día que rompieron las
pruebas del código principal. ¿Hacerlo tú mismo o contratar?

https://<site>/es/blog/agentes-de-ia-para-programar-tu-mismo-o-contratar?utm_source=x

## LinkedIn

Construí el motor que hace funcionar a mis agentes de IA para programar, y mi primer mes con él fue
así: 37 correcciones en la primera semana, 4.7 días parado cuando el motor se pausó cerca de la
cuota semanal de Claude, y 54 fusiones de mis agentes que dejaron el código principal con pruebas
que fallan, 21 de ellas en un solo día. Desde el 18 de noviembre, una regla retiene cada fusión
mientras esas pruebas fallan.

Entonces, ¿un fundador debería usar los agentes de IA él mismo o contratar a alguien que los
gestione?

Si a un desarrollador de tu lado le gusta ese tipo de fontanería, hazlo tú mismo y ahórrate el
dinero. Si a nadie le gusta, contrata a alguien de fuera. En los dos casos, la suscripción a Claude
sigue siendo tuya, en tu máquina: los términos de Anthropic dicen que no puedes dejar que nadie más
use tu cuenta.

La comparación justa, empezando por los argumentos para hacerlo tú mismo:

https://<site>/es/blog/agentes-de-ia-para-programar-tu-mismo-o-contratar?utm_source=linkedin

## Reddit

Subreddits: r/programacion, r/devsarg, r/taquerosprogramadores

**Título:** Lo que me costó el primer mes de agentes de IA para programar en mi propio servidor,
siendo yo quien escribió el motor

**Texto:**

Uso Claude Code sin supervisión sobre mis propios issues de GitHub, en mi propia máquina. Aun
habiendo escrito yo el motor, el primer mes tuvo tres tipos de problemas que conviene conocer antes
de alojarlo tú mismo:

- Fontanería. Primera semana: 89 commits al motor, 37 de ellos correcciones. Tareas empezadas dos
  veces, bloqueos que no se soltaban y un webhook perdido que dejó un PR en verde sin fusionar.
- Cuota. Una suscripción tiene una cuota semanal. Mi motor se pausaba al 90 % y se quedó parado unos
  4.7 días.
- Main roto. El motor solo fusionaba PR con las comprobaciones en verde, pero nada retenía la
  siguiente fusión mientras main estaba en rojo. 54 fusiones de agentes dejaron main en rojo, 21 de
  ellas el 13 de noviembre. Desde el 18 de noviembre, una regla de «retener mientras main está en
  rojo» evita que las fusiones se amontonen sobre un main roto. Alguna todavía se cuela mientras las
  pruebas de main se están ejecutando.

Sobre los términos: los Consumer Terms de Anthropic dicen «You also may not make your Account
available to anyone else», y la página legal de Claude Code dice que los clientes no pueden pagar,
revender ni hacer de intermediarios del uso de Claude. Así que, lo gestione quien lo gestione, la
suscripción debería ser del propio usuario, en su propia máquina.

El artículo, con las fuentes:
https://<site>/es/blog/agentes-de-ia-para-programar-tu-mismo-o-contratar?utm_source=reddit

## Menéame

**Título:** Agentes de IA para programar en tu propio servidor: lo que costó el primer mes

**Entradilla:** 37 correcciones en la primera semana, 4.7 días parado por la cuota semanal de Claude
y 54 fusiones que dejaron el código principal con pruebas que fallan. Cuándo conviene hacerlo uno
mismo y cuándo no.

https://<site>/es/blog/agentes-de-ia-para-programar-tu-mismo-o-contratar?utm_source=meneame

## Telegram

¿Usar agentes de IA para programar tú mismo o contratar a alguien? Escribí el motor yo mismo y aun
así tuve 37 correcciones en la primera semana, 4.7 días parado por la cuota semanal y 54 fusiones
de agentes que dejaron el código principal con pruebas que fallan.

Mi opinión: si a un desarrollador tuyo le gusta este tipo de fontanería, hazlo tú mismo. Si no,
contrata a alguien de fuera. Y en los dos casos tu suscripción a Claude se queda en tu máquina, por
los términos de Anthropic.

https://<site>/es/blog/agentes-de-ia-para-programar-tu-mismo-o-contratar?utm_source=telegram
