// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Cola de payloads de narración en disco. Cada hook escribe un archivo único
// con el payload (solo los campos del contrato de HookPayload) y una
// instantánea de la configuración efectiva al encolar (`{payload, voice,
// messageMode, voiceEnabled, notificationsEnabled}`), de modo que cada evento
// se narra con la configuración de /config de su momento aunque el worker
// haya heredado un entorno anterior. El worker drena en orden lexicográfico
// de nombre (timestamp monotónico + secuencia por proceso + pid + aleatorio,
// todos de ancho fijo): es el orden de llegada en un mismo proceso y, entre
// procesos, el del timestamp de generación — salvo empates en el mismo
// milisegundo, que desempata el pid y no el instante exacto de publicación.
// Los archivos se borran al reclamarlos, por lo que la cola es persistente
// solo mientras hay eventos pendientes y no hay riesgo de narrar dos veces el
// mismo evento. Un archivo sin la forma esperada se descarta como inválido.
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ensureStateDir, queueDir } from "../lib/state-dir.js";
import type { HookPayload } from "../lib/hook-payload.js";

/**
 * Ítem de la cola: el payload del hook y la configuración efectiva vigente al
 * encolar. La instantánea viaja con el ítem porque el worker hereda el
 * entorno del hook que lo lanzó y puede seguir vivo cuando el usuario cambia
 * /config; sin ella narraría con el modo anterior. La API key no viaja (es un
 * secreto y el entorno del worker sí la trae si existía al lanzarlo).
 */
export interface QueueItem {
  payload: HookPayload;
  voice: string;
  messageMode: "llm" | "local";
  voiceEnabled: boolean;
  notificationsEnabled: boolean;
}

/** Instantánea de configuración que anota el hook al encolar. */
export type QueueConfigSnapshot = Pick<
  QueueItem,
  "messageMode" | "voiceEnabled" | "notificationsEnabled"
>;

const DEFAULT_SNAPSHOT: QueueConfigSnapshot = {
  messageMode: "local",
  voiceEnabled: true,
  notificationsEnabled: true,
};

// Únicos campos del payload que se persisten: los del contrato de HookPayload
// que el plugin consume. El resto de la sesión no toca disco.
const PAYLOAD_FIELDS = [
  "session_id",
  "cwd",
  "hook_event_name",
  "transcript_path",
  "last_assistant_message",
  "message",
  "prompt",
  "tool_name",
  "tool_input",
  "error",
  "task_subject",
] as const satisfies readonly (keyof HookPayload)[];

/** Copia del payload con solo los campos del contrato. */
function minimalPayload(payload: HookPayload): HookPayload {
  const clean = {} as Record<string, unknown>;
  for (const field of PAYLOAD_FIELDS) {
    const value = payload[field];
    if (value !== undefined) clean[field] = value;
  }
  return clean as HookPayload;
}

const MAX_PENDING = 64;
const MAX_AGE_MS = 60 * 60 * 1000; // 1 h

let lastTimeMs = 0;
let seq = 0;

/**
 * Genera un nombre de archivo con segmentos de ancho fijo cuyo orden
 * lexicográfico coincide estrictamente con el orden de llegada (FIFO),
 * incluso ante múltiples inserciones dentro del mismo milisegundo o
 * retrocesos breves del reloj del sistema.
 */
function nextQueueFileName(): string {
  const now = Date.now();
  if (now > lastTimeMs) {
    lastTimeMs = now;
    seq = 0;
  } else {
    seq += 1;
    if (seq > 999_999) {
      lastTimeMs += 1;
      seq = 0;
    }
  }
  const ts = String(lastTimeMs).padStart(13, "0");
  const step = String(seq).padStart(6, "0");
  const pid = String(process.pid).padStart(10, "0");
  const rand = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
  return `${ts}-${step}-${pid}-${rand}.json`;
}

/**
 * Escribe un payload y su configuración en la cola de forma atómica (temporal
 * + rename, `0600` en POSIX) y devuelve su ruta. Sin instantánea explícita se
 * anotan los valores por defecto locales (`local`, voz y avisos activos).
 */
