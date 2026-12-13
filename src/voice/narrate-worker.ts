// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// WORKER (proceso independiente del hook). Único consumidor de la cola FIFO en
// disco: reclama un evento, lo narra y lo borra antes de pasar al siguiente, así
// no hay solapamiento ni duplicación. Construye el mensaje y narra vía el CLI
// con la voz anotada en el ítem (siempre explícita con `--voice`). Los errores
// van a worker.log; si la voz falta, no tiene sus anuncios o su nombre es
// ilegal, además emite una notificación de escritorio con el remedio, una sola
// vez por problema (voice-problem.ts), sin pasar por el stdout de ningún hook.
import {
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  appendRotatingLog,
  LOG_MAX_BYTES,
  LOG_ROTATED_MAX_AGE_MS,
} from "../lib/rotating-log.js";
import { loadConfig } from "../lib/config.js";
import { parseSingleJsonObject } from "./health-decision.js";
import {
  ensureStateDir,
  readWorkerPid,
  rotatedWorkerLogPath,
  stateDir,
  workerLogPath,
  workerPidPath,
} from "../lib/state-dir.js";
import { claimNext, clearQueue, listPending, pruneQueue } from "./queue.js";
import type { QueueItem } from "./queue.js";
import { resolveCli, runCliWithTimeout } from "./resolve-cli.js";
import { isAlive } from "../lib/process.js";
import { buildMessage } from "./message/build-message.js";
import { sayTimeoutMs } from "./say-timeout.js";
import { CUSTOM_VOICE } from "./voice.js";
import { DetachedNotificationDispatcher } from "../notifications/dispatcher.js";
import { NOTIFICATION_BRAND_TITLE } from "../notifications/event-notification-profile.js";
import { buildNotificationPayload } from "../notifications/notification-payload.js";
import { trackVoiceProblem } from "./voice-problem.js";
import type { NarrationOutcome } from "./voice-problem.js";

// Cota de worker.log: la compartida con notification.log (512 KiB por
// archivo, rotado de 14 días; como máximo, 2 archivos y 1 MiB en disco).
function log(msg: string): void {
  appendRotatingLog(
    {
      path: workerLogPath(),
      rotatedPath: rotatedWorkerLogPath(),
      maxBytes: LOG_MAX_BYTES,
      rotatedMaxAgeMs: LOG_ROTATED_MAX_AGE_MS,
    },
    msg,
  );
}

// Timeout de invocación CLI de `speech play`; el de `speech say` depende del
// texto (sayTimeoutMs).
const PLAY_TIMEOUT_MS = 10_000;
const KILL_GRACE_MS = 2_000;

/**
 * Pista por `reason` del payload de error de `speech play|say --json`
 * (contrato del motor: toda salida ≠ 0 emite `{error, reason}` por stdout).
 * Las pistas que dependen de la voz son funciones de ella. Un `reason` fuera
 * de esta tabla se trata como ausente y el log conserva solo el código, como
 * exige la regla de consumo aditivo del motor.
 */
const REASON_HINTS: Record<string, string | ((voice: string) => string)> = {
  speech_not_found: (voice) =>
    `locución no pre-sintetizada para la voz ${voice}; ejecuta narrate-ctl presynth --voice ${voice}`,
  voice_not_found: (voice) =>
    voice === CUSTOM_VOICE
      ? "la voz custom todavía no está clonada; clónala con /evolutivex-agents:voice clone o elige otra en /config → evolutivex-agents.voice"
      : `la voz ${voice} no existe en el motor; elige otra en /config → evolutivex-agents.voice`,
  // `speech play` responde así a un nombre de voz ilegal (las etiquetas del
  // catálogo son fijas y válidas), p. ej. un valor antiguo en settings.json.
  invalid_voice_name: (voice) =>
    `el nombre de voz «${voice}» no es válido; elige una voz en /config → evolutivex-agents.voice`,
  no_output_device:
    "sin dispositivo de salida de audio predeterminado; revisa ai-voice-interconnector devices",
  audio_backend_unavailable:
    "backend de audio del sistema no disponible (en Linux, ALSA/libasound.so.2)",
  playback_failed: "fallo de reproducción del audio",
  daemon_unreachable:
    "daemon caído; SessionStart lo levanta o ejecuta ai-voice-interconnector daemon start",
  model_missing:
    "modelo no provisionado; ejecuta ai-voice-interconnector setup",
};

