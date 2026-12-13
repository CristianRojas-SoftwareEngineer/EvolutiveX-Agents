// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Cola FIFO de payloads: enqueue ordenado con la voz de cada ítem, claimNext
// lee y borra (y descarta los ítems sin la forma `{payload, voice}`),
// pruneQueue acota por tope y TTL. Usa state dir aislado en temporal.
import { test, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { queueDir } from "../src/lib/state-dir.js";
import {
  enqueuePayload,
  listPending,
  claimNext,
  pruneQueue,
  clearQueue,
} from "../src/voice/queue.js";
import { isolateStateDir } from "./helpers.js";

let restore: () => void;

beforeEach(() => {
  const isolated = isolateStateDir();
  restore = isolated.restore;
});

afterEach(() => {
  restore();
});

test("enqueue escribe dos payloads y los lista en orden de llegada", () => {
  const f1 = enqueuePayload(
    {
      session_id: "s1",
      hook_event_name: "UserPromptSubmit",
    },
    "default",
  );
  const f2 = enqueuePayload(
    { session_id: "s2", hook_event_name: "Stop" },
    "default",
  );
  const pending = listPending();
  assert.deepEqual(
    pending,
    [basename(f1), basename(f2)],
    "deben conservar exactamente el orden de inserción (f1 antes que f2)",
  );
});

test("claimNext lee el primer payload y lo borra de la cola", () => {
  enqueuePayload(
    { session_id: "s1", hook_event_name: "UserPromptSubmit" },
    "default",
  );
  const first = claimNext();
  assert.ok(first);
  assert.equal(first!.payload.session_id, "s1");
  assert.equal(
    listPending().length,
    0,
    "la cola debe quedar vacía tras reclamar",
  );
});

test("claimNext devuelve la voz anotada en cada ítem", () => {
  enqueuePayload({ session_id: "s1", hook_event_name: "Stop" }, "mi_voz");
  enqueuePayload({ session_id: "s2", hook_event_name: "Stop" }, "default");
  assert.equal(claimNext()!.voice, "mi_voz");
  assert.equal(claimNext()!.voice, "default");
});

test("claimNext descarta los ítems sin la forma {payload, voice} y sigue con el siguiente", () => {
  mkdirSync(queueDir(), { recursive: true });
  const invalid = [
    JSON.stringify({ session_id: "viejo", hook_event_name: "Stop" }),
    JSON.stringify({ payload: { hook_event_name: "Stop" } }),
    JSON.stringify({ payload: "x", voice: "default" }),
    JSON.stringify({ payload: {}, voice: "" }),
    "no es json",
  ];
  invalid.forEach((raw, i) =>
    writeFileSync(
      join(queueDir(), `000000000000${i}-000000-0000000001-invalido.json`),
      raw,
    ),
  );
  enqueuePayload({ session_id: "nuevo", hook_event_name: "Stop" }, "mi_voz");
  const item = claimNext();
  assert.ok(item);
  assert.equal(item!.payload.session_id, "nuevo");
  assert.equal(item!.voice, "mi_voz");
  assert.equal(listPending().length, 0);
});

test("claimNext con solo ítems inválidos los borra y devuelve undefined", () => {
  mkdirSync(queueDir(), { recursive: true });
  writeFileSync(
    join(queueDir(), "0000000000001-000000-0000000001-invalido.json"),
    JSON.stringify({ hook_event_name: "Stop" }),
  );
  assert.equal(claimNext(), undefined);
  assert.equal(listPending().length, 0);
});

test("claimNext en cola vacía devuelve undefined", () => {
  assert.equal(claimNext(), undefined);
});

test("pruneQueue descarta el más viejo al superar el tope", () => {
  const f1 = enqueuePayload(
    {
      session_id: "s1",
      hook_event_name: "UserPromptSubmit",
    },
    "default",
  );
  const f2 = enqueuePayload(
    { session_id: "s2", hook_event_name: "Stop" },
    "default",
  );
  const f3 = enqueuePayload(
    {
      session_id: "s3",
      hook_event_name: "Notification",
    },
    "default",
  );
  pruneQueue({ max: 2, maxAgeMs: 60 * 60 * 1000 });
  const pending = listPending();
  assert.ok(!pending.includes(basename(f1)), "el más viejo (s1) se descarta");
  assert.deepEqual(pending, [basename(f2), basename(f3)]);
});

test("enqueue y pruneQueue preservan el orden de llegada en ráfagas dentro del mismo milisegundo (un proceso)", () => {
  const inserted: string[] = [];
  for (let i = 0; i < 20; i++) {
    const file = enqueuePayload(
      {
        session_id: `s-${i}`,
        hook_event_name: "Stop",
      },
      "default",
    );
    inserted.push(basename(file));
  }
  assert.deepEqual(listPending(), inserted);
  pruneQueue({ max: 5, maxAgeMs: 60 * 60 * 1000 });
  assert.deepEqual(listPending(), inserted.slice(-5));
});

test("pruneQueue elimina archivos expirados por TTL", () => {
  enqueuePayload(
    { session_id: "s1", hook_event_name: "UserPromptSubmit" },
    "default",
  );
  pruneQueue({ max: 64, maxAgeMs: -1000 }); // TTL negativa: todo expira
  assert.equal(listPending().length, 0, "todo se elimina con TTL negativa");
});

test("enqueue anota la instantánea de configuración y claimNext la devuelve", () => {
  enqueuePayload({ session_id: "s1", hook_event_name: "Stop" }, "custom", {
    messageMode: "llm",
    voiceEnabled: true,
    notificationsEnabled: false,
  });
  const item = claimNext();
  assert.ok(item);
  assert.equal(item!.messageMode, "llm");
  assert.equal(item!.voiceEnabled, true);
  assert.equal(item!.notificationsEnabled, false);
});

test("enqueue persiste solo los campos del contrato del payload", () => {
  enqueuePayload(
    {
      session_id: "s1",
      hook_event_name: "Stop",
      // Campo fuera del contrato: no debe llegar al disco.
      secreto_extra: "no debe persistir",
    } as never,
    "default",
  );
  const file = listPending()[0]!;
  const raw = readFileSync(join(queueDir(), file), "utf8");
  assert.doesNotMatch(raw, /no debe persistir/);
  assert.doesNotMatch(raw, /secreto_extra/);
  assert.equal(claimNext()!.payload.session_id, "s1");
});

test("pruneQueue barre temporales de escritura abandonados", () => {
  mkdirSync(queueDir(), { recursive: true });
  const tmp = join(queueDir(), ".tmp-0000000000000-000000-0000000001-x.json");
  writeFileSync(tmp, "{}");
  // El temporal de persistencia de la secuencia comparte el prefijo `.tmp-`
  // precisamente para que este mismo barrido lo recoja tras un crash.
  const seqTmp = join(queueDir(), ".tmp-seq-999");
  writeFileSync(seqTmp, "7\n");
  const old = new Date(Date.now() - 120_000);
  utimesSync(seqTmp, old, old);
  // El barrido usa la antigüedad real (TTL 60 s): el temporal recién escrito
  // sobrevive y clearQueue lo elimina; el de la secuencia, envejecido, cae.
  pruneQueue({});
  assert.equal(existsSync(tmp), true);
  assert.equal(existsSync(seqTmp), false);
  clearQueue();
  assert.equal(existsSync(tmp), false);
});

test("la secuencia global persiste entre procesos y cura un contador corrupto", () => {
  const f1 = enqueuePayload(
    { session_id: "s1", hook_event_name: "Stop" },
    "default",
  );
  assert.match(basename(f1), /^000000000001-/);
  writeFileSync(join(queueDir(), ".seq"), "basura");
  const f2 = enqueuePayload(
    { session_id: "s2", hook_event_name: "Stop" },
    "default",
  );
  assert.match(basename(f2), /^000000000002-/);
  assert.deepEqual(listPending(), [basename(f1), basename(f2)]);
});

test("un lock de secuencia obsoleto se reclama y la publicación continúa", () => {
  mkdirSync(join(queueDir(), ".seq.lock"), { recursive: true });
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(queueDir(), ".seq.lock"), old, old);
  const f1 = enqueuePayload(
    { session_id: "s1", hook_event_name: "Stop" },
    "default",
  );
  assert.match(basename(f1), /^000000000001-/);
  assert.equal(
    existsSync(join(queueDir(), ".seq.lock")),
    false,
    "el lock reclamado se libera al publicar",
  );
});

