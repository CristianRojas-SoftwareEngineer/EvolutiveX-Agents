---
description: Installs and configures AI Voice-InterConnector (binary + models + daemon) and enables this plugin's voice narration and desktop notifications. Guided, cross-platform and idempotent procedure.
argument-hint: "(no arguments)"
---

# Guided installation of EvolutiveX Agents (voice narration and desktop notifications)

You are the assistant guiding the user through getting the **EvolutiveX Agents** plugin (`evolutivex-agents`) operational: installing the **AI Voice-InterConnector** engine, downloading its models, getting the daemon ready and enabling both voice narration and desktop notifications (including the AUMID registration on Windows). Run this procedure step by step with the shell tool, **reporting before each action** and asking for confirmation before downloading or installing anything. Always respond to the user in Spanish.

## Rules of conduct (mandatory)

- **Detect the operating system first** and use the right commands (bash on
  Linux/macOS, PowerShell on Windows). Do not assume the OS.
- **Idempotent**: each step must check whether it is already satisfied and skip it if
  so. It is safe to re-run the complete command.
- **Never** run destructive actions or use `sudo`. AI Voice-InterConnector is installed
  at user level.
- **Never handle API keys in the chat** (they would end up in the transcript). For the
  key, guide the user to define the `GEMINI_API_KEY` environment variable.
- If a step requires a manual user action (graphical installer,
  restarting the terminal for the PATH),
  **stop and explain** clearly what they must do before continuing.
- At the end, **verify** that everything works with a real test narration.

---

## Step 0 — Diagnose the current state

1. Check whether the CLI is already on the PATH:
   - Linux/macOS: `command -v ai-voice-interconnector`
   - Windows: `where ai-voice-interconnector` (or `Get-Command ai-voice-interconnector`)
2. If **present**, run `ai-voice-interconnector doctor --json` and analyze the JSON:
   it emits a single object with `checks: {name, ok, detail}[]` and `failed: string[]` (the
   names of the failed checks; empty = healthy). With this you know what is really missing:
   - **Exit `0`** with `failed` empty → all checks pass: the engine is ready;
     jump to **Step 3** (daemon), then **Step 4** (presynthesis) and **Step 6** (verification).
   - **Exit `1`** with `failed` non-empty → review which checks fail (the report is
     the SAME, with no error object behind it):
     - **Resources**: `models_provisioned` → jump to **Step 2** (`setup`);
       `onnx_runtime` → reinstall with **Step 1**. Without them narration does not
       work and the `SessionStart` hook does not raise the daemon.
     - **Installation or lifecycle**: `install_receipt`, `path_resolves`,
       `path_duplicates`, `pending_artifacts` or an unknown check → the engine
       can narrate; report the names and the `detail` to the user, point them to
       `ai-voice-interconnector doctor --json` and continue with **Step 3**.
       Never run `doctor --repair` on your own. While they keep failing,
       `SessionStart` shows a warning in each session, without blocking it and
       still raising the daemon.
   - **Exit `1`** with a `reason: "doctor_failed"` object → the doctor command failed
     (not the verdict): re-run it before continuing.
3. If **not present**, continue to **Step 1**.

Summarize for the user in one sentence what you found and what you are going to do.

## Step 1 — Install the AI Voice-InterConnector binary (native installer per OS)

Use the native installer for the OS. The current release publishes the `install.sh` (Linux and macOS) and `install.ps1` (Windows) installers, plus the per-platform binaries and `SHA256SUMS.txt`. Each one downloads
the binary, adds it to the user's PATH (no `sudo`) and chains `setup`
automatically:

- **Linux** and **macOS**:

  ```bash
  curl -fsSL https://github.com/CristianRojas-SoftwareEngineer/AI-Voice-InterConnector/releases/latest/download/install.sh | sh
  ```

- **Windows** (PowerShell):

  ```powershell
  irm https://github.com/CristianRojas-SoftwareEngineer/AI-Voice-InterConnector/releases/latest/download/install.ps1 | iex
  ```

After installing by any route, **verify**: `ai-voice-interconnector version`. If the command is not found, the PATH probably has not been reloaded yet: tell the user to open a new terminal (or restart Claude Code) and resume.

## Step 2 — Download the models

```bash
ai-voice-interconnector setup
```

`setup` provisions the selection of **six models** (idempotent; the Step 1 installer already chains it, so this normally only confirms the state):

- `qwen3-tts-0.6b` (CustomVoice) and `qwen3-tts-0.6b-base` (Base): the **Base model is
  required by cloned voices**, including the factory `default` voice.
- `opus-mt-es-en` and `opus-mt-en-es` (translation) and `parakeet-tdt-v3` (STT).
- `dpdfnet8` (noise cleanup): optional for starting the daemon and needed for operations that request `--denoise`.

Warnings to communicate:

