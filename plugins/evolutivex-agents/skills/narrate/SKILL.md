---
name: narrate
description: Shows the state of EvolutiveX Agents voice narration, narrates text on demand, presynthesizes the announcements and manages the voices (clone, list, delete and activate); explains that preferences (narration, active voice, desktop notifications, generation mode and enriched transcript) are changed in /config. Use it when the user asks to "léeme esto en voz alta" ("read this aloud to me"), "narra ...", "activa/desactiva la narración", "activa/desactiva las notificaciones de escritorio", "cambia el modo de narración", "clona mi voz", "qué voces tengo", "usa mi voz", "vuelve a la voz predeterminada", "borra mi voz", or asks about the plugin state or configuration, or asks to uninstall it or clean its data.
---

# Voice narration and notifications with EvolutiveX Agents

This skill operates the **EvolutiveX Agents** plugin (`evolutivex-agents`), which narrates session activity by voice through AI Voice-InterConnector and emits native desktop notifications. **Per-turn automation** is handled by the hooks (not this skill); here we cover **conscious use**: status, on-demand narration, presynthesis and voices, plus explaining where preferences are changed. Operations go through a single control script. Always respond to the user in Spanish.

```
node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" <command> [args]
```

Run that command with the shell tool. It is cross-platform (Node is already present as Claude Code's runtime) and does not require AI Voice-InterConnector to be provisioned except for `say`, `presynth` and `voice`.

## Commands

| User intent                     | Command                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| See the status                  | `narrate-ctl.js status`                                                                    |
| Narrate a text now              | `narrate-ctl.js say [--voice <name>] "text to narrate"`                                    |
| Presynthesize the announcements | `narrate-ctl.js presynth [--voice <name>]` (`--force` to re-sync)                          |
| See the voices                  | `narrate-ctl.js voice list`                                                                |
| Clone your voice (`custom`)     | `narrate-ctl.js voice clone [--display-name "<name>"] (<path.wav> \| --mic --duration 10)` |
| Delete a cloned voice           | `narrate-ctl.js voice remove <voice> --yes`                                                |
| Clean up before uninstalling    | `narrate-ctl.js teardown` (or follow `/evolutivex-agents:uninstall`)                       |

After `status`, summarize the output without dumping paths unless the user asked for them. `status` does not show preferences, because the shell tool does not receive `/config` values, but it does show the **active voice** according to the last event. `say` and `presynth` use that same voice without `--voice`, and report where it came from. To uninstall completely, follow the `/evolutivex-agents:uninstall` command flow (it runs `teardown`, asks about the engine daemon and unregisters the plugin).

## Voices

To **clone, list or delete** voices, follow the `/evolutivex-agents:voice` command flow: explain the reference (~10 s, 30 s maximum, WAV or microphone) and privacy (cloning is local and nothing leaves the machine), ask for confirmation before cloning and deleting, and run `voice clone` and `presynth` with the shell tool timeout at 600000 ms. The user's own voice is always `custom` (there is only one; cloning again replaces it with `--force`) and may carry a display name (`--display-name`) that is only shown. For «usa mi voz» ("use my voice"), state to pick `custom` in the `/config` → `evolutivex-agents.voice` selector; for «vuelve a la voz predeterminada» ("go back to the default voice"), `default`. If the voice lacks its announcements (for example, `ryan` or `vivian`), run `presynth --voice <voice>` first.

## Preferences (in `/config`, not here)

If the user asks to enable or disable voice or desktop notifications, or to change the voice or generation mode, state the corresponding `/config` option; the change applies from the next event, without a restart:

| User intent                    | Option in `/config`                                                 |
| ------------------------------ | ------------------------------------------------------------------- |
| Enable/disable voice narration | `evolutivex-agents.voiceEnabled`                                    |
| Change the narration voice     | `evolutivex-agents.voice` (`default`, `ryan`, `vivian` or `custom`) |
| Enable/disable notifications   | `evolutivex-agents.notificationsEnabled`                            |
| Change the generation mode     | `evolutivex-agents.messageMode` (`local` or `llm`)                  |
| Enable/disable the transcript  | `evolutivex-agents.enhancedTranscript`                              |

`presynth` presynthesizes at once the plugin's static announcements (the `UserPromptSubmit` acknowledgement and per-event fallbacks) with `speech synthesize`, so they later play instantly with `speech play`. Each voice has its own announcements: `presynth` uses the `--voice` voice or, without it, the active voice. It is **idempotent** (an already presynthesized announcement is not resynthesized) and **requires a warm daemon**; normally the guided installation and `voice clone` run it, and it only needs re-running after deleting the engine cache or when activating a voice without announcements. Because labels are fixed slugs, a **phrase change** of an announcement does not change its label, so plain `presynth` does not detect it: to force resynthesis use `presynth --force`, which passes `--force` to the engine and overwrites the existing WAV.

## On-demand narration ("léeme esto")

When the user asks to narrate something, **write a brief natural text in Spanish yourself** (one or two sentences, no markdown or symbols, suitable to be read aloud) and pass it to `say`. Do not narrate code blocks, paths or raw markdown: paraphrase. It requires AI Voice-InterConnector installed and provisioned (`ai-voice-interconnector setup`); if `say` reports that the CLI is not on the PATH, say so.

## Key configuration (LLM mode)

The `llm` mode generates messages with the free tier of **Gemini**. The key is the user's. For privacy, **never ask for or handle the key in the chat** (it would end up in the transcript). Instead, guide the user to define the `GEMINI_API_KEY` environment variable; the plugin never stores it on disk:

- **Windows (PowerShell, current session)**: `$env:GEMINI_API_KEY = "..."`. Persistent: `setx GEMINI_API_KEY "..."` or System Properties → Environment Variables.
- **Linux/macOS (current session)**: `export GEMINI_API_KEY=...`. Persistent: add the `export` to `~/.bashrc` or `~/.zshrc`.

If the variable is defined persistently, a new terminal or a Claude Code restart is required for the session to inherit it. With no configured key, `llm` mode degrades in practice to `local`, which works 100 % offline with simpler messages.

## Privacy (warn when enabling LLM mode)

The `llm` mode sends the last assistant message to Google (Gemini), and only on the `Stop` path: it sends neither the transcript nor the history. That is a stance change relative to the AI Voice-InterConnector engine, which synthesizes 100 % offline. If the user enables `llm` mode or configures the key, remind them in one sentence and mention that `messageMode` set to `local` avoids any external sending.
