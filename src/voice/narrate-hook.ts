// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// LAUNCHER (fire-and-forget). Corre DENTRO del hook de Claude Code: lee el
// payload, actualiza la caché de la voz activa, decide si narrar, lo encola
// anotado con la voz vigente de /config y lanza el worker desanclado solo si
// no hay uno vivo drenando. Debe salir en <100 ms — nada de red, síntesis,
// invocaciones al motor ni espera. Sirve a los cinco hooks que narran (Stop, SubagentStop, StopFailure,
// UserPromptSubmit, Notification); el worker distingue el evento por
// hook_event_name.
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadConfig } from "../lib/config.js";
import { readWorkerPid } from "../lib/state-dir.js";
import { clearQueue, enqueuePayload } from "./queue.js";
import { isAlive, spawnDetached } from "../lib/process.js";
import { writeActiveVoice } from "./active-voice.js";
import { readStdin, parsePayload } from "../lib/hook-payload.js";

async function main(): Promise<void> {
  const raw = await readStdin();

  // La caché se escribe en cada evento, también con la voz desactivada, para
  // que narrate-ctl conozca la voz vigente de /config.
  const cfg = loadConfig();
  writeActiveVoice(cfg.voice);

  // Voz desactivada en /config: se vacía la cola para que el worker en curso
  // calle tras el ítem actual, y se sale sin encolar ni lanzar el worker.
  if (!cfg.voiceEnabled) {
    clearQueue();
    return;
  }

  const payload = parsePayload(raw);

  // Encolar el payload con la configuración vigente (traspaso launcher →
  // worker): el worker puede seguir vivo cuando cambien /config, y este
  // ítem debe narrarse con los valores de su momento.
  enqueuePayload(payload, cfg.voice, {
    messageMode: cfg.messageMode,
    voiceEnabled: cfg.voiceEnabled,
    notificationsEnabled: cfg.notificationsEnabled,
  });

  // Lanzar el worker desanclado solo si no hay uno vivo drenando la cola.
  const owner = readWorkerPid();
  if (!Number.isInteger(owner) || !isAlive(owner)) {
    const here = dirname(fileURLToPath(import.meta.url));
    const worker = join(here, "narrate-worker.js");
    spawnDetached(process.execPath, [worker]);
  }
}

// El launcher nunca falla la sesión: cualquier error se traga y sale 0.
main()
  .catch(() => {})
  .finally(() => process.exit(0));