/** Pista de un reason para la voz dada, o undefined si no es conocido. */
function reasonHint(reason: string, voice: string): string | undefined {
  if (!Object.hasOwn(REASON_HINTS, reason)) return undefined;
  const hint = REASON_HINTS[reason];
  return typeof hint === "function" ? hint(voice) : hint;
}

/** `reason` del envelope de error `--json`, o undefined si no lo trae. */
function failureReason(stdout: string): string | undefined {
  const payload = parseSingleJsonObject(stdout);
  if (typeof payload !== "object" || payload === null) return undefined;
  const reason = (payload as Record<string, unknown>).reason;
  return typeof reason === "string" ? reason : undefined;
}

/** Sufijo de diagnóstico ` (<reason>: <pista>)` o "" si el reason no es conocido. */
function failureDetail(reason: string | undefined, voice: string): string {
  const hint = reason === undefined ? undefined : reasonHint(reason, voice);
  return hint === undefined ? "" : ` (${reason}: ${hint})`;
}

/**
 * Despacha una notificación de escritorio silenciosa con la pista, vía el
 * despachador desanclado (dist/notification-deliver.js, junto a este bundle).
 * `VoiceProblem` no está en el catálogo de eventos, así que usa el icono
 * genérico; el título se fija con la marca. `voice` solo usa el despachador de
 * `notifications`, nunca al revés.
 */
function notifyVoiceProblem(hint: string): void {
  const built = buildNotificationPayload({
    eventType: "VoiceProblem",
    title: NOTIFICATION_BRAND_TITLE,
    message: hint.charAt(0).toUpperCase() + hint.slice(1),
    sound: false,
    silent: true,
    stdinJson: false,
  });
  if ("error" in built) {
    log(`aviso de voz no construido: ${built.error}`);
    return;
  }
  new DetachedNotificationDispatcher("VoiceProblem").notify(built);
}

// Pausa de respiración entre narraciones: evita que dos locuciones suenen pegadas.
const NARRATION_GAP_MS = 1_000;

// Ventana de inactividad antes de salir si la cola queda vacía.
const IDLE_MS = 5_000;
const IDLE_POLL_MS = 100;

/** Suspende el hilo actual de forma síncrona (sin event loop). */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Un worker.pid vacío solo puede ser un arranque a mitad de escritura o un
// resto de crash: se trata como ocupado hasta que envejece sin escribirse.
const STALE_EMPTY_PID_MS = 10_000;

function isStaleEmptyPidFile(pidPath: string): boolean {
  try {
    return (
      readFileSync(pidPath, "utf8").trim() === "" &&
      Date.now() - statSync(pidPath).mtimeMs > STALE_EMPTY_PID_MS
    );
  } catch {
    return false;
  }
}

