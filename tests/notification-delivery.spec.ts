// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Núcleo de entrega: la solicitud sobrevive sin pérdida a la serialización
// (incluido un viaje real entre procesos por argv) y cada entrega deja una
// línea en el log. El registro AUMID no se reconcilia aquí: apunta a copias
// estables en el state dir, invariantes entre versiones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  deliver,
  parseDeliveryRequest,
  serializeDeliveryRequest,
} from "../src/notifications/delivery.js";
import type {
  DeliveryDeps,
  DeliveryRequest,
} from "../src/notifications/delivery.js";

const TRICKY_VALUES = [
  "línea 1\nlínea 2\r\nlínea 3",
  "comillas \"dobles\" y 'simples' y `backticks`",
  "termina en barra \\",
  "C:\\ruta\\con\\barra\\final\\",
  "& | > < ^ %",
  "%PATH% $HOME $(whoami) `id`",
  "emoji 😀🎉 y «comillas angulares»",
  "",
  "--flag-falso",
  "--",
  "-x",
];

function requestsWith(value: string): DeliveryRequest[] {
  return [
    {
      event: "Stop",
      payload: {
        title: value,
        message: value,
        sound: false,
        silent: true,
        appId: "EvolutiveX.Agents",
        icon: value,
      },
    },
    { event: value || "Stop", payload: { title: "t", message: value } },
  ];
}

test("ida y vuelta: la solicitud serializada y validada es idéntica a la original", () => {
  for (const value of TRICKY_VALUES) {
    for (const request of requestsWith(value)) {
      assert.deepEqual(
        parseDeliveryRequest(serializeDeliveryRequest(request)),
        request,
        `falló con ${JSON.stringify(value)}`,
      );
    }
  }
});

test("ida y vuelta entre procesos: stdin conserva el JSON byte a byte", () => {
  for (const value of TRICKY_VALUES) {
    for (const request of requestsWith(value)) {
      const json = serializeDeliveryRequest(request);
      const res = spawnSync(
        process.execPath,
        ["-e", "process.stdin.pipe(process.stdout)"],
        { encoding: "utf8", input: json, windowsHide: true },
      );
      assert.equal(res.status, 0);
      assert.equal(res.stdout, json, `falló con ${JSON.stringify(value)}`);
      assert.deepEqual(parseDeliveryRequest(res.stdout), request);
    }
  }
});

test("parseDeliveryRequest rechaza lo que no es una solicitud válida", () => {
  const invalid: unknown[] = [
    undefined,
    "",
    "no es json",
    "null",
    "[]",
    "{}",
    JSON.stringify({ event: "", payload: { title: "t", message: "m" } }),
    JSON.stringify({ event: "Stop" }),
    JSON.stringify({ event: "Stop", payload: { title: "t" } }),
    JSON.stringify({ event: "Stop", payload: { title: 1, message: "m" } }),
    JSON.stringify({
      event: "Stop",
      payload: { title: "t", message: "m", sound: 3 },
    }),
    JSON.stringify({
      event: "Stop",
      payload: { title: "t", message: "m", silent: "si" },
    }),
    JSON.stringify({
      event: "Stop",
      payload: { title: "t", message: "m", icon: 5 },
    }),
  ];
  for (const value of invalid) {
    assert.equal(parseDeliveryRequest(value), undefined, String(value));
  }
});

interface Harness {
  deps: DeliveryDeps;
  calls: string[];
  logs: string[];
}

function harness(options: { notifyFails?: boolean } = {}): Harness {
  const calls: string[] = [];
  const logs: string[] = [];
  let clock = 1000;
  return {
    calls,
    logs,
    deps: {
      notifier: {
        notify: () => {
          calls.push("notify");
          if (options.notifyFails) throw new Error("backend caído\ncon salto");
        },
      },
      now: () => (clock += 25),
      log: (message) => logs.push(message),
    },
  };
}

const STOP: DeliveryRequest = {
  event: "Stop",
  payload: { title: "Stop", message: "listo" },
};
const SESSION_START: DeliveryRequest = {
  event: "SessionStart",
  payload: { title: "SessionStart", message: "hola" },
};

test("deliver deja una línea por entrega exitosa con evento, resultado y duración", async () => {
  const h = harness();
  const result = await deliver(STOP, h.deps);
  assert.equal(result.ok, true);
  assert.equal(h.logs.length, 1);
  assert.match(h.logs[0] ?? "", /^event=Stop result=ok durationMs=\d+$/);
});

test("deliver deja una línea con el código cerrado si la entrega falla, y nunca lanza", async () => {
  const h = harness({ notifyFails: true });
  const result = await deliver(STOP, h.deps);
  assert.equal(result.ok, false);
  assert.equal(result.error, "backend_failed");
  assert.equal(h.logs.length, 1);
  const line = h.logs[0] ?? "";
  assert.match(
    line,
    /^event=Stop result=error durationMs=\d+ error="backend_failed"$/,
  );
  assert.doesNotMatch(line, /\n/);
  assert.doesNotMatch(line, /backend caído/);
});

test("deliver colapsa cualquier texto ajeno a los códigos cerrados sin registrar el payload", async () => {
  const secret = "extracto sensible de la sesión";
  const h = harness();
  h.deps.notifier = {
    notify: () => {
      throw new Error(`backend: no se pudo mostrar «${secret}»`);
    },
  };
  const result = await deliver(
    { event: "Stop", payload: { title: "Stop", message: secret } },
    h.deps,
  );
  assert.equal(result.ok, false);
  assert.equal(result.error, "backend_failed");
  assert.equal(h.logs.length, 1);
  assert.doesNotMatch(h.logs[0] ?? "", /extracto sensible/);
  assert.match(h.logs[0] ?? "", /error="backend_failed"$/);

  h.deps.notifier = {
    notify: () => {
      throw new Error("notifier_unavailable");
    },
  };
  const coded = await deliver(STOP, h.deps);
  assert.equal(coded.error, "notifier_unavailable");
  assert.match(h.logs[1] ?? "", /error="notifier_unavailable"$/);
});

test("deliver no lanza aunque el log falle", async () => {
  const h = harness({ notifyFails: true });
  h.deps.log = () => {
    throw new Error("disco lleno");
  };
  const result = await deliver(STOP, h.deps);
  assert.equal(result.ok, false);
});

test("deliver en SessionStart solo entrega: no reconcilia ningún registro", async () => {
  const h = harness();
  const result = await deliver(SESSION_START, h.deps);
  assert.equal(result.ok, true);
  assert.deepEqual(h.calls, ["notify"]);
  assert.equal(h.logs.length, 1);
  assert.match(h.logs[0] ?? "", /^event=SessionStart result=ok /);
});
