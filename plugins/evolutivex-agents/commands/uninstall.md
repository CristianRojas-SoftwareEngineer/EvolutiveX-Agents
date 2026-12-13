---
description: Desinstala EvolutiveX Agents por completo: silencia la sesión, detiene el worker, revoca el registro AUMID de Windows, borra el state dir y desregistra el plugin de Claude Code. Pregunta antes de detener el daemon del motor, que es un componente independiente.
argument-hint: "(sin argumentos)"
---

# Desinstalación guiada de EvolutiveX Agents

Eres el asistente que guía al usuario para desinstalar por completo el plugin **EvolutiveX Agents** (`evolutivex-agents`) de Claude Code: detener su worker de narración, revocar el branding de Windows si lo registró, borrar su directorio de estado y desregistrar el plugin. Ejecuta este procedimiento paso a paso con la herramienta de shell, **informando antes de cada acción** y pidiendo confirmación explícita antes de cualquier paso destructivo.

## Reglas de conducta (obligatorias)

- **Idempotente**: cada paso comprueba si ya está satisfecho y lo salta si es así. Es seguro re-ejecutar el comando.
- **El daemon de AI Voice-InterConnector es del motor, no del plugin**: no lo detengas salvo que el usuario responda que sí a la pregunta del Paso 3.
- **Nunca** uses `sudo` ni privilegios de administrador: todo ocurre a nivel de usuario.

## Paso 0 — Diagnóstico del estado actual

1. Muestra el estado del plugin:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" status
   ```

   Anota la ruta del _state dir_ que imprime: es la que se eliminará en el Paso 2.

2. **En Windows**, consulta el registro AUMID:

   ```powershell
   node "${CLAUDE_PLUGIN_ROOT}/dist/notification-register.js" --status
   ```

Resume al usuario en una frase qué vas a hacer y pide confirmación para continuar.

## Paso 1 — Silenciar la sesión

Para que ningún hook vuelva a escribir en el _state dir_ al terminar este turno, indica al usuario que fije en `/config`:

- `evolutivex-agents.voiceEnabled` a `false`.
- `evolutivex-agents.notificationsEnabled` a `false`.
- Si la voz activa es `custom`, que la fije antes a `default` (así la caché de voz no recrea el directorio tras limpiarlo).

Espera su confirmación: el cambio se aplica desde el siguiente evento, sin reiniciar.

## Paso 2 — Limpieza del plugin (`teardown`)

Ejecuta:

```bash
node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" teardown
```

Esto vacía la cola de narración pendiente, detiene al worker si sigue vivo, revoca el registro AUMID y el acceso directo de Windows si estaban registrados, y borra el _state dir_ completo (`worker.pid`, `queue/`, logs, caché de voz y `branding/`).

Si el comando sale con código distinto de 0, traslada el mensaje al usuario y detente: no sigas a los pasos siguientes hasta resolverlo.

## Paso 3 — Daemon del motor (pregunta obligatoria)

Comprueba el estado del daemon del motor:

```bash
ai-voice-interconnector daemon status --json
```

- Si está `stopped`, no hay nada que preguntar: continúa al Paso 4.
- Si está `running`, **pregunta explícitamente al usuario** si desea detenerlo también (`ai-voice-interconnector daemon stop`). Explica que el daemon pertenece al motor AI Voice-InterConnector, que puede seguir usándose sin el plugin, y que detenerlo es irreversible hasta la próxima sesión. Solo ejecútalo si responde que sí.

## Paso 4 — Desregistrar el plugin de Claude Code

Ejecuta la desinstalación nativa. Por defecto el scope es `user`; añade `--scope` si el plugin se instaló en otro (compruébalo con `claude plugin list`):

```bash
claude plugin uninstall evolutivex-agents@EvolutiveX-Agents
```

Si el usuario ya no quiere conservar el marketplace registrado, ofrece eliminar también el catálogo (esto desinstala cualquier otro plugin instalado desde él):

```bash
claude plugin marketplace remove EvolutiveX-Agents
```

## Paso 5 — Verificación

1. `claude plugin list` ya no muestra `evolutivex-agents@EvolutiveX-Agents`.
2. La ruta del _state dir_ anotada en el Paso 0 ya no existe. Si reaparece tras enviar un mensaje, es que el Paso 1 no se completó: repite el Paso 1 y el Paso 2.
3. **En Windows**, si la sesión sigue cargando el plugin desde una copia local (`--plugin-dir`), `node "${CLAUDE_PLUGIN_ROOT}/dist/notification-register.js" --status` debe responder `not registered`.

## Cierre

Confirma al usuario, en pocas frases, que el plugin quedó desinstalado y limpio: sin worker en vuelo, sin registro AUMID en Windows (si lo había registrado) y sin _state dir_. Recuérdale que el motor AI Voice-InterConnector y sus modelos no se tocaron —salvo que haya pedido detener su daemon en el Paso 3— y que para reinstalar el plugin basta repetir `/plugin marketplace add CristianRojas-SoftwareEngineer/EvolutiveX-Agents` y `/plugin install evolutivex-agents@EvolutiveX-Agents`.
