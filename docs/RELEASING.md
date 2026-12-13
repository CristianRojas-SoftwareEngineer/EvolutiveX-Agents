# Proceso de publicación

Cómo se corta y publica una versión de **EvolutiveX Agents**. El proceso es deliberadamente más simple que el del motor ([AI-Voice-InterConnector/docs/RELEASING.md](https://github.com/CristianRojas-SoftwareEngineer/AI-Voice-InterConnector/blob/main/docs/RELEASING.md)): aquí no hay CI de publicación ni artefactos binarios por plataforma — el paquete del plugin vive en `plugins/evolutivex-agents/` y se distribuye clonando el repo con su `dist/` y `vendor/` commiteados, y **el release es un tag de git precedido por este checklist**. El CI de CircleCI corre en cada push como verificación continua (no participa del corte), salvo el job `verify-release-tag`, que en cada tag `vX.Y.Z` contrasta la anotación `smoke:<sha>` del tag contra su árbol; Claude Code calcula la versión publicada desde `version` en `plugins/evolutivex-agents/.claude-plugin/plugin.json` en la rama del marketplace, en sincronía obligatoria con `package.json` y `CHANGELOG.md` (el tag fija la trazabilidad del corte y permite fijar la fuente con `#vX.Y.Z`).

## Tabla de contenidos

- [Modelo de versionado](#modelo-de-versionado)
- [Binarios vendorizados (toastify)](#binarios-vendorizados-toastify)
- [Prerequisitos del corte](#prerequisitos-del-corte)
- [Checklist de release](#checklist-de-release)
- [Sincronización con un release del motor](#sincronización-con-un-release-del-motor)
- [Después del tag](#después-del-tag)
- [Runbook ejecutable](#runbook-ejecutable)
  - [Convenciones y variables](#convenciones-y-variables)
  - [Fase 1 — Verificar que el motor publicado es el correcto](#fase-1--verificar-que-el-motor-publicado-es-el-correcto)
  - [Fase 2 — Smoke test contra el motor publicado](#fase-2--smoke-test-contra-el-motor-publicado)
  - [Fase 3 — Cortar el release del plugin](#fase-3--cortar-el-release-del-plugin)
  - [Fase 4 — Verificación posterior al corte](#fase-4--verificación-posterior-al-corte)

## Modelo de versionado

- Versionado Semántico, tags `vX.Y.Z`.
- La versión vive en **dos archivos que deben coincidir siempre**:
  `package.json` y `plugins/evolutivex-agents/.claude-plugin/plugin.json`, y debe existir su sección `## [X.Y.Z]` en `CHANGELOG.md`. Un release con los números
  distintos es un release inválido; el job `validate-manifest` lo verifica.
- El versionado es **independiente del motor**: cada proyecto numera según su
  propia historia, y lo que se sincroniza entre ambos es el lanzamiento, no el
  número. Durante el tramo pre-1.0 el plugin publica sus versiones intermedias
  a su propio ritmo. Cuando AI Voice-InterConnector alcance su `v1.0.0`, el
  plugin avanzará desde la versión que haya alcanzado directamente a `1.0.0`,
  en un release que acumule las correcciones implementadas hasta entonces; ese
  salto es intencional, no un error de versionado.
- La versión del motor verificada vive en `package.json`
  (`engine.aiVoiceInterConnector`): soporte exclusivo a ese único corte, que es
  a la vez el mínimo.

## Binarios vendorizados (toastify)

El canal de escritorio ejecuta el binario `toastify` vendorizado en
`plugins/evolutivex-agents/vendor/toastify/<so>-<arch>/` (Windows x64, Linux
x64/arm64, macOS arm64/x64). El pin vigente es el commit
`710440e950edd2c8006df8cd846fc9bbf2daaf48` de `hoodie/toastify` (paquete
0.5.5, `notify-rust` 4.18.2 por lockfile), compilado con Rust 1.96.0; el
mismo SHA consta en el `NOTICE` raíz y en su copia del paquete.

El binario de Windows se compila con un parche local sobre `notify-rust`
(versión fijada por el lockfile de `toastify`): sin él, la imagen del evento
se emite sin placement y Windows la pinta grande bajo el texto; con él, se
emite como icono pequeño de cabecera (`appLogoOverride`, recorte circular).
El parche versionado es
`patches/notify-rust-windows-icon-placement.patch` y solo afecta al binario
de Windows; Linux y macOS se compilan sin parche.

Para actualizar los binarios a un commit nuevo:

1. Clonar `hoodie/toastify`, apartar el SHA completo nuevo y actualizar ese
   SHA en esta sección y en el `NOTICE`.
2. Compilar con `cargo build --release --locked` en cada destino. Para
   Windows, antes de compilar: copiar la fuente de la versión de
   `notify-rust` que fija el lockfile (p. ej. desde el registro de crates),
   aplicar el parche con `git apply --ignore-whitespace` sobre esa copia
   —las fuentes de la crate traen CRLF— y declarar
   `notify-rust = { path = "../notify-rust-patched" }` en una sección
   `[patch.crates-io]` agregada al `Cargo.toml` del clon; compilar sin
   `--locked` en ese clon.
3. En un host Windows para `windows-x64/toastify.exe`; en un contenedor
   `rust:1.96-bookworm` para `linux-x64/toastify` —y otro contenedor con
   `--platform linux/arm64` para `linux-arm64/toastify`—, despojando símbolos
   con `strip` en Linux; en un Mac (o en un job temporal de CI sobre el
   executor macOS, descargando los artefactos) para `macos-arm64/toastify`
   (nativo arm64) y `macos-x64/toastify` (`--target x86_64-apple-darwin`).
4. Copiar cada ejecutable a su carpeta en `vendor/toastify/` y fijar el bit
   de ejecución en git (`git update-index --chmod=+x`) en los binarios Unix:
   desde Windows el sistema de archivos no lo conserva solo.
5. Ejecutar `npm run build` para regenerar `vendor/SHA256SUMS` y commitear
   binarios, manifiesto y el nuevo pin juntos. `npm run check-dist` debe
   quedar en verde antes de seguir.

Los binarios se prueban donde hay un host de su arquitectura: la suite
ejecuta el binario del host actual (`--version`) en los tres jobs de CI, así
que macos-x64 y linux-arm64 quedan verificados por compilación, no por
ejecución en CI.

Antes de empezar el checklist, en `main` debe estar todo en verde:

1. El pipeline de CircleCI (cuarta puerta `validate-manifest` y triple puerta
   `test-linux`/`test-windows`/`test-macos`) en verde sobre el commit candidato.
2. Ningún cambio pendiente en el árbol (`git status` limpio).

## Checklist de release

En orden; cada paso asume el anterior.

1. **Bump de versión doble**: actualizar `version` en `package.json` **y** en
   `plugins/evolutivex-agents/.claude-plugin/plugin.json` al mismo `X.Y.Z`, y
   sincronizar `package-lock.json` (`npm install --package-lock-only
--ignore-scripts`): el lockfile lleva su propia copia de la versión y un
   bump que la omite lo deja incoherente.
2. **Cortar la sección del changelog**: en `CHANGELOG.md`, renombrar
   `## [No publicado]` a `## [X.Y.Z] — AAAA-MM-DD` y dejar la entrada lista
   (incluidas la versión del motor contra la que se verificó, ver la sección
   de sincronización, y el sistema operativo en que pasó el smoke test). Crear una nueva sección `## [No publicado]` vacía encima
   y actualizar las referencias de enlaces del pie.
3. **Verificar `plugins/evolutivex-agents/dist/` y `plugins/evolutivex-agents/vendor/`** (el pre-commit hook los regenera automáticamente al commitear, junto con las copias de `LICENSE` y `NOTICE` del paquete):
   ```bash
   npm run check-dist
   npm run typecheck
   npm test
   ```
   `check-dist` en verde es obligatorio: lo que ejecutan los usuarios es el `plugins/evolutivex-agents/dist/` y `vendor/` del árbol de git.
   El hook en `.githooks/pre-commit` corre `npm run build` y staggea `plugins/evolutivex-agents/dist/`, `vendor/`, `LICENSE` y `NOTICE` en cada commit, así que no
   hace falta invocarlo manualmente.
   La identidad pública del plugin se verifica aparte, con el mismo gate que el CI
   (job `validate-manifest`):
   ```bash
   claude plugin validate --strict .
   claude plugin validate --strict ./plugins/evolutivex-agents
   ```
   Este paso es el que detecta un `name` de plugin que Anthropic reserva (p. ej. el
   prefijo `claude-`) o que no es kebab-case, requisitos del marketplace de Claude.ai
   que el resto del checklist no mira.
4. **Verificar la versión del motor declarada**: `engine.aiVoiceInterConnector`
   de `package.json` coincide con la declarada en `README.md` (línea
   «Contraparte del motor»), en [`docs/INTEGRATION.md`](INTEGRATION.md)
   («Requisitos sobre el motor») y en la entrada de `CHANGELOG.md`, y es la que
   se usó en el smoke test del paso 6.
5. **Verificar referencias cruzadas en ambos repos**: el motor referencia al
   plugin en `docs/CLI/CONTRACT.md` (§12 «Contratos externos» del tag
   verificado) y su diseño en `docs/DESIGN.md` (del repo del motor);
   el plugin referencia al motor en `docs/INTEGRATION.md` y el README. Ambos
   lados deben apuntar a las versiones etiquetadas (o al menos no
   contradecirlas). Esta verificación vive aquí y no en el checklist del
   motor, porque el checklist del motor no conoce al plugin.
6. **Smoke test manual desde un clon limpio**: clonar el repo en un directorio
   nuevo (no usar el árbol de desarrollo), cargar el plugin en una sesión real
   de Claude Code y verificar, con el motor **instalado desde sus artefactos
   publicados** (no desde su árbol de desarrollo):
   - narración de **todas** las superficies del contrato de voz (los cinco hooks
     de voz registrados en `plugins/evolutivex-agents/hooks/hooks.json`: `UserPromptSubmit`, `Stop`,
     `SubagentStop`, `StopFailure` y `Notification`) en modo `local` (sin
     clave) y con `Stop` en modo `llm` (con `GEMINI_API_KEY` definida); no
     basta con `Stop` — una superficie no probada puede liberarse con un bug;
   - emisión de toasts silenciosos del canal de notificaciones de escritorio
     (`plugins/evolutivex-agents/dist/notification-hook.js`, que despacha a `plugins/evolutivex-agents/dist/notification-deliver.js`)
     y registro idempotente del AUMID en Windows (`plugins/evolutivex-agents/dist/notification-register.js
--install` y `--status`), cuyas rutas apuntan a copias estables en `branding/` del _state dir_ y sobreviven a las actualizaciones del plugin sin reconciliación; cada entrega deja su línea en `notification.log`, y el hook de
     `SessionEnd` termina en menos de 500 ms (un `/exit` real no muestra
     `Hook cancelled`);
   - las preferencias en `/config` → `evolutivex-agents.*`: apagar
     `voiceEnabled` o `notificationsEnabled` silencia su canal desde el
     evento siguiente, sin reiniciar;
   - el **clonado de voz**: clonar una voz desde un WAV con
     `/evolutivex-agents:voice clone`, activarla en `/config` →
     `evolutivex-agents.voice` (`custom`), oír un anuncio y `narrate-ctl say`
     sin `--voice` con esa voz, volver a `default` y borrar la voz;
   - el **transcript enriquecido**: activación en `/config`, turno,
     herramienta, subagente, vista expandida (ctrl+o) y `--resume`;
   - la **rotación de `worker.log`**: con más de 512 KiB, el siguiente error de
     narración lo renombra a `worker.log.1`;
   - `narrate-ctl status` reporta el estado y la voz activa (sin preferencias;
     remite a `/config`);
   - el aviso de `SessionStart` cuando el motor no está en el `PATH`;
   - el aviso no bloqueante de `SessionStart` con un check de instalación
     fallido, con el daemon arrancado igual (Fase 2, ítem E);
   - la causa por `reason` en `worker.log` ante un `speech play` fallido
     (Fase 2, ítem F).
7. **Commit, tag y push**:
   ```bash
   git commit -m "release: vX.Y.Z"
   git tag -a vX.Y.Z -m "smoke:<sha-del-commit-probado-en-el-smoke>"
   git push origin main vX.Y.Z
   ```
   La anotación `smoke:<sha>` es la identidad machine-readable del árbol probado: el job `verify-release-tag` de CircleCI la contrasta contra el árbol etiquetado al pushear el tag.
   El tag es el punto de no retorno: la versión publicada la gobierna `version` en `plugins/evolutivex-agents/.claude-plugin/plugin.json` en la rama del marketplace (en sincronía con `package.json` y `CHANGELOG.md`), así que a partir del push los usuarios pueden instalar exactamente ese estado; el tag fija su trazabilidad y permite fijar la fuente con `#vX.Y.Z`.

## Sincronización con un release del motor

El procedimiento está codificado en la skill de desarrollo `/sync-with-engine [tag]` (`.claude/skills/sync-with-engine/SKILL.md`), que lee el corte de `package.json`, lo compara con el último tag publicado del motor y aplica esta sección.

Cuando el release del plugin acompaña a un release del motor, el orden importa — **primero el motor, después el plugin**:

1. El motor corta su tag; su pipeline de CircleCI construye y publica los
   artefactos (binarios nativos por plataforma) automáticamente.
2. Se instala el motor **desde los artefactos publicados** (instalador nativo
   por SO), no desde `main` del motor, y se corre el
   smoke test del paso 6 contra esa instalación. Esto garantiza que lo que el
   plugin declara compatible es lo que un usuario real puede instalar, no un
   estado intermedio del árbol del motor.
3. Recién entonces se corta el tag del plugin, con la versión del motor
   verificada declarada en `package.json` y propagada a README,
   `docs/INTEGRATION.md`, la spec y la entrada del `CHANGELOG.md`.

Si el release del plugin **no** acompaña a uno del motor (una corrección propia), basta el checklist normal: el smoke test se corre contra la última versión publicada del motor, que sigue siendo la declarada como mínima.

## Después del tag

- Verificar que `/plugin marketplace add` + `/plugin install` resuelven la
  versión nueva en una máquina limpia.
- Si la entrada del changelog del motor menciona la disponibilidad del plugin,
  confirmar que el enlace apunta al tag correcto.
- Actualizar [`ROADMAP.md`](ROADMAP.md): las direcciones ya implementadas o
  descartadas se retiran del documento (el historial queda en git); las nuevas
  que surjan del release se incorporan a la sección correspondiente.

## Runbook ejecutable

Aplicación práctica del [Checklist de release](#checklist-de-release) de arriba: en lugar de pasos genéricos, cada fase lista los **comandos concretos** (PowerShell 7 sobre Windows 11) y la **comprobación** de cada paso.

Las fases asumen que el release del plugin **acompaña** a uno del motor. Si es un release correctivo propio (sin nuevo release del motor), las fases 1 y 2 se saltan — el smoke test se corre contra la versión del motor ya declarada como mínima.

### Convenciones y variables

Estas variables se reutilizan en varias fases; defínelas al inicio de la sesión de PowerShell. El primero en hacer el release las ajusta a su entorno:

```powershell
# Árbol de desarrollo del plugin.
$PLUGIN_DEV = (Get-Item .).FullName

# Directorio temporal para el clon limpio del E2E.
$PLUGIN_E2E = "$env:TEMP\evolutivex-agents-e2e"

# State dir del plugin (Windows): %LOCALAPPDATA%\evolutivex-agents.
$STATE_DIR = "$env:LOCALAPPDATA\evolutivex-agents"

# Versión del motor verificada (fuente única: package.json).
$MOTOR_VERSION = "v" + (Get-Content "$PLUGIN_DEV\package.json" | ConvertFrom-Json).engine.aiVoiceInterConnector

# (Opcional) Árbol del repo del motor, para las comprobaciones cruzadas.
$ENGINE_ROOT = "C:\ruta\a\AI-Voice-InterConnector"

# Atajo para invocar la CLI de control compilada.
function narrate-ctl { node "$PLUGIN_E2E\plugins\evolutivex-agents\dist\narrate-ctl.js" @args }
```

Notas de contrato que el runbook asume (verificado en código fuente):

- `narrate-ctl status` **no** reporta el daemon; el estado del daemon se consulta
  con `ai-voice-interconnector daemon status --json`.
- `narrate-ctl status` **nunca** imprime el valor de ninguna clave: solo muestra
  `clave de Gemini: configurada|ausente`.
- `narrate-ctl say` pasa el texto directo a `ai-voice-interconnector speech say --text ... --voice <voz> --daemon --json`
  (pipeline TTS + daemon), con la voz de `--voice` o la activa del último
  evento, y traduce un fallo del motor a su remedio; **no** ejercita la
  generación de mensaje (`local`/`llm`).
- `narrate-ctl status` muestra la voz activa según el último evento
  (la caché `active-voice`), no la de `/config`: tras cambiarla, se actualiza
  en el siguiente evento.
- `notification.log` (en `$STATE_DIR`) registra **cada entrega** de un toast
  (evento, resultado, duración y error) y los despachos fallidos; comparte la
  rotación de `worker.log`.
- `worker.log` (en `$STATE_DIR`) registra **solo errores** de narración, no qué
  proveedor se usó; la distinción `local` vs `llm` se verifica **por audible**.
  El CI verifica en cada push que `plugins/evolutivex-agents/dist/` es la compilación de `src/`
  (`npm run check-dist`), no solo en el pre-commit.
- **Versión instalada vs. `$MOTOR_VERSION`**: `ai-voice-interconnector version`
  imprime la versión del motor con o sin el prefijo `v`; contrasta quitando
  **solo** ese prefijo a ambos lados antes de comparar (Fase 2, paso 1b):

  ```powershell
  $reportada = ((ai-voice-interconnector version).Trim() -split '\s+')[-1] -replace '^v', ''
  $esperada  = $MOTOR_VERSION -replace '^v', ''
  if ($reportada -ne $esperada) {
    throw "Motor instalado $reportada, se esperaba $esperada ($MOTOR_VERSION)."
  }
  ```

### Fase 1 — Verificar que el motor publicado es el correcto

El plugin se verifica contra la **última versión publicada del motor**, no contra su árbol de desarrollo (regla «primero el motor, después el plugin»). Esta fase confirma que el release del motor ya está disponible públicamente.

```powershell
# 1a. El GitHub Release expone los assets esperados (los binarios por
#     plataforma + SHA256SUMS.txt).
gh release view $MOTOR_VERSION --repo CristianRojas-SoftwareEngineer/AI-Voice-InterConnector

# Comprobación: la versión $MOTOR_VERSION figura como la más reciente
# en GitHub Releases, con sus artefactos por plataforma publicados.
```

### Fase 2 — Smoke test contra el motor publicado

Corresponde al paso 6 del [Checklist de release](#checklist-de-release). Es un **E2E audible en Windows 11 (PowerShell 7)**: quien corta el release lo ejecuta personalmente.

#### Paso 1 — Instalar y aprovisionar el motor publicado

```powershell
# 1a. Instalar el motor con el instalador publicado en la release
#     $MOTOR_VERSION (asset install.ps1 para Windows; install.sh es el de
#     Linux/macOS). Encadena setup automáticamente. Antes de descargar,
#     comprueba que el asset existe en esa release.
$release = gh release view $MOTOR_VERSION --repo CristianRojas-SoftwareEngineer/AI-Voice-InterConnector --json assets | ConvertFrom-Json
if ('install.ps1' -notin @($release.assets.name)) {
  throw "La release $MOTOR_VERSION no publica el asset install.ps1."
}
irm "https://github.com/CristianRojas-SoftwareEngineer/AI-Voice-InterConnector/releases/download/$MOTOR_VERSION/install.ps1" | iex

# 1b. Comprobación: el CLI reporta la versión correcta.
ai-voice-interconnector version

# 1c. Aprovisionar los modelos (idempotente; el instalador ya lo encadena).
#     La descarga es anónima: ignora HF_TOKEN. Un model_unavailable (exit 1)
#     no se resuelve reintentando; un network_error (exit 20) sí.
ai-voice-interconnector setup

# 1d. Comprobación: doctor sano = exit 0 con failed vacío. El reporte es un
#     único objeto JSON y no tiene campo "status": un veredicto negativo sale
#     con exit 1 y failed no vacío (mismo reporte).
$doctor = ai-voice-interconnector doctor --json | ConvertFrom-Json
$ok = ($LASTEXITCODE -eq 0 -and @($doctor.failed).Count -eq 0)
$ok
#     Debe imprimir: True
if (-not $ok) { throw "doctor no está sano (failed: $($doctor.failed -join ', '))." }
```

#### Paso 2 — Dejar el daemon en marcha

```powershell
ai-voice-interconnector daemon start
# Comprobación: el daemon queda running. La clave es la cadena "daemon"; no
# existe el booleano "running". Nota: daemon status sale 0 en el caso normal;
# 1 (`daemon_error`) o 5 (`daemon_unreachable`) si el sondeo de salud falla.
# Un "stopped" o "degraded" con exit 0 es un estado válido, no un error.
ai-voice-interconnector daemon status --json | ConvertFrom-Json | ForEach-Object { $_.daemon -eq "running" }
#     Debe imprimir: True
```

#### Paso 3 — Clonar el plugin en un directorio limpio

No uses el árbol de desarrollo para el E2E: clona una copia fresca. Este smoke
se ejecuta **antes de publicar** el release del plugin, así que el clon sale de
la **ruta local** del repositorio de desarrollo (`$PLUGIN_DEV`): en ese momento
los cambios **aún no están en GitHub** y un clon remoto no los contendría. El
clon desde GitHub
(`git clone https://github.com/CristianRojas-SoftwareEngineer/EvolutiveX-Agents`)
corresponde al smoke de una **release ya publicada**, no a éste.

```powershell
# Clon siempre fresco y fijado al commit actual del árbol de desarrollo: uno
# previo en $PLUGIN_E2E se descarta (podría ser de otro commit, o ni siquiera
# contener cambios aún sin commitear del origen). El commit del smoke queda
# en $smokeCommit: la Fase 3 lo graba en la anotación del tag y lo contrasta
# antes del push; tras el push, el job verify-release-tag de CircleCI repite
# la misma comprobación contra el tag publicado.
$smokeCommit = (git -C $PLUGIN_DEV rev-parse HEAD).Trim()
if (Test-Path $PLUGIN_E2E) { Remove-Item -Recurse -Force $PLUGIN_E2E }
# Smoke previo a publicar: clon local, porque los cambios aún no están en GitHub.
# Para el smoke de una release ya publicada, clona en su lugar desde GitHub:
#   git clone https://github.com/CristianRojas-SoftwareEngineer/EvolutiveX-Agents $PLUGIN_E2E
git clone "$PLUGIN_DEV" $PLUGIN_E2E
if ((git -C $PLUGIN_E2E rev-parse HEAD).Trim() -ne $smokeCommit) {
  throw "El clon de smoke no está en el commit $smokeCommit."
}
# Comprobación: el dist/ compilado existe (es lo que ejecutan los hooks).
Test-Path "$PLUGIN_E2E\plugins\evolutivex-agents\dist\narrate-ctl.js"
Test-Path "$PLUGIN_E2E\plugins\evolutivex-agents\dist\notification-hook.js"
```

#### Paso 4 — Comprobación base (sin sesión de Claude)

Valida el pipeline TTS + daemon y el canal de notificaciones de escritorio de forma aislada. No requiere claves.

```powershell
narrate-ctl status                    # preferencias: /config → evolutivex-agents.*; clave de Gemini: ausente
node "$PLUGIN_E2E\plugins\evolutivex-agents\dist\notification-register.js" --install
node "$PLUGIN_E2E\plugins\evolutivex-agents\dist\notification-register.js" --status
node "$PLUGIN_E2E\plugins\evolutivex-agents\dist\notification-cli.js" --event-type SessionStart --message "Prueba visual E2E" --silent
# La clave es la cadena "daemon"; "stopped" con exit 0 no es error; un exit 1/5 sí lo es: el sondeo falló (ver paso 2).
ai-voice-interconnector daemon status --json | ConvertFrom-Json | ForEach-Object { $_.daemon -eq "running" }
narrate-ctl say "Prueba de audio local"
# Comprobación AUDIBLE y VISUAL: se escucha la frase en español y aparece el toast con branding EvolutiveX Agents.
```

#### Paso 5 — Verificación completa por superficie del contrato (audible y visual)

Cada ítem deja el entorno en la condición indicada, dispara la narración y los toasts de escritorio, y **escucha y observa** el resultado. El plugin registra **cinco hooks de narración** (vía `plugins/evolutivex-agents/dist/narrate-hook.js`) y **doce perfiles de notificación de escritorio** (vía `plugins/evolutivex-agents/dist/notification-hook.js`, ver `plugins/evolutivex-agents/hooks/hooks.json`). En voz, solo `Stop` cambia entre modos (única ruta dinámica que enruta al LLM); las otras cuatro superficies reproducen siempre su aviso pre-sintetizado, en `local` y en `llm` por igual. El smoke test debe ejercitar **las cinco superficies de voz** en modo `local`, confirmar los toasts visuales silenciosos y, en `llm`, verificar que `Stop` se oye distinto (parafraseado) y que el resto suena idéntico a `local`.

```powershell
# Lanzar Claude Code con el plugin del clon limpio (se abre por ítem).
claude --plugin-dir "$PLUGIN_E2E\plugins\evolutivex-agents"
```

- **(A) Las cinco superficies en modo `local` (sin claves):**
  1. Con `evolutivex-agents.messageMode` en `local` en `/config` y sin claves
     definidas, antes de `claude`:
     ```powershell
     narrate-ctl status
     ```
  2. En la sesión de Claude, dispara **cada una** de las cinco superficies y
     confirma **por audible** que suena una locución en español, con el texto
     **limpio** (sin markdown, sin bloques de código ni URLs):
     - **`UserPromptSubmit`** — envía un prompt simple.
     - **`Stop`** — el asistente termina su turno. En modo `local` el texto ya
       **no** es casi textual: es la lectura de las **dos primeras oraciones**
       de la prosa del turno, con el cuerpo de los bloques de código descartado.
       No debe sonar código.
     - **`SubagentStop`** — lanza un subagente que concluya.
     - **`StopFailure`** — fuerza un fallo de turno.
     - **`Notification`** — deja una petición de permiso en espera.
  3. **Comprobación:** para las cuatro superficies de anuncio fijo, el texto
     narrado es limpio y casi textual; para `Stop` en modo `local`, son las dos
     primeras oraciones en prosa.

- **(B) Las superficies clave en modo `llm` (con `GEMINI_API_KEY`):**
  1. Define la clave en el entorno de la sesión de PowerShell:
     ```powershell
     $env:GEMINI_API_KEY = "<tu-clave-gemini>"
     ```
  2. Fija `evolutivex-agents.messageMode` en `llm` en `/config` y confirma la
     clave:
     ```powershell
     narrate-ctl status        # clave de Gemini: configurada
     ```
  3. Lanza Claude desde esa misma sesión y dispara **`Stop`** — es la única
     superficie que enruta al LLM.
  4. **Comprobación:** la locución de `Stop` suena **parafraseada** (Gemini),
     distinta del resumen local determinista. `UserPromptSubmit`,
     `SubagentStop`, `StopFailure` y `Notification` no tienen paráfrasis que
     verificar: siempre reproducen su aviso pre-sintetizado, sin LLM, igual que en
     modo `local`.
  5. Diagnóstico:
     ```powershell
     Get-Content "$STATE_DIR\worker.log" -Tail 30
     ```

- **(C) `narrate-ctl status` no expone claves:**

  ```powershell
  $env:GEMINI_API_KEY = "<tu-clave-gemini>"
  narrate-ctl status        # muestra "configurada", NO el valor
  Remove-Item Env:\GEMINI_API_KEY
  narrate-ctl status        # muestra "ausente"
  ```

- **(D) Aviso de `SessionStart` sin motor en el `PATH`:**
  1. Quita el directorio del binario del `PATH` para la sesión:
     ```powershell
     $env:PATH = ($env:PATH -split ';' | Where-Object {
       $_ -and ($_ -notmatch 'ai-voice-interconnector') } ) -join ';'
     ```
  2. Abre Claude desde esa sesión. Debe aparecer el aviso **sin bloquear** la
     sesión.
  3. Restaura el `PATH`:
     ```powershell
     $env:PATH = [System.Environment]::GetEnvironmentVariable("PATH","Machine") +
                 ";" + [System.Environment]::GetEnvironmentVariable("PATH","User")
     ```

- **(E) Aviso no bloqueante de `SessionStart` con un check de instalación
  fallido:** una copia no registrada de la instalación (canal `unmanaged`)
  antepuesta en el `PATH` hace fallar `install_receipt` y/o `path_*` sin tocar
  los recursos. Se usan solo comandos oficiales del motor; no se tocan pidfiles
  ni datos.

  ```powershell
  ai-voice-interconnector daemon stop
  $installDir = (ai-voice-interconnector doctor --json | ConvertFrom-Json).install.dir
  $copy = Join-Path $env:TEMP "avi-unmanaged"
  Copy-Item -Recurse -Force $installDir $copy   # directorio completo: incluye la librería ONNX Runtime
  $env:PATH = "$copy;$env:PATH"
  ai-voice-interconnector doctor --json | ConvertFrom-Json | Select-Object -ExpandProperty failed
  # Debe listar solo install_receipt y/o path_* (nunca models_provisioned ni onnx_runtime).
  claude --plugin-dir "$PLUGIN_E2E\plugins\evolutivex-agents"
  # Comprobación: aparece el aviso de chequeos de instalación SIN bloquear la sesión y,
  # tras unos segundos, `ai-voice-interconnector daemon status --json` informa "running".
  ai-voice-interconnector daemon stop
  $env:PATH = [System.Environment]::GetEnvironmentVariable("PATH","Machine") + ";" +
              [System.Environment]::GetEnvironmentVariable("PATH","User")
  Remove-Item -Recurse -Force $copy
  ai-voice-interconnector daemon start
  ```

- **(F) Pista por `reason` en `worker.log`:** el label exacto del acuse se toma
  de la salida de `presynth` del runbook (forma `voice-user-prompt-submit`).

  ```powershell
  ai-voice-interconnector speech play --label etiqueta-inexistente --json
  # Exit 3 y {"error": ..., "reason": "speech_not_found"} en stdout.
  ai-voice-interconnector speech remove --label voice-user-prompt-submit
  # En una sesión de Claude, envía un prompt (UserPromptSubmit no suena).
  Get-Content "$STATE_DIR\worker.log" -Tail 5
  # Debe contener: speech play salió con código 3 (speech_not_found: ... narrate-ctl presynth --voice default)
  narrate-ctl presynth   # restaura el anuncio
  ```

- **(G) Transcript enriquecido:** en `/config`, activa
  `evolutivex-agents.enhancedTranscript`. En la sesión, envía un prompt que
  use una herramienta y lance un subagente. **Comprobación:** cada bloque
  aparece en su recuadro con la hora de inicio y, al pie, la duración; mientras
  corre la herramienta, su contador avanza cada segundo; ctrl+o muestra la vista
  expandida con los mismos recuadros; tras salir, `claude --plugin-dir
"$PLUGIN_E2E\plugins\evolutivex-agents" --resume` muestra las mismas horas y duraciones. Al terminar,
  desactiva la opción y comprueba que el transcript vuelve a ser el nativo.

- **(H) Rotación de `worker.log`:**

  ```powershell
  fsutil file createnew "$STATE_DIR\worker.log" 600000
  ai-voice-interconnector speech remove --label voice-user-prompt-submit
  # En una sesión de Claude, envía un prompt (el acuse falla y escribe en worker.log).
  Get-ChildItem "$STATE_DIR\worker.log*" | Select-Object Name, Length
  # Debe haber worker.log.1 (~600000 bytes) y un worker.log nuevo con la línea del fallo.
  narrate-ctl presynth   # restaura el anuncio
  ```

- **(I) Clonado y voz activa:** usa un WAV de prueba de unos 10 s. Si ya
  existe una voz `custom`, añade `--force` (la reemplaza).

  ```powershell
  narrate-ctl voice clone --display-name "Smoke" "<ruta al WAV>"
  # Exit 0: seis anuncios pre-sintetizados y la indicación de elegir custom en /config → evolutivex-agents.voice.
  narrate-ctl voice list   # custom «Smoke» (tu voz); default, ryan y vivian marcadas como fábrica
  narrate-ctl voice clone --display-name "Smoke" "<otro WAV>" --force
  # Exit 0: «Locuciones anteriores borradas: …» nombra los seis anuncios de la voz anterior y se re-sintetizan con la nueva.
  ```

  1. En el selector de `/config` → `evolutivex-agents.voice`, elige `custom` y
     envía un prompt. **Comprobación:** el acuse y el `Stop` suenan con la voz
     clonada, y `narrate-ctl status` muestra `voz activa: custom «Smoke»`.
  2. `narrate-ctl say "Prueba de voz"` (sin `--voice`) suena con la voz
     clonada.
  3. Vuelve a `default` en `/config`, borra la voz de prueba y vuelve a elegir
     `custom`:

     ```powershell
     narrate-ctl voice remove custom --yes   # informa las locuciones borradas
     ```

     Envía dos prompts. **Comprobación:** llega una sola notificación de
     escritorio con «La voz custom todavía no está clonada; clónala con
     /evolutivex-agents:voice clone…», no una por prompt.

     Detén el daemon y abre una sesión nueva:

     ```powershell
     ai-voice-interconnector daemon stop
     ```

     **Comprobación:** `SessionStart` avisa de que `custom` todavía no está
     clonada y termina con «El daemon se arrancó precalentando default, sin
     cambiar la voz de la narración.»; `ai-voice-interconnector daemon status
--json` muestra el daemon corriendo. Vuelve a `default`.

Esta fase requiere verificación humana (audible) y no se automatiza por completo.

### Fase 3 — Cortar el release del plugin

Confirmado el smoke test de la Fase 2, se ejecuta el [Checklist de release](#checklist-de-release) completo. Se corre en el **árbol de desarrollo**.

```powershell
# 1. Confirmar la versión del motor declarada en package.json, README, INTEGRATION.md y CHANGELOG.md.
Select-String -Path "$PLUGIN_DEV\package.json","$PLUGIN_DEV\README.md","$PLUGIN_DEV\docs\INTEGRATION.md","$PLUGIN_DEV\CHANGELOG.md" `
  -Pattern ($MOTOR_VERSION -replace '^v','')

# 2. Bump de versión triple a X.Y.Z en package.json, el manifiesto del plugin
#    y el lockfile (package.json manda: el lock se sincroniza desde él).
$V = Read-Host "Versión del plugin (ej. 0.4.0)"
(Get-Content "$PLUGIN_DEV\package.json") `
  -replace '(?<="version":\s*")[^"]+', $V | Set-Content "$PLUGIN_DEV\package.json"
npm install --package-lock-only --ignore-scripts --prefix $PLUGIN_DEV
(Get-Content "$PLUGIN_DEV\plugins\evolutivex-agents\.claude-plugin\plugin.json") `
  -replace '(?<="version":\s*")[^"]+', $V | Set-Content "$PLUGIN_DEV\plugins\evolutivex-agents\.claude-plugin\plugin.json"
Select-String -Path "$PLUGIN_DEV\package.json","$PLUGIN_DEV\package-lock.json","$PLUGIN_DEV\plugins\evolutivex-agents\.claude-plugin\plugin.json" `
  -Pattern '"version"'

# 3. Cortar el changelog: editar CHANGELOG.md manualmente.

# 4. Verificar plugins/evolutivex-agents/dist/ y la identidad publica del plugin.
Push-Location $PLUGIN_DEV
npm run check-dist
npm run typecheck
npm test
# Mismo gate que el job validate-manifest del CI: rechaza los nombres de plugin
# reservados por Anthropic y los que no son kebab-case.
claude plugin validate --strict .
claude plugin validate --strict ./plugins/evolutivex-agents
Pop-Location

# 5. Verificar referencias cruzadas con el motor.
Select-String -Path "$PLUGIN_DEV\README.md","$PLUGIN_DEV\docs\INTEGRATION.md" `
  -Pattern $MOTOR_VERSION
# Lado del motor (si está clonado en $ENGINE_ROOT con checkout del tag $MOTOR_VERSION):
#   Select-String -Path "$ENGINE_ROOT\docs\CLI\CONTRACT.md" -Pattern '^## 12\.' -Context 0,50
#   (§12 Contratos externos — sección El integrador de narración: la tabla de
#   superficies del motor que consume el plugin; en GitHub, la misma sección vive en
#   https://github.com/CristianRojas-SoftwareEngineer/AI-Voice-InterConnector/blob/$MOTOR_VERSION/docs/CLI/CONTRACT.md#12-contratos-externos)

# 6. Commit, tag y push. Antes de publicar, ata el tag al smoke: entre el
#    commit probado ($smokeCommit, Fase 2) y el del tag solo puede haber el
#    bump de versión y el changelog; cualquier otro archivo aborta el corte.
#    El tag es anotado y su mensaje lleva smoke:<sha>: es la identidad que el
#    job verify-release-tag de CircleCI verifica tras el push.
Push-Location $PLUGIN_DEV
git add -A
git commit -m "release: v$V"
git tag -a "v$V" -m "smoke:$smokeCommit"
$tocados = git diff --name-only $smokeCommit "v$V`^{commit}"
$permitidos = @("package.json", "package-lock.json", "plugins/evolutivex-agents/.claude-plugin/plugin.json", "CHANGELOG.md")
$extra = @($tocados | Where-Object { $_ -notin $permitidos })
if ($extra.Count -gt 0) {
  throw "El tag difiere del commit del smoke en archivos no permitidos: $($extra -join ', '). Revisa antes de pushear (revierte con: git tag -d `"v$V`")."
}
Write-Host "Smoke ($smokeCommit) ↔ tag v$V: solo bump y changelog difieren."
git push origin main "v$V"
Pop-Location
git tag --list "v$V"
git ls-remote --tags origin "v$V"
```

### Fase 4 — Verificación posterior al corte

```powershell
# 1. Resolución desde una máquina limpia.
#    Comandos dentro de Claude Code:
#      /plugin marketplace add CristianRojas-SoftwareEngineer/EvolutiveX-Agents
#      /plugin install evolutivex-agents@EvolutiveX-Agents

# Comprobación: el tag está publicado.
git ls-remote --tags https://github.com/CristianRojas-SoftwareEngineer/EvolutiveX-Agents "v$V"

# 2. Actualización desde la versión previa (con la versión anterior aún
#    instalada en esta máquina):
#      claude plugin update evolutivex-agents@EvolutiveX-Agents
#    Comprobación: `claude plugin list` muestra la versión nueva, el directorio
#    de caché de la versión nueva no contiene `node_modules/` (el paquete del
#    plugin no lleva `package.json` propio) y, en Windows,
#    `node "${CLAUDE_PLUGIN_ROOT}/dist/notification-register.js" --status`
#    sigue en `registered` sin reconciliación alguna.

# 3. Desinstalación limpia (en la máquina o clon de prueba):
#      /evolutivex-agents:uninstall
#    Comprobación: `claude plugin list` ya no muestra el plugin, el _state dir_
#    no existe y, en Windows, el registro AUMID quedó revocado.

# 4. Si el changelog del motor menciona el plugin, confirmar que el enlace
#    apunta al tag correcto.
Select-String -Path "$ENGINE_ROOT\CHANGELOG.md" -Pattern "Agent[ -]Voice-InterConnector"

# 5. Actualizar ROADMAP.md: retirar las direcciones cerradas y añadir las que
#    surjan de este release.
```