export function enqueuePayload(
  payload: HookPayload,
  voice: string,
  snapshot: QueueConfigSnapshot = DEFAULT_SNAPSHOT,
): string {
  ensureStateDir();
  const dir = queueDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = nextQueueFileName();
  const finalPath = join(dir, name);
  const tmpPath = join(dir, `.tmp-${name}`);
  const item: QueueItem = {
    payload: minimalPayload(payload),
    voice,
    messageMode: snapshot.messageMode,
    voiceEnabled: snapshot.voiceEnabled,
    notificationsEnabled: snapshot.notificationsEnabled,
  };
  writeFileSync(tmpPath, JSON.stringify(item), {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(tmpPath, finalPath);
  return finalPath;
}

/** Lista los archivos de la cola ordenados por nombre (orden de llegada). */
export function listPending(): string[] {
  const dir = queueDir();
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json") && !f.startsWith(".tmp-"))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Reclama el primer ítem válido de la cola: lo lee y lo borra antes de narrar.
 * Los ítems ilegibles o sin la forma esperada se borran y se saltan.
 */
export function claimNext(): (QueueItem & { file: string }) | undefined {
  for (const name of listPending()) {
    const file = join(queueDir(), name);
    let raw: string | undefined;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      raw = undefined;
    }
    try {
      rmSync(file, { force: true });
    } catch {
      // Si otro proceso lo borró, igual usamos el contenido leído.
    }
    const item = raw === undefined ? undefined : parseQueueItem(raw);
    if (item) return { file, ...item };
  }
  return undefined;
}

/**
 * Parsea un ítem de la cola; cualquier otra forma devuelve undefined. La
 * instantánea de configuración es opcional en lectura (ausente = valores por
 * defecto locales); presente pero inválida invalida el ítem.
 */
function parseQueueItem(raw: string): QueueItem | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const { payload, voice, messageMode, voiceEnabled, notificationsEnabled } =
    parsed;
  if (!isRecord(payload) || typeof voice !== "string" || voice === "")
    return undefined;
  if (
    (messageMode !== undefined &&
      messageMode !== "llm" &&
      messageMode !== "local") ||
    (voiceEnabled !== undefined && typeof voiceEnabled !== "boolean") ||
    (notificationsEnabled !== undefined &&
      typeof notificationsEnabled !== "boolean")
  )
    return undefined;
  return {
    payload: payload as HookPayload,
    voice,
    messageMode: messageMode === "llm" ? "llm" : "local",
    voiceEnabled: voiceEnabled !== false,
    notificationsEnabled: notificationsEnabled !== false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Temporales de escritura abandonados (un hook muerto a mitad de enqueue):
// ninguno legítimo vive más que unos milisegundos.
const TMP_MAX_AGE_MS = 60_000;

function listTempFiles(): string[] {
  try {
    return readdirSync(queueDir()).filter((f) => f.startsWith(".tmp-"));
  } catch {
    return [];
  }
}

function sweepTempFiles(): void {
  for (const name of listTempFiles()) {
    try {
      const file = join(queueDir(), name);
      if (Date.now() - statSync(file).mtimeMs >= TMP_MAX_AGE_MS)
        rmSync(file, { force: true });
    } catch {
      // Mejor esfuerzo: el próximo prune lo reintenta.
    }
  }
}

/** Poda la cola: elimina los más viejos si supera el tope y los expirados por TTL. */
export function pruneQueue(options: { max?: number; maxAgeMs?: number }): void {
  const max = options.max ?? MAX_PENDING;
  const maxAgeMs = options.maxAgeMs ?? MAX_AGE_MS;
  sweepTempFiles();
  const pending = listPending();
  const now = Date.now();
  // Elimina expirados primero.
  for (const name of pending) {
    const file = join(queueDir(), name);
    try {
      const mt = statSync(file).mtimeMs;
      if (now - mt >= maxAgeMs) {
        rmSync(file, { force: true });
      }
    } catch {
      // Si no se puede leer el estado, lo dejamos; el próximo prune lo intentará de nuevo.
    }
  }
  // Si aún supera el tope, elimina los más viejos (ya están ordenados).
  const remaining = listPending();
  const excess = remaining.length - max;
  if (excess > 0) {
    for (let i = 0; i < excess; i++) {
      try {
        rmSync(join(queueDir(), remaining[i]), { force: true });
      } catch {
        // Mejor esfuerzo.
      }
    }
  }
}

/** Elimina todos los archivos de la cola (usado por el hook y el worker al encontrar la narración desactivada). */
export function clearQueue(): void {
  try {
    for (const name of [...listPending(), ...listTempFiles()]) {
      rmSync(join(queueDir(), name), { force: true });
    }
  } catch {
    // Mejor esfuerzo.
  }
}
