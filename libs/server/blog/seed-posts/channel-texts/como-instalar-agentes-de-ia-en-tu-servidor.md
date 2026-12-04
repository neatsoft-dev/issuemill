# Textos para canales: Cómo instalar agentes de IA en tus propios servidores, día a día

Hacker News se lee en inglés, así que la versión en español lo cambia por Menéame. Reddit se queda,
pero en subreddits que hablan español.

## X

En 1461 ejecuciones de Claude Code sin supervisión sobre una tarea, mi plazo de 3 horas tuvo que
detener una. Así se instala todo en tu propio servidor, día a día: máquina, tu sesión de Claude,
etiquetas, límites desde $0, revisor.

https://<site>/es/blog/como-instalar-agentes-de-ia-en-tu-servidor?utm_source=x

## LinkedIn

Mi primera semana usando agentes de IA para programar sin supervisión se me fue casi entera en
arreglar la configuración que los rodea: 89 cambios en siete días, 37 de ellos correcciones.

Por eso ahora planifico cualquier instalación en cinco días, un paso por día:

1. La máquina, con tu propia sesión de Claude, que inicias tú. Los términos de Anthropic prohíben
   compartir una cuenta, así que tu sesión nunca se usa en el servidor de otra persona.
2. Qué repositorios, y qué issues de GitHub pueden tomar los agentes.
3. Límites de gasto, empezando en $0.
4. Un agente revisor y la regla que dice cuándo puede entrar un cambio.
5. Las primeras tareas reales.

Después, una semana leyendo juntos cada cambio fusionado, porque en esa semana sale a la luz lo que
nadie dejó por escrito.

Lo escribí para fundadores y responsables de operaciones, con cada cifra de mi propia máquina:

https://<site>/es/blog/como-instalar-agentes-de-ia-en-tu-servidor?utm_source=linkedin

## Reddit

Subreddits: r/programacion, r/devsarg, r/taquerosprogramadores

**Título:** Cómo es instalar agentes de IA para programar en tu propio servidor, paso a paso, con
cifras de 26 días de mis propias ejecuciones

**Texto:**

Llevo 26 días usando Claude Code sin supervisión sobre mis propios issues de GitHub, en una sola
máquina Linux: 1654 ejecuciones, 859 pull requests fusionados. La configuración, en el orden en que
la volvería a hacer:

- **La máquina.** Una ejecución puede usar los 8 GB de memoria que le permito, y 245 de los 1661
  procesos de agentes en el registro de mi sistema lo hicieron. Así que un servidor en la nube de
  8 GB da para una ejecución a la vez y poco más.
- **La sesión de Claude se queda en esa máquina, iniciada por su dueño.** Los Consumer Terms de
  Anthropic: «You also may not make your Account available to anyone else».
- **Límites por ejecución.** Cada ejecución es una unidad de systemd con un plazo de 3 horas, un
  techo de 8 GB de memoria y un techo de 4000 procesos. El plazo detuvo 1 de 1461 ejecuciones sobre
  una tarea: un agente ocupado con 745 llamadas a herramientas sobre un solo issue. Ninguna
  ejecución murió por memoria, y ninguna llegó al techo de procesos.
- **Las etiquetas deciden qué toman los agentes**, y hoy solo se toman issues que abrí yo.
- **Los límites de gasto empiezan en $0**, por grupo de proyectos y por día. Una regla mía de los
  primeros días lo pausaba todo al 90 % de la cuota semanal y dejó la máquina parada unos 4.7 días.
- **Un agente revisor, más comprobaciones en verde, más la rama principal en verde** antes de
  fusionar nada. 54 fusiones de mis agentes dejaron main con pruebas que fallan, 21 de ellas en un
  solo día. Desde el 18 de noviembre, la regla de «main tiene que estar en verde» retiene cada
  fusión mientras main no lo está.
- **Lee con atención la primera semana.** La mía fueron 89 commits a la configuración, 37 de ellos
  correcciones.

El artículo completo:
https://<site>/es/blog/como-instalar-agentes-de-ia-en-tu-servidor?utm_source=reddit

## Menéame

**Título:** Cómo instalar agentes de IA para programar en tu propio servidor, día a día

**Entradilla:** Una máquina, la sesión de Claude del propio dueño, etiquetas, límites de gasto que
empiezan en cero y un agente revisor. En 1461 ejecuciones, el plazo de 3 horas solo tuvo que parar
una.

https://<site>/es/blog/como-instalar-agentes-de-ia-en-tu-servidor?utm_source=meneame

## Telegram

Cómo instalar agentes de IA para programar en tu propio servidor, día a día.

Mi cifra favorita: en 1461 ejecuciones sobre una tarea, el plazo de 3 horas detuvo exactamente una.
Esa ejecución no estaba colgada. Estaba ocupada: 745 acciones distintas sobre una sola tarea, y
nunca decidió que había terminado.

El resto: tu propia sesión de Claude en tu propia máquina, etiquetas, límites desde $0, un agente
revisor y una primera semana leída con atención.

https://<site>/es/blog/como-instalar-agentes-de-ia-en-tu-servidor?utm_source=telegram
