// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Exclusión entre operaciones manuales de voz de narrate-ctl (`voice clone`,
// `voice remove`, `presynth`): el directorio `voice-operation.lock` del state
// dir, creado con `mkdir` exclusivo, con el PID del dueño en `owner`. Un PID
// vivo o un `owner` ausente o ilegible bloquean; un PID que ya no existe se
// reclama renombrando el directorio (un solo proceso gana el renombre) y se
// verifica el dueño reclamado antes de crear el propio. El worker y los hooks nunca lo toman, así que
// la narración no espera nunca a una operación manual. Límites aceptados: un
// PID reutilizado por otro proceso bloquea de más (lado seguro) y se resuelve
// borrando el directorio a mano, como indica el mensaje.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  ensureStateDir,
  stateDir,
  voiceOperationLockPath,
} from "../lib/state-dir.js";
import { isAlive } from "../lib/process.js";
import {
  claimStaleLock,
  readOwnerPid,
  releaseOwnedLockDir,
  STALE_CLAIM_MS,
  sweepStaleClaims,
} from "../lib/rename-claim.js";

/** Exit de narrate-ctl cuando otra operación de voz tiene el bloqueo. */
export const LOCK_BUSY_EXIT = 6;

// Reentrada desde el mismo proceso: `voice clone` reutiliza el bloqueo ya
// tomado para su pre-síntesis interna.
let depth = 0;

/**
 * Ejecuta `fn` con el bloqueo de operaciones manuales tomado y lo libera al
 * terminar, también ante una excepción. Si otra operación lo tiene, informa
 * por stderr y devuelve LOCK_BUSY_EXIT sin ejecutar `fn`.
 */
export function withVoiceOperationLock(fn: () => number): number {
  if (depth > 0) return runNested(fn);
  if (!acquire()) {
    console.error(
      "Hay otra operación de voz en curso; si no es así, borra " +
        `${voiceOperationLockPath()}.`,
    );
    return LOCK_BUSY_EXIT;
  }
  try {
    return runNested(fn);
  } finally {
    // Solo se libera lo que sigue siendo nuestro: si otro proceso reclamó y
    // recreó el directorio, borrarlo aquí expulsaría al dueño vigente.
    releaseOwnedLockDir(voiceOperationLockPath());
  }
}

function runNested(fn: () => number): number {
  depth += 1;
  try {
    return fn();
  } finally {
    depth -= 1;
  }
}

/**
 * Toma el bloqueo; con un dueño muerto lo reclama renombrando el directorio
 * (atómico: un solo proceso gana el renombre), verifica el dueño reclamado y
 * solo entonces crea el suyo. Borrar a secas permitía que dos procesos
 * retiraran el lock del otro y ejecutaran a la vez.
 */
// Restos de una reclamación interrumpida por un crash entre el renombre y el
// borrado: solo se barren los envejecidos, nunca uno en curso.
function sweepStaleOperationClaims(): void {
  sweepStaleClaims(
    stateDir(),
    `${basename(voiceOperationLockPath())}.reclamar-`,
    STALE_CLAIM_MS,
    true,
  );
}

function acquire(): boolean {
  ensureStateDir();
  sweepStaleOperationClaims();
  if (tryCreate()) return true;
  const owner = readOwner();
  if (owner === undefined || isAlive(owner)) return false;
  const lockDir = voiceOperationLockPath();
  const claimDir = `${lockDir}.reclamar-${process.pid}`;
  const claimed = claimStaleLock(
    lockDir,
    claimDir,
    () => readOwnerPid(claimDir),
    isAlive,
    true,
  );
  if (!claimed) return false;
  return tryCreate();
}

/**
 * mkdir exclusivo del directorio y escritura del PID; false si ya existe. Si
 * el PID no se puede escribir, retira el directorio antes de propagar el
 * error: un bloqueo sin `owner` bloquearía todas las operaciones siguientes.
 */
function tryCreate(): boolean {
  const dir = voiceOperationLockPath();
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  try {
    writeFileSync(join(dir, "owner"), String(process.pid), {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return true;
}

/** PID del dueño del bloqueo vigente, o undefined si falta o es ilegible. */
function readOwner(): number | undefined {
  return readOwnerPid(voiceOperationLockPath());
}