- The complete selection needs roughly **5.9 GB** of download and can take a while.
- The download is **anonymous**: the models are public Hugging Face
  repositories, no account is needed and `setup` ignores `HF_TOKEN` and the `huggingface-cli login` token. Respect `HF_ENDPOINT`, `HF_HUB_CACHE` and `HF_HOME`.
- If `setup` fails, distinguish the cause by the code or by the `reason` of
  `ai-voice-interconnector setup --json`: `network_error` (exit `20`, network or
  server) is resolved by retrying `setup`; `model_unavailable` (exit `1`,
  Hugging Face rejected a pinned model) is **not** resolved by retrying: an
  engine version that pins the model again is needed (update the engine with
  **Step 1**).

## Step 3 — Get the daemon running

The plugin narrates with `speech say --daemon`, which **uses the daemon and fails if it is not up** (it does not start it by itself). The daemon keeps the model in memory, so each narration starts sounding in about a second and plays while the engine synthesizes it.

```bash
ai-voice-interconnector daemon start
ai-voice-interconnector daemon status
```

Explain that the daemon stays alive in the background and survives closing Claude Code (not a machine reboot). After a reboot no manual action is needed: the plugin's `SessionStart` hook raises it again by itself in the first new session (whenever narration is enabled and the model is cached). Starting it during installation is only to have it warm right now.

## Step 4 — Presynthesize the announcements

With the daemon just raised (exact precondition of this step), presynthesize the plugin's static announcements — the `UserPromptSubmit` acknowledgement («Procesando con Claude», "Processing with Claude") and the per-event fallbacks — so that on each turn they play instantly with `speech play`, with no model or daemon:

```bash
node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" presynth
```

Before running it, ask the user whether they also want to presynthesize the announcements of the factory `ryan` and `vivian` voices, so they can later pick them in `/config` → `evolutivex-agents.voice` with no extra steps. Each one takes about 1 minute and occupies about 1 MB in the engine store. If they decline, run only the command above. If they accept, run the three commands **in this order**, each with the shell tool timeout at 600000 ms:

```bash
node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" presynth --voice ryan
node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" presynth --voice vivian
node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" presynth
```

The daemon keeps loaded only the last voice it synthesized with, which is why `default` goes last: on a new installation it stays warm for narration. On a reinstall, `default`'s announcements already exist and `presynth` does not resynthesize them, so the daemon can be left holding another voice (for example, `vivian`) and the first narration with `default` can take a few seconds longer while it reloads it.

Interpret each command's result:

- **Exit `0`** → all announcements were presynthesized. With `--skip-existing`
  (the default in `presynth` without `--force`), `speech synthesize` exits with `0` and
  `status: "skipped"` on already existing labels: it is safe to repeat the command.
- **Final exit ≠ `0`** → some announcement failed. The output prints the engine's internal
  code (`5`, `4`, …) as an engine reference, **not as a plugin diagnosis**:
  a failure code alone does not prove the sidecar is corrupt.
  - `5` (daemon down) → go back to **Step 3** and retry.
  - `4` (missing model) → go back to **Step 2** (`ai-voice-interconnector setup`) and
    retry.
  - If a specific utterance was damaged or outdated, delete **only that**
    label with `ai-voice-interconnector speech remove --label <label> [--voice <voice>]`
    and re-run `presynth`. Do not use `cleanup --all` or `cleanup --synthetic-speech`
    as the first remedy.

## Step 4b — Clone your voice (optional)

With `default` already presynthesized, ask the user whether they want narration to use **their own voice**. If not, continue to **Step 5**: `default` is ready and functional.

If they accept, follow the `clone` flow of the `/evolutivex-agents:voice` command (reference and privacy explanation, confirmation, shell tool timeout at 600000 ms and `--duration 10` for the microphone):

```bash
node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" voice clone --display-name "<name>" "<path.wav>"
node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" voice clone --display-name "<name>" --mic --duration 10
```

The voice is stored as `custom`, the only own voice; `--display-name` (optional) gives it a display name, for example the user's own. On exit `0`, the voice is cloned with its announcements presynthesized: tell the user to pick `custom` in the `/config` → `evolutivex-agents.voice` selector. From the next event, narration uses that voice.

## Step 5 — Enable narration, desktop notifications and, optionally, LLM mode