/** Crea worker.pid con nuestro PID (`wx`) y verifica que quedó el nuestro. */
function createPidFile(pidPath: string): boolean {
  try {
    writeFileSync(pidPath, String(process.pid), {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
  } catch {
    return false;
  }
  // Verificación: si otro proceso reclamó el archivo entre la creación y la
  // escritura, el contenido no es el nuestro y la plaza no es nuestra.
  return readWorkerPid() === process.pid;
}

/**
 * Intenta adquirir el lock exclusivo del worker mediante worker.pid. La
 * recuperación de un dueño muerto reclama el archivo renombrándolo (atómico:
 * un solo proceso gana el renombre), verifica el contenido reclamado y solo
 * entonces crea el suyo; leer-borrar-crear a secas dejaba que dos procesos se
 * pisaran el archivo y creyeran tener la plaza a la vez.
 */
function acquireLock(): boolean {
  const pidPath = workerPidPath();
  if (createPidFile(pidPath)) return true;
  const owner = readWorkerPid();
  if (Number.isInteger(owner) && isAlive(owner)) return false;
  if (!Number.isInteger(owner) && !isStaleEmptyPidFile(pidPath)) return false;
  const claimPath = `${pidPath}.reclamar-${process.pid}`;
  try {
    renameSync(pidPath, claimPath);
  } catch {
    return false; // Otro proceso ganó el renombre o el archivo ya no está.
  }
  let claimed: number;
  try {
    claimed = Number.parseInt(readFileSync(claimPath, "utf8").trim(), 10);
  } catch {
    claimed = NaN;
  }
  if (Number.isInteger(claimed) && isAlive(claimed)) {
    // El archivo cambió bajo nuestros pies: restaurar y ceder.
    try {
      renameSync(claimPath, pidPath);
    } catch {
      // Si no se puede restaurar, el nuevo dueño manda.
    }
    return false;
  }
  rmSync(claimPath, { force: true });
  return createPidFile(pidPath);
}

/** Libera el lock solo si aún somos nosotros el dueño. */
function releaseLock(): void {
  try {
    if (readWorkerPid() === process.pid)
      rmSync(workerPidPath(), { force: true });
  } catch {
    // Nada que liberar.
  }
}

/**
 * Ejecuta `speech play --label <label> --voice <voz> --json` con timeout y
 * devuelve el resultado. Política de fallo:
 * cualquier exit ≠ 0 se registra en worker.log con su `reason` y su pista
 * cuando el envelope `--json` trae uno conocido (exit 3: `speech_not_found`,
 * `voice_not_found`, `no_output_device` o `audio_backend_unavailable`) y el
 * turno queda sin audio — sin re-sintetizado ni fallback a `speech say`. Un
 * timeout cuenta como fallo sin razón.
 */
async function runPlay(
  cliPath: string,
  label: string,
  voice: string,
): Promise<NarrationOutcome> {
  const args = ["speech", "play", "--label", label, "--voice", voice, "--json"];
  const res = await runCliWithTimeout(cliPath, args, {
    windowsHide: true,
    timeoutMs: PLAY_TIMEOUT_MS,
    killGraceMs: KILL_GRACE_MS,
  });
  if (res.timedOut) {
    log(`speech play timeout tras ${PLAY_TIMEOUT_MS} ms; proceso terminado`);
    return { ok: false };
  }
  if (res.code === 0) return { ok: true };
  const reason = failureReason(res.stdout);
  log(
    `speech play salió con código ${res.code}${failureDetail(reason, voice)}`,
  );
  return { ok: false, reason };
}

/**
 * Ejecuta `speech say --text <texto> --voice <voz> --daemon --json` con
 * timeout y devuelve el resultado; un exit ≠ 0 se registra con su `reason` y
 * su pista si es conocido. Un timeout cuenta como fallo sin razón.
 */
async function runSay(
  cliPath: string,
  text: string,
  voice: string,
): Promise<NarrationOutcome> {
  const args = [
    "speech",
    "say",
    "--text",
    text,
    "--voice",
    voice,
    "--daemon",
    "--json",
  ];
  const timeoutMs = sayTimeoutMs(text);
  const res = await runCliWithTimeout(cliPath, args, {
    windowsHide: true,
    timeoutMs,
    killGraceMs: KILL_GRACE_MS,
  });
  if (res.timedOut) {
    log(
      `speech say timeout tras ${timeoutMs} ms (${text.length} caracteres); proceso terminado`,
    );
    return { ok: false };
  }
  if (res.code === 0) return { ok: true };
  const reason = failureReason(res.stdout);
  log(`speech say salió con código ${res.code}${failureDetail(reason, voice)}`);
  return { ok: false, reason };
}

/**
 * Narra un ítem: construye el mensaje y lo reproduce o sintetiza vía el CLI
 * con la voz del ítem, y avisa por notificación si el resultado es un problema
 * de voz nuevo (y las notificaciones están activas). Devuelve false si la
 * narración está desactivada, tras descartar el resto de la cola.
 */
async function narrate(item: QueueItem): Promise<boolean> {
  const { payload, voice } = item;
  // La configuración efectiva es la instantánea anotada al encolar: este
  // worker heredó el entorno de su lanzamiento y puede haber sobrevivido a
  // cambios en /config. Solo la API key sale del entorno (no se persiste).
  if (!item.voiceEnabled) {
    clearQueue();
    return false;
  }
  const cfg = {
    ...loadConfig(),
    messageMode: item.messageMode,
    notificationsEnabled: item.notificationsEnabled,
  };

  const request = await buildMessage(payload, cfg);
  if (request.kind === "say" && !request.text) {
    log("mensaje vacío tras la construcción; nada que narrar");
    return true;
  }

  const cli = resolveCli();
  if (!cli) {
    log("ai-voice-interconnector no encontrado en PATH; se omite la narración");
    return true;
  }

  const outcome =
    request.kind === "play"
      ? await runPlay(cli, request.label, voice)
      : await runSay(cli, request.text, voice);
  // trackVoiceProblem solo da true ante un fallo con razón notificable, y
  // todas tienen pista en REASON_HINTS.
  const isNewProblem = trackVoiceProblem(voice, outcome);
  if (isNewProblem && cfg.notificationsEnabled && !outcome.ok) {
    const hint = reasonHint(outcome.reason ?? "", voice);
    if (hint !== undefined) notifyVoiceProblem(hint);
  }

  // Hueco entre narraciones para que no suenen pegadas.
  if (NARRATION_GAP_MS > 0) sleepSync(NARRATION_GAP_MS);
  return true;
}

/**
 * Drena la cola en orden hasta pasar la ventana de inactividad sin trabajo,
 * o hasta encontrar la narración desactivada.
 */
async function drainQueue(): Promise<void> {
  let lastActivity = Date.now();
  while (true) {
    const item = claimNext();
    if (!item) {
      // Nada pendiente: esperar un poco y reevaluar. Si pasa la ventana de
      // inactividad, salir.
      if (Date.now() - lastActivity > IDLE_MS) return;
      sleepSync(IDLE_POLL_MS);
      continue;
    }
    lastActivity = Date.now();
    if (!(await narrate(item))) return;
  }
}

// Restos de una reclamación del lock interrumpida por un crash entre el
// renombre y el borrado: solo se barren los envejecidos, nunca uno en curso.
const STALE_CLAIM_MS = 60_000;

function sweepStaleLockClaims(): void {
  try {
    for (const name of readdirSync(stateDir())) {
      if (!name.startsWith("worker.pid.reclamar-")) continue;
      const file = join(stateDir(), name);
      try {
        if (Date.now() - statSync(file).mtimeMs > STALE_CLAIM_MS)
          rmSync(file, { force: true });
      } catch {
        // Mejor esfuerzo: el próximo arranque lo reintenta.
      }
    }
  } catch {
    // Sin state dir legible no hay nada que barrer.
  }
}

async function main(): Promise<void> {
  ensureStateDir();
  sweepStaleLockClaims();

  // Lock exclusivo: si otro worker ya drena, este sale y deja que él lo haga.
  if (!acquireLock()) return;

  try {
    // Podar cola expirada y sobrante antes de empezar.
    pruneQueue({});
    // Entrega de la plaza sin ventana de pérdida: al vaciar la cola, liberar
    // el lock y solo entonces comprobar si entró algo nuevo mientras tanto.
    // Un hook que encoló en esa ventana vio el lock ocupado (o lo vio libre y
    // lanzó a otro worker, que es quien la toma): en cualquier caso hay un
    // dueño que drena. Sin el segundo drenado, un ítem encolado tras la
    // última lectura vacía pero antes de liberar quedaba huérfano hasta el
    // siguiente hook.
    for (;;) {
      await drainQueue();
      releaseLock();
      if (listPending().length === 0) break;
      if (!acquireLock()) break;
    }
  } finally {
    releaseLock();
  }
}

main().catch((err) => {
  log(`error del worker: ${err?.message ?? err}`);
  process.exit(0);
});
