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
// haya heredado un entorno anterior. El orden entre procesos es FIFO
// estricto por publicación: `enqueuePayload` asigna una secuencia global
// persistida (`.seq`) y publica el archivo (temporal + rename) bajo el mismo
// lock que asigna la secuencia (`.seq.lock`), de modo que el orden de los
// nombres (secuencia + timestamp + pid + aleatorio, de ancho fijo) es el
// orden en que los ítems quedaron publicados, también con hooks concurrentes
// en el mismo milisegundo. Los archivos se borran al reclamarlos, por lo que la cola es persistente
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
import type { Config } from "../lib/config.js";
import { isAlive } from "../lib/process.js";
import {
  claimStaleLock,
  readOwnerPid,
  releaseOwnedLockDir,
  STALE_CLAIM_MS,
  sweepStaleClaims,
} from "../lib/rename-claim.js";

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

/**
 * Instantánea de configuración que anota el hook al encolar: exactamente los
 * campos de la configuración efectiva que viajan con el ítem (la API key no
 * viaja). Derivado de `Config` para que un cambio de nombre en ella rompa en
 * compilación aquí en vez de divergir en silencio.
 */
export type QueueConfigSnapshot = Pick<
  Config,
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

// Secuencia global de publicación: contador persistido en `.seq`, asignado y
// publicado bajo el lock-directorio `.seq.lock` (con `owner` y liberación
// validada por dueño, como los demás locks). Mantener la asignación y el
// rename dentro de la misma exclusión es lo que hace el orden FIFO estricto
// entre procesos: sin lock compartido, contadores por proceso empatan en el
// mismo milisegundo y desempata el PID, no la llegada.
const SEQ_FILE = ".seq";
const SEQ_LOCK_DIR = ".seq.lock";
const SEQ_LOCK_TIMEOUT_MS = 2000;
const SEQ_LOCK_POLL_MS = 5;
// Un lock sin dueño legible (versión anterior o creación a medio escribir)
// solo se reclama por renombre si envejeció sin escribirse; un lock con dueño
// vivo nunca se reclama, aunque lleve más de ese plazo detenido.
const SEQ_LOCK_STALE_MS = 5000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function seqLockPath(dir: string): string {
  return join(dir, SEQ_LOCK_DIR);
}

/**
 * Crea el directorio del lock con nuestro `owner`; false si ya existe. Si el
 * `owner` no se puede escribir se retira el directorio antes de propagar el
 * error: un lock sin dueño legible bloquearía la recuperación limpia.
 */
function tryCreateSeqLock(dir: string): boolean {
  const lockDir = seqLockPath(dir);
  try {
    mkdirSync(lockDir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  try {
    writeFileSync(join(lockDir, "owner"), String(process.pid), {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch (err) {
    rmSync(lockDir, { recursive: true, force: true });
    throw err;
  }
  return true;
}

/** Toma el lock de secuencia; false solo si vence el plazo (degradado). */
function acquireSeqLock(dir: string): boolean {
  const lockDir = seqLockPath(dir);
  sweepStaleClaims(dir, ".seq.lock.reclamar-", STALE_CLAIM_MS, true);
  const deadline = Date.now() + SEQ_LOCK_TIMEOUT_MS;
  for (;;) {
    if (tryCreateSeqLock(dir)) return true;
    try {
      const owner = readOwnerPid(lockDir);
      const reclaimable =
        owner === undefined
          ? Date.now() - statSync(lockDir).mtimeMs > SEQ_LOCK_STALE_MS
          : !isAlive(owner);
      if (reclaimable) {
        const claim = `${lockDir}.reclamar-${process.pid}`;
        claimStaleLock(
          lockDir,
          claim,
          () => readOwnerPid(claim),
          isAlive,
          true,
        );
        continue;
      }
    } catch {
      // El lock desapareció entre el intento y la lectura: reintentar.
    }
    if (Date.now() >= deadline) return false;
    sleepSync(SEQ_LOCK_POLL_MS);
  }
}

function releaseSeqLock(dir: string): void {
  releaseOwnedLockDir(seqLockPath(dir));
}

/**
 * Última secuencia asignada conocida: el contador persistido, sin bajar nunca
 * del máximo presente en los nombres pendientes (cura un `.seq` corrupto o
 * ausente sin reutilizar secuencias ya publicadas).
 */
function readSeqState(dir: string): number {
  let current = 0;
  try {
    const parsed = Number.parseInt(
      readFileSync(join(dir, SEQ_FILE), "utf8").trim(),
      10,
    );
    if (Number.isInteger(parsed) && parsed > current) current = parsed;
  } catch {
    // Sin contador legible: manda el escaneo de pendientes.
  }
  for (const name of listPendingIn(dir)) {
    const seq = Number.parseInt(name.split("-")[0] ?? "", 10);
    if (Number.isInteger(seq) && seq > current) current = seq;
  }
  return current;
}

/** Persiste la secuencia recién asignada (temporal + rename, bajo el lock). El temporal usa el prefijo `.tmp-` para que la poda lo barra si un crash lo abandona. */
function persistSeq(dir: string, seq: number): void {
  const tmp = join(dir, `.tmp-seq-${process.pid}`);
  writeFileSync(tmp, `${seq}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, join(dir, SEQ_FILE));
}

/**
 * Nombre del ítem para una secuencia ya asignada, con segmentos de ancho fijo
 * tras la secuencia (timestamp informativo, pid y aleatorio anti-colisión).
 */
function queueFileName(seq: number): string {
  const ts = String(Date.now()).padStart(13, "0");
  const order = String(seq).padStart(12, "0");
  const pid = String(process.pid).padStart(10, "0");
  const rand = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
  return `${order}-${ts}-${pid}-${rand}.json`;
}

/**
 * Escribe un payload y su configuración en la cola y devuelve su ruta. La
 * secuencia global se asigna y el archivo se publica (temporal + rename,
 * `0600` en POSIX) bajo el lock de secuencia: el orden por nombre es el orden
 * de publicación entre procesos (FIFO estricto). Si el lock no se obtiene en
 * plazo (titular muerto no reclamable), se publica degradado con la siguiente
 * secuencia leída sin persistir — el evento no se pierde, solo puede perder
 * el orden fino. Sin instantánea explícita se anotan los valores por defecto
 * locales (`local`, voz y avisos activos).
 */
export function enqueuePayload(
  payload: HookPayload,
  voice: string,
  snapshot: QueueConfigSnapshot = DEFAULT_SNAPSHOT,
): string {
  ensureStateDir();
  const dir = queueDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const item: QueueItem = {
    payload: minimalPayload(payload),
    voice,
    messageMode: snapshot.messageMode,
    voiceEnabled: snapshot.voiceEnabled,
    notificationsEnabled: snapshot.notificationsEnabled,
  };
  const locked = acquireSeqLock(dir);
  try {
    const seq = readSeqState(dir) + 1;
    if (locked) persistSeq(dir, seq);
    const name = queueFileName(seq);
    const finalPath = join(dir, name);
    writeFileSync(join(dir, `.tmp-${name}`), JSON.stringify(item), {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(join(dir, `.tmp-${name}`), finalPath);
    return finalPath;
  } finally {
    if (locked) releaseSeqLock(dir);
  }
}

/** Lista los archivos de un directorio de cola ordenados por nombre. */
function listPendingIn(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json") && !f.startsWith(".tmp-"))
      .sort();
  } catch {
    return [];
  }
}

/** Lista los archivos de la cola ordenados por nombre (orden de publicación). */
export function listPending(): string[] {
  return listPendingIn(queueDir());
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