test("un lock de secuencia con dueño vivo no se roba aunque cumpla la antigüedad", () => {
  const lockDir = join(queueDir(), ".seq.lock");
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, "owner"), String(process.pid));
  const old = new Date(Date.now() - 60_000);
  utimesSync(lockDir, old, old);
  // Sin poder reclamarlo, enqueue agota el plazo y publica degradado sin
  // tocar el lock ajeno.
  const f1 = enqueuePayload(
    { session_id: "s1", hook_event_name: "Stop" },
    "default",
  );
  assert.match(basename(f1), /^000000000001-/);
  assert.equal(existsSync(lockDir), true, "el lock del dueño vivo sobrevive");
  rmSync(lockDir, { recursive: true, force: true });
  const f2 = enqueuePayload(
    { session_id: "s2", hook_event_name: "Stop" },
    "default",
  );
  assert.match(basename(f2), /^000000000002-/);
  assert.equal(
    existsSync(lockDir),
    false,
    "el lock propio se libera al publicar",
  );
});

test("clearQueue elimina todos los archivos de la cola", () => {
  enqueuePayload(
    { session_id: "s1", hook_event_name: "UserPromptSubmit" },
    "default",
  );
  enqueuePayload({ session_id: "s2", hook_event_name: "Stop" }, "default");
  clearQueue();
  assert.equal(listPending().length, 0);
});