1. Make sure both voice narration and desktop notifications are on and review the state:
   - In `/config`, set `evolutivex-agents.voiceEnabled` and `evolutivex-agents.notificationsEnabled` to `true`.

   Verify with:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" status
   ```

2. **On Windows**, idempotently register the `EvolutiveX.Agents` AUMID and the Start Menu shortcut so toasts show the name `EvolutiveX Agents` and its icon in the header (at user level in `HKCU` and `%APPDATA%`, no `sudo` or administrator privileges):

   ```powershell
   node "${CLAUDE_PLUGIN_ROOT}/dist/notification-register.js" --install
   node "${CLAUDE_PLUGIN_ROOT}/dist/notification-register.js" --status
   ```

   `--install` materializes the icons and the SnoreToast executable in the _state dir_'s `branding/` and points the Registry and the `.lnk` to those stable copies, so plugin updates do not invalidate the registration; this step is only needed to register it for the first time, repair it by hand or check its state.

   On Linux and macOS this step is not needed (the native notifier applies the icon directly).

3. **Voice message mode** (ask the user their preference):
   - `local` (default, 100 % offline, simple messages): in `/config`, set `evolutivex-agents.messageMode` to `local`.
   - `llm` (richer messages via the Gemini free tier): in `/config`, set `evolutivex-agents.messageMode` to `llm`.
4. If they pick `llm`, **warn about privacy**: session content leaves
   toward Google (Gemini). The key is the user's; guide them to define it by
   environment variable, never writing it in the chat:
   - `GEMINI_API_KEY` (Gemini free tier). It is read only from the environment; the plugin never
     stores it on disk.
   - Windows (PowerShell, current session): `$env:GEMINI_API_KEY = "..."`.
     Persistent: `setx GEMINI_API_KEY "..."` or System Properties →
     Environment Variables.
   - Linux/macOS (current session): `export GEMINI_API_KEY=...`. Persistent:
     add the `export` to `~/.bashrc` or `~/.zshrc`.
   - If the variable is defined persistently, a new terminal must be opened
     or Claude Code restarted for the session to inherit it. With no key,
     `llm` degrades to `local` in practice.

## Step 6 — End-to-end verification

1. Final diagnosis: `ai-voice-interconnector doctor --json`. Confirm exit `0` with
   `failed: []` (all `checks` entries with `ok: true`). If only
   installation checks fail (`install_receipt`, `path_*`, `pending_artifacts`), narration
   works anyway: apply the **Step 0** distinction.
2. Real test narration (audio must sound):

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" say "La narración por voz quedó lista"
   ```

3. Playback of a presynthesized announcement (verifies the `speech play` path that
   `UserPromptSubmit` will use): take a label from the Step 4 output (for example the
   `UserPromptSubmit` one, shaped as a fixed slug like `voice-user-prompt-submit`) and
   play it with the active voice (`default`, or the one cloned in **Step 4b** if
   the user already set it in `/config`):

   ```bash
   ai-voice-interconnector speech play --label <announcement-label> --voice <voice> --json
   ```

   The announcement must sound with exit `0`. Exit `3` has four causes, which the
   JSON `reason` field distinguishes: `speech_not_found` (announcement not
   presynthesized for that voice → `narrate-ctl.js presynth --voice <voice>`);
   `voice_not_found` (the voice does not exist → check `narrate-ctl.js voice list` and
   pick another in `/config` → `evolutivex-agents.voice`); `no_output_device` (the system has no
   default audio output → configure it;
   `ai-voice-interconnector devices` shows it); `audio_backend_unavailable`
   (the system's audio backend is missing, on Linux ALSA/`libasound.so.2`). Exit
   `1` with `playback_failed` is a playback failure.

4. Test desktop notification (verifies the native visual channel):

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/dist/notification-cli.js" --event-type SessionStart --message "Notificaciones de escritorio listas" --silent
   ```

   Ask the user whether they heard the utterances and saw the desktop notification. If the audio did not sound:
   - Reconfirm the daemon is `running` (Step 3).
   - Review `worker.log` in the state dir (`narrate-ctl.js status` gives the path):
     every `speech play` or `speech say` failure is recorded there with its code and,
     if the engine reported a known `reason`, with its cause and remedy.

## Close

Confirm to the user, in a few sentences, that from now on **every Claude Code session will narrate by voice and emit desktop notifications automatically**: the `SessionStart` hook checks the environment and raises the daemon if needed; the voice channel narrates `UserPromptSubmit`, `Stop`, `SubagentStop`, `StopFailure` and `Notification`, while the notifications channel shows silent toasts with their own icon on the 12 lifecycle events independently of the voice engine. The daemon re-raises itself in the first session after a reboot (`SessionStart` hook), so there is no manual maintenance. Remind them of the on-demand controls of the `/evolutivex-agents:narrate` skill (`status`, `say` and `presynth`); preferences are changed in `/config` → `evolutivex-agents.*`. Tell them they can narrate with **their own voice**: clone it with `/evolutivex-agents:voice clone` (or clone it in **Step 4b**) and activate it in `/config` → `evolutivex-agents.voice`; to return to the default, set `default`. Also tell them about the **enriched transcript** (start time, duration and live counters in each transcript block), off by default, enabled in `/config` → `evolutivex-agents.enhancedTranscript`.

Also mention presynthesized announcement maintenance: if the utterances in the engine store are deleted (`<data_dir>/speech/<voice>/<label>.wav`), just re-run `node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" presynth` with the daemon warm (it is idempotent; current announcements are not resynthesized). Note that `--synthetic-speech` is a `cleanup` category, not a folder. Because labels are fixed slugs, if in a plugin update the **phrase** of an announcement changes, plain `presynth` does not detect it (the label did not change): force the overwrite with `node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" presynth --force`.
