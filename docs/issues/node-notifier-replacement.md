# Deuda técnica diferida: sustituir node-notifier por adaptadores propios

- **Estado**: diferido por decisión expresa del mantenedor (2026-12-13). No se aborda ahora porque exige trabajo de revisión y depuración multiplataforma; queda registrada aquí para retomarla con el contexto completo.
- **Base**: commit `a32d06a` y posteriores. Relacionada con los hallazgos `S3-06` y `S2-05` de la auditoría de fiabilidad, archivados en el historial de git.

## Qué se difiere

Sustituir la librería `node-notifier` por adaptadores propios detrás de la interfaz `NotificationService` que ya existe (`src/notifications/notification-service.ts`), uno por plataforma, con ejecución directa de binarios (`execFile`, sin shell):

1. **Linux**: `notify-send` por `execFile` con array de argumentos.
2. **Windows**: SnoreToast directo (la ruta ya se resuelve en `src/notifications/snoretoast-shortcut.ts` para el registro AUMID), sin named pipe —el plugin nunca registra acciones de clic— y con códigos de salida interpretados por nosotros.
3. **macOS**: `terminal-notifier` vendorizado por `execFile`, con el icono explícito.

Al retirar la dependencia caen también el `overrides` de `uuid` en `package.json` y la sincronización de `vendor/` desde `node_modules` en `build.mjs`, sustituida por un manifiesto SHA-256 sobre nuestro propio árbol `vendor/` commiteado.

## Por qué es deuda: residuales que la librería impone hoy

1. **Linux pasa por shell.** `node-notifier` ejecuta notify-send con `cp.exec` sobre un string construido con el título y el mensaje escapados (`lib/utils.js: command()`). El escape actual no mostró inyección en la auditoría, pero el control es de la librería, no nuestro.
2. **El contenido viaja en el argv del binario notificador.** En Windows y macOS `fileCommand` usa `execFile` con la lista de argumentos: el título y el mensaje son legibles en `/proc/<pid>/cmdline` (Linux) o vía `Win32_Process.CommandLine` (mismo usuario) durante la vida del proceso. El plugin ya no expone nada en _sus_ argumentos (viaja por stdin, S3-06), pero la frontera con la librería no es controlable sin sustituirla. En Linux solo sería evitable hablando D-Bus directo (`org.freedesktop.Notifications.Notify` por socket unix), marshalling manual sin dependencias: queda como spike opcional previo, no como parte del núcleo.
3. **El depurado de errores es heurístico.** `scrubPayloadSecrets` (`src/notifications/delivery.ts`) retira solo coincidencias literales completas de campos del payload (≥4 caracteres). Un error del backend que cite un fragmento truncado o escapado del toast persistiría en `notification.log` y en stderr. La corrección estructural no es mejorar el scrub: es que los adaptadores devuelvan un código de error cerrado y un mensaje genérico, sin texto libre del backend, y borrar el scrub.
4. **S2-05 quedó parcialmente cubierto.** El adaptador comprueba que el ejecutable de SnoreToast existe antes de entregar (el `ENOENT` que node-notifier convertía en éxito), pero los códigos de salida de un binario existente se siguen interpretando con la semántica del callback de la librería (`fileCommand` devuelve stderr como error en camino de éxito). Con invocación propia, éxito y fallo los decide nuestro mapeo de exit codes.
5. **La dependencia está congelada en una línea vieja con un override.** `node-notifier@10.0.1` arrastra `uuid < 11.1.1` (GHSA-w5hq-g745-h8pq), corregido vía `overrides` a `^11.1.1` porque su único uso es el export `v4`. Adoptar la major 12 quedó descartado por motivos ajenos al advisory: exige Node `^24.15.0` (el pin de CI es 24.13.1), su SnoreToast 64-bit 0.9.1 no va firmado (regresión de confianza en Windows) e ignora la opción `icon` en macOS (los iconos por evento dejarían de verse). El `overrides` debe retirarse en cuanto se actualice o se sustituya la librería.

## Corrección propuesta al retomarla

1. Adaptadores por plataforma con un ejecutor inyectado (mismo patrón de inyección que ya usan los tests), mapeando spawn/timeout/exit a un conjunto cerrado de códigos de error con mensaje genérico en español; `delivery.ts` registra solo el código y se elimina `scrubPayloadSecrets`.
2. Retirar `node-notifier` y el `overrides` de `uuid`; `npm audit` debe quedar en 0 sin overrides.
3. `build.mjs`: sustituir la sincronización de `vendor/` desde el paquete por la verificación de un manifiesto SHA-256 del árbol `vendor/` commiteado (negativo: alterar un binario debe hacer fallar `check-dist`).
4. Verificación por plataforma: fakes del ejecutor (binario ausente, timeout, exit ≠ 0) en la suite; entrega real en Windows y Linux; en macOS, sesión interactiva (hoy sin verificar en ningún caso, como reconoce la revisión).

## Disparadores para retomarla

- Nuevo advisory en `node-notifier` o en su cadena que el `overrides` no cubra, o un `npm audit` distinto de 0.
- El bump del pin de Node de CI a ≥24.15 (reabriría la opción de la major 12, que aun así conserva los problemas de SnoreToast sin firmar e `icon` en macOS).
- Un fallo de entrega real atribuible a la semántica de la librería (exit codes, escape en Linux) detectado en smoke test o en uso.
- Acumulación de otra deuda en el adaptador actual que solo tenga sentido resolver cambiando la frontera.

## Riesgos aceptados mientras tanto

Los puntos 1-5 quedan como superficie aceptada y documentada: el payload del plugin nunca viaja en sus propios argumentos ni se persiste en errores literales completos, `npm audit` está en 0, y el pre-check de SnoreToast cubre el mecanismo reproducido de S2-05. Lo que no se afirma es control sobre el transporte dentro de la librería ni sobre los argv de los binarios del sistema.
