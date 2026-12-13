// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// El launcher real (plugins/evolutivex-agents/dist/narrate-hook.js) como subproceso, con el state dir
// redirigido a un temporal vía env vars del SO anfitrión: con la voz apagada
// en /config vacía la cola pendiente y no lanza el worker; con la voz activa
// encola el payload anotado con la voz de /config y escribe la caché de la voz
// activa (salvo `default` sin caché previa, que ya es el valor implícito y no
// crea el directorio). Nunca escribe en stdout.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PLUGIN_DIST, makeTempDir, removeDir } from "./helpers.js";

const HOOK = join(PLUGIN_DIST, "narrate-hook.js");

let stateBase: string;

beforeEach(() => {
  stateBase = makeTempDir("avi-plugin-hook-");
});

afterEach(() => {
  removeDir(stateBase);
});

/** State dir del plugin dentro del temporal, según el SO real del host. */
function pluginStateDir(): string {
  const sub =
    process.platform === "darwin" ? join("Library", "Application Support") : "";
  return join(stateBase, sub, "evolutivex-agents");
}

/** Env que redirige el state dir al temporal según el SO real del host. */
function hookEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  if (process.platform === "win32") env.LOCALAPPDATA = stateBase;
  else if (process.platform === "darwin") env.HOME = stateBase;
  else env.XDG_STATE_HOME = stateBase;
  return env;
}

test("con la voz apagada vacía la cola y no lanza el worker", async () => {
  const queue = join(pluginStateDir(), "queue");
  mkdirSync(queue, { recursive: true });
  writeFileSync(
    join(queue, "0000000000001-000000-0000000001-pendient.json"),
    JSON.stringify({ hook_event_name: "Stop" }),
  );

  const res = spawnSync(process.execPath, [HOOK], {
    env: hookEnv({ CLAUDE_PLUGIN_OPTION_VOICEENABLED: "false" }),
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "x" }),
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(res.status, 0);
  assert.deepEqual(readdirSync(queue), []);

  // Un worker lanzado escribiría worker.pid al arrancar: se le da margen.
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(existsSync(join(pluginStateDir(), "worker.pid")), false);
  // `default` sin caché previa es el valor implícito: no se crea el archivo.
  assert.equal(existsSync(join(pluginStateDir(), "active-voice")), false);
});

test("encola el payload anotado con la voz de /config y escribe la caché", () => {
  // Un worker «vivo» (este proceso) en worker.pid evita que el launcher lance
  // uno real que drene la cola antes de inspeccionarla.
  mkdirSync(pluginStateDir(), { recursive: true });
  writeFileSync(join(pluginStateDir(), "worker.pid"), String(process.pid));

  const res = spawnSync(process.execPath, [HOOK], {
    env: hookEnv({ CLAUDE_PLUGIN_OPTION_VOICE: " Custom " }),
    input: JSON.stringify({ hook_event_name: "Stop", session_id: "s1" }),
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(res.status, 0);

  const queue = join(pluginStateDir(), "queue");
  const files = readdirSync(queue);
  assert.equal(files.length, 1);
  const item = JSON.parse(readFileSync(join(queue, files[0]!), "utf8"));
  assert.deepEqual(item, {
    payload: { hook_event_name: "Stop", session_id: "s1" },
    voice: "custom",
    messageMode: "local",
    voiceEnabled: true,
    notificationsEnabled: true,
  });
  assert.equal(
    readFileSync(join(pluginStateDir(), "active-voice"), "utf8"),
    "custom\n",
  );
});

test("con la voz apagada escribe igualmente la caché con la voz de /config", () => {
  const res = spawnSync(process.execPath, [HOOK], {
    env: hookEnv({
      CLAUDE_PLUGIN_OPTION_VOICEENABLED: "false",
      CLAUDE_PLUGIN_OPTION_VOICE: "custom",
    }),
    input: JSON.stringify({ hook_event_name: "Stop" }),
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(res.status, 0);
  assert.equal(
    readFileSync(join(pluginStateDir(), "active-voice"), "utf8"),
    "custom\n",
  );
});

test("no escribe nada en stdout en UserPromptSubmit ni en Stop", () => {
  // Un worker «vivo» (este proceso) evita lanzar uno real.
  mkdirSync(pluginStateDir(), { recursive: true });
  writeFileSync(join(pluginStateDir(), "worker.pid"), String(process.pid));

  for (const payload of [
    { hook_event_name: "UserPromptSubmit", prompt: "x" },
    { hook_event_name: "Stop", session_id: "s1" },
  ]) {
    const res = spawnSync(process.execPath, [HOOK], {
      env: hookEnv({ CLAUDE_PLUGIN_OPTION_VOICE: "custom" }),
      input: JSON.stringify(payload),
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, "");
  }
});
