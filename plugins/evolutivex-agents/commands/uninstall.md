---
description: Fully uninstalls EvolutiveX Agents: silences the session, stops the worker, revokes the Windows AUMID registration, deletes the state dir and unregisters the plugin from Claude Code. Asks before stopping the engine daemon, which is an independent component.
argument-hint: "(no arguments)"
---

# Guided uninstall of EvolutiveX Agents

You are the assistant guiding the user through fully uninstalling the **EvolutiveX Agents** plugin (`evolutivex-agents`) from Claude Code: stopping its narration worker, revoking the Windows branding if it was registered, deleting its state dir and unregistering the plugin. Run this procedure step by step with the shell tool, **reporting before each action** and asking for explicit confirmation before any destructive step. Always respond to the user in Spanish.

## Rules of conduct (mandatory)

- **Idempotent**: each step checks whether it is already satisfied and skips it if so. It is safe to re-run the command.
- **The AI Voice-InterConnector daemon belongs to the engine, not the plugin**: do not stop it unless the user answers yes to the question in Step 3.
- **Never** use `sudo` or administrator privileges: everything happens at user level.

## Step 0 — Diagnose the current state

1. Show the plugin status:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" status
   ```

   Note the _state dir_ path it prints: it is the one deleted in Step 2.

2. **On Windows**, check the AUMID registration:

   ```powershell
   node "${CLAUDE_PLUGIN_ROOT}/dist/notification-register.js" --status
   ```

Summarize for the user in one sentence what you are going to do and ask for confirmation to continue.

## Step 1 — Silence the session

So that no hook writes to the _state dir_ again when this turn ends, tell the user to set in `/config`:

- `evolutivex-agents.voiceEnabled` to `false`.
- `evolutivex-agents.notificationsEnabled` to `false`.
- If the active voice is `custom`, to set it to `default` first (so the voice cache does not recreate the directory after cleaning it).

Wait for their confirmation: the change applies from the next event, without a restart.

## Step 2 — Plugin cleanup (`teardown`)

Run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" teardown
```

This empties the pending narration queue, stops the worker if still alive, revokes the AUMID registration and the Windows shortcut if registered, and deletes the complete _state dir_ (`worker.pid`, `queue/`, logs, voice cache and `branding/`).

If the command exits with a code other than 0, relay the message to the user and stop: do not continue with the following steps until it is resolved.

## Step 3 — Engine daemon (mandatory question)

Check the engine daemon state:

```bash
ai-voice-interconnector daemon status --json
```

- If it is `stopped`, there is nothing to ask: continue to Step 4.
- If it is `running`, **explicitly ask the user** whether they also want to stop it (`ai-voice-interconnector daemon stop`). Explain that the daemon belongs to the AI Voice-InterConnector engine, that it can keep being used without the plugin, and that stopping it is irreversible until the next session. Run it only if they answer yes.

## Step 4 — Unregister the plugin from Claude Code

Run the native uninstall. The default scope is `user`; add `--scope` if the plugin was installed in another one (check with `claude plugin list`):

```bash
claude plugin uninstall evolutivex-agents@EvolutiveX-Agents
```

If the user no longer wants to keep the marketplace registered, offer to remove the catalog as well (this uninstalls any other plugin installed from it):

```bash
claude plugin marketplace remove EvolutiveX-Agents
```

## Step 5 — Verification

1. `claude plugin list` no longer shows `evolutivex-agents@EvolutiveX-Agents`.
2. The _state dir_ path noted in Step 0 no longer exists. If it reappears after sending a message, Step 1 was not completed: repeat Step 1 and Step 2.
3. **On Windows**, if the session still loads the plugin from a local copy (`--plugin-dir`), `node "${CLAUDE_PLUGIN_ROOT}/dist/notification-register.js" --status` must answer `no registrado`.

## Close

Confirm to the user, in a few sentences, that the plugin was uninstalled and cleaned: no worker in flight, no AUMID registration on Windows (if it had been registered) and no _state dir_. Remind them that the AI Voice-InterConnector engine and its models were not touched —unless they asked to stop its daemon in Step 3— and that reinstalling the plugin only takes repeating `/plugin marketplace add CristianRojas-SoftwareEngineer/EvolutiveX-Agents` and `/plugin install evolutivex-agents@EvolutiveX-Agents`.
