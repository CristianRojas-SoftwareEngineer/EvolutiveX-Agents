# Registro de cambios

Todos los cambios notables de **EvolutiveX Agents** se documentan en este archivo.

El formato se basa en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el proyecto adhiere a [Versionado Semántico](https://semver.org/lang/es/).

## [No publicado]

### Seguridad

- La cola de narración guarda solo los campos del contrato de `HookPayload` que el plugin consume (nada más de la sesión llega al disco) y el _state dir_ se crea `0700` con archivos sensibles `0600` en POSIX; los temporales de escritura abandonados se barren en la poda. En Windows siguen mandando las ACL del perfil.
- Cada ítem de la cola lleva una instantánea de la configuración efectiva al encolarse (`voice`, `messageMode`, `voiceEnabled`, `notificationsEnabled`): un worker lanzado antes de un cambio en `/config` ya no narra ni avisa con el modo anterior. La API key sigue sin persistirse.
- La solicitud de entrega de un toast viaja al proceso desanclado por stdin, nunca en argv, y el texto de error de un backend se registra depurado (sin el contenido del toast) en `notification.log` y en stderr de la CLI.
- `npm audit fix` sobre el lockfile: corregidos `cross-spawn` (crítico, vía ESLint) y `minimatch` en la cadena de desarrollo. El advisory de `uuid` (GHSA-w5hq-g745-h8pq) se corrigió sin adoptar la versión mayor de `node-notifier`: un `overrides` en `package.json` fuerza la línea parcheada `uuid@^11.1.1` bajo `node-notifier@10` (su único uso es el export `v4`, compatible), con lo que `npm audit` queda en cero y el bundle distribuido ya incluye el `uuid` corregido. La actualización mayor a `node-notifier@12` sigue evaluada y descartada por ahora — exige Node `^24.15.0` (el pin de CI es 24.13.1), su SnoreToast 64-bit 0.9.1 no va firmado, y en macOS la 12 ignora la opción `icon` (nuestros iconos por evento dejarían de verse). Se reconsiderará con un bump propio del pin de CI.
- El canal de escritorio deja de usar `node-notifier`: la entrega la realiza el binario `toastify` vendorizado (compilado desde un commit fijado, con manifiesto SHA-256 verificado por `check-dist`) con el cuerpo por stdin y los fallos mapeados a códigos cerrados sin texto del backend, por lo que el scrub de errores desaparece y `npm audit` queda en cero sin el `overrides` de `uuid`. En Windows el `--app-id` solo se pasa con el registro AUMID al día; sin registro al día el toast se muestra con la atribución por defecto, como antes. Los perfiles por evento, sus imágenes en `assets/notifications/events/` y sus sonidos por plataforma se conservan; SnoreToast permanece solo para instalar el acceso directo del registro.

### Corregido

- El worker cierra su ventana de pérdida de eventos: tras vaciar la cola libera el lock y repone la comprobación (y re-adquiere si apareció trabajo), y la recuperación de ambos locks (worker y operaciones de voz) reclama el archivo o directorio renombrándolo —atómico— verificando al dueño reclamado, en lugar de leer-borrar-crear.
- La cola garantiza FIFO estricto entre procesos: la secuencia global se asigna y el ítem se publica bajo el mismo lock, de modo que el orden de drenaje es el orden de publicación también con hooks concurrentes en el mismo milisegundo.
- Los restos que una reclamación de lock interrumpida por un crash puede dejar (`*.reclamar-*` y el temporal de la secuencia) se barren al arrancar el worker, al adquirir el lock de operaciones y en la poda de la cola; la salida de `narrate-ctl status` alinea todas sus etiquetas a 18 columnas y la documentación describe la voz activa «según el último evento», como el código.
- Transcript: un `turn.start` de subagente ya no pisa la hora de inicio del turno principal; el volcado del store relee el bucket diario antes de fusionar por clave y no pisa lo guardado por otra sesión tras la carga; una carga fallida del store no se cachea y el siguiente dibujo la reintenta.
- En Windows, la ausencia del ejecutable de SnoreToast ya no puede registrarse como entrega exitosa: el adaptador la comprueba antes de entregar.
- El `.lnk` de Windows sigue MS-SHLLINK al escribir y leer `IconLocation`: el conteo de la cadena excluye el terminador NUL.
- La reparación de mojibake no recodifica texto que mezcla caracteres fuera de Latin-1 (emoji, CJK), que antes podía corromper el Unicode válido.
- `npm run check-dist` verifica `vendor/` byte a byte contra su manifiesto SHA-256 commiteado (conjunto de archivos y contenido), no solo su presencia.
- El _runbook_ de release fija el commit del smoke, contrasta el tag contra ese commit (solo bump y changelog pueden diferir), sincroniza `package-lock.json` en el bump y usa las rutas actuales del paquete (`--plugin-dir` al subdirectorio del plugin y la ruta correcta de `plugin.json`).
- Canonización del uso de lenguaje en todo el repo según la política por capas: los artefactos LLM del plugin y las skills locales pasan al inglés (con la salida al usuario restringida al español), la salida visible del CLI y de las notificaciones queda íntegramente en español con los valores máquina traducidos al mostrarse, los comentarios dejan de remitir a specs externas, los mensajes de scripts y de CI pasan al español, la norma de idioma de `AGENTS.md` incorpora la tabla por capas y un gate en la suite de tests delimita cada clase de defecto corregida.
- `narrate-ctl status` muestra además la cola pendiente, si el worker está activo y si hay una operación de voz en curso; el aviso de `SessionStart` nombra el `daemon_unreachable` (exit 5) en vez del genérico estado incierto. La hoja de ruta se poda de los ítems cerrados y del obsoleto, y enlaza la deuda diferida de `node-notifier`.

## [0.3.0] — 2026-12-13

### Añadido

- Desinstalación guiada con `/evolutivex-agents:uninstall` y el subcomando `narrate-ctl teardown`: vacía la cola de narración, detiene al worker si sigue vivo, revoca el registro AUMID de Windows si estaba registrado, borra el _state dir_ y desregistra el plugin, preguntando antes si se desea detener también el daemon del motor (un componente independiente que no se toca por defecto).
- Metadatos de distribución en el manifiesto del plugin (`license`, `homepage`, `repository` e `icon`).

### Cambiado

- El paquete distribuible del plugin vive ahora en `plugins/evolutivex-agents/` (con `src/transcript/` dentro, para el kit oficial de pruebas), separado del workspace de desarrollo: Claude Code ya no copia `src/`, `tests/` ni `docs/` al caché ni ejecuta `npm ci` sobre las dependencias de desarrollo al instalar o actualizar (el caché por versión baja de ~80 MB a ~7 MB). `build.mjs` compila y verifica (`--check`) `dist/`, `vendor/` y las copias de `LICENSE` y `NOTICE` dentro del paquete, y el job `validate-manifest` de CircleCI valida ambos manifiestos y los invariantes de empaquetado (sincronía de versión e identidad, ausencia de `package.json` en el plugin y presencia de `LICENSE`/`NOTICE`).
- El registro AUMID de Windows ya no se reconcilia en cada `SessionStart`: `--install` materializa los iconos y el ejecutable de SnoreToast en `branding/` del _state dir_ y el Registro y el `.lnk` apuntan a esas copias estables, invariantes entre versiones, en lugar de a la carpeta versionada del plugin.
- Sincronizado con AI Voice-InterConnector v0.45.0, que pasa a ser la versión verificada. `speech say` reproduce ahora el audio mientras el motor lo sintetiza (la voz empieza en torno a 1,2 s en lugar de esperar a la síntesis completa) y su `--json` añade `first_audio_ms` y `stalls`, que el plugin tolera y no lee. El plazo de `speech say` pasa de 30 s más 0,4 s por carácter (hasta 230 s) a 30 s más 0,1 s por carácter (hasta 80 s), recalibrado con una medición con el motor publicado. Verificado contra AI Voice-InterConnector v0.45.0.

### Corregido

- Transcript enriquecido: los grupos de herramientas vacíos o con alguna llamada sin identificador se delegan al render nativo, evitando excepciones y tiempos compartidos entre grupos distintos.
- `writeActiveVoice` ya no crea el _state dir_ solo para escribir la voz `default` cuando aún no hay caché, de modo que una limpieza no se deshace al terminar el turno en que se ejecutó.

## [0.2.1] — 2026-11-05

### Corregido

- Un despacho de notificación fallido (`dispatch_failed`) ya no se pierde si el _state dir_ todavía no existe: `notification.log` lo crea. El motivo del fallo se registra siempre en una sola línea.
- Documentación alineada con el despacho desanclado (`INTEGRATION`, `VOICE_CLONING` y `RELEASING`).

## [0.2.0] — 2026-11-05

### Añadido

- `notification.log` en el _state dir_: cada entrega de un toast deja una línea con el evento, el resultado, la duración y el error, y un despacho fallido queda como `dispatch_failed`. Comparte la rotación con `worker.log` (512 KiB, 14 días, como máximo dos archivos).
- Diagnóstico del notificador en `narrate-ctl status`: las líneas `notificador:` (SnoreToast y registro AUMID en Windows, `terminal-notifier` en macOS, `notify-send` en Linux) y `notification log:` con su ruta.
- Reconciliación automática del registro AUMID en Windows en cada `SessionStart`, antes de mostrar el toast, para que apunte a la carpeta de la versión instalada tras `claude plugin update`.
- Nueva entrada interna `dist/notification-deliver.js` y reglas de arquitectura verificadas por `npm run check-dist`: el bundle del hook no contiene `node-notifier`, `commander` ni el adaptador, y los bundles de notificaciones no contienen `src/voice/`.
- Sincronización con **AI Voice-InterConnector v0.44.0**: `presynth` usa `--skip-existing` para la idempotencia explícita (exit 0, status "skipped") y trata cualquier código ≠ 0 como fallo; `invalid_voice_name` sustituye a `invalid_identifier` como reason de voz ilegal en `narrate-worker.ts` y `voice-problem.ts`. La versión mínima y la verificada pasan a 0.44.0.
- Clonado de tu voz desde un WAV o el micrófono con el comando `/evolutivex-agents:voice` (`clone`, `list` y `remove`): se guarda como la voz `custom`, con un nombre de presentación opcional (`--display-name`), y pre-sintetiza sus anuncios; la instalación guiada lo ofrece de forma opcional. Requiere AI Voice-InterConnector 0.44.0 o posterior.
- Selector de la voz activa en `/config` → `evolutivex-agents.voice` (`default`, `ryan`, `vivian` o `custom`; `default` por defecto): toda la narración la usa de forma explícita, y un cambio se oye desde el siguiente evento.
- `SessionStart` arranca el daemon precalentando la voz activa y avisa si la voz no existe (por ejemplo, `custom` sin clonar) o su valor no es una de las opciones, sin caer a `default`. Con la voz ausente o no comprobable y el daemon parado, lo arranca precalentando `default` para que clonar y pre-sintetizar funcionen; la narración sigue pidiendo la voz elegida.
- Notificación de escritorio de los problemas de voz: si la voz activa no existe, no tiene sus anuncios o su nombre no es válido, el worker lo avisa con el remedio una sola vez por problema (respeta `notificationsEnabled`) y vuelve a avisar si reaparece tras una narración correcta.
- `narrate-ctl` con `voice list|clone|remove`, `--voice` en `say` y `presynth`, y la voz activa en `status`; las operaciones manuales de voz se excluyen entre sí.
- La instalación guiada ofrece pre-sintetizar también los anuncios de `ryan` y `vivian` (alrededor de 1 minuto y 1 MB cada una), antes de los de `default` para dejarla caliente en el daemon.
- `narrate-ctl say` traduce los fallos del motor a un remedio, y con la voz `custom` sin clonar, `say` y `presynth` remiten a `/evolutivex-agents:voice clone`.

### Cambiado

- Toda entrega de toasts pasa por un único núcleo (`notification-deliver`), también la CLI pública y el aviso de problemas de voz. Las utilidades de proceso y las primitivas de nombre de voz pasan a `src/lib/`, que ya no depende de `src/voice/`. La CLI `notification-cli.js` conserva sus flags, salida y códigos de salida.
- Sincronizado con AI Voice-InterConnector v0.44.0, que pasa a ser la versión verificada y la mínima de la gestión de voces. Re-clonar `custom` con `--force` reemplaza también sus locuciones guardadas: el motor las borra porque se grabaron con la voz anterior, `voice clone` las nombra y vuelve a pre-sintetizar los seis anuncios, y el daemon recarga la voz re-clonada en lugar de seguir con la anterior. `narrate-ctl` pasa `--yes` junto a `--force`, porque el comando ya confirmó el reemplazo con el usuario.
- La pre-síntesis trata el exit 6 `voice_changed` (la voz cambió mientras se sintetizaba y el motor no guardó la locución) como un fallo con su remedio, no como un anuncio ya pre-sintetizado.

### Corregido

- Al cerrar una sesión aparecía `SessionEnd hook [...] failed: Hook cancelled`: el hook de notificaciones esperaba a que terminara el backend del sistema (SnoreToast, hasta 12,5 s) y `SessionEnd` es síncrono con un límite de 3 s. Ahora el hook solo decide y despacha la entrega a un proceso desanclado, y termina en milisegundos.
- En el modo `llm`, el resumen del turno parafrasea el mensaje del asistente en lugar de relatarlo: dice «Hola, ¿qué tal?» y no «Te he saludado y te he preguntado qué tal», con la misma intención que el original.
- Transcript enriquecido: si el plugin fallaba al registrar una herramienta antes de ejecutarla, su bloque mostraba un contador «en curso» que no se detenía y el reloj seguía haciendo un tic por segundo.

## [0.1.0] — 2026-11-03

Primera beta pública, solo en español. Verificado contra **AI Voice-InterConnector v0.42.0** en **Windows 11**; Linux y macOS son experimentales.

### Añadido

- Narración por hooks: `UserPromptSubmit` con acuse fijo, `Stop` con resumen `local` o `llm`, y `SubagentStop`, `StopFailure` y `Notification` con avisos pre-sintetizados.
- Cola FIFO de narración en disco, sin solapamiento ni duplicación.
- `SessionStart` con gate de recursos y arranque del daemon sin bloquear la sesión.
- Diagnóstico por `reason` del motor en `worker.log`, con rotación por tamaño (512 KiB) y antigüedad (14 días): como máximo, 2 archivos y 1 MiB.
- Timeouts de invocación del CLI, con continuación de la cola al excederlos; el de `speech say` crece con el texto, porque cubre síntesis y reproducción.
- Tope común de 2 oraciones y 500 caracteres para toda locución dinámica, también la del modo `llm`.
- Modos de mensaje `local` (por defecto, offline) y `llm` (Gemini, opt-in con `GEMINI_API_KEY`).
- Saneamiento del texto para voz antes de narrar o de enviarlo a un proveedor externo.
- Notificaciones de escritorio con icono por evento y registro del AUMID en Windows.
- Configuración en `/config` (`userConfig`): `voiceEnabled`, `notificationsEnabled`, `messageMode` y `enhancedTranscript`. Apagar la voz descarta lo pendiente de narrar.
- `narrate-ctl` con `status`, `say` y `presynth [--force]`.
- Instalación guiada `/evolutivex-agents:install` y skill `/evolutivex-agents:narrate`.
- Transcript enriquecido opt-in (`/config` → `enhancedTranscript`): recuadros con la hora de inicio y la duración de cada bloque del transcript, hora en Spinner y TurnDuration, contadores en vivo y persistencia local para sesiones reanudadas. Tres fallos propios seguidos lo apagan en la sesión con un toast que indica la causa.
- Tests del transcript enriquecido con el kit oficial de Claude Code (`npm run test:transcript`), también en CI.
- Regla de complejidad cognitiva (SonarJS) de 15 como máximo en `src/**`.
- Plantilla de reporte de errores en `.github/ISSUE_TEMPLATE/bug_report.md`.
- Licencia MPL-2.0.

[No publicado]: https://github.com/CristianRojas-SoftwareEngineer/EvolutiveX-Agents/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/CristianRojas-SoftwareEngineer/EvolutiveX-Agents/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/CristianRojas-SoftwareEngineer/EvolutiveX-Agents/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/CristianRojas-SoftwareEngineer/EvolutiveX-Agents/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/CristianRojas-SoftwareEngineer/EvolutiveX-Agents/releases/tag/v0.1.0
