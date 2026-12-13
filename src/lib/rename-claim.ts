// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Primitivas compartidas de reclamación de locks por renombre atómico, usadas
// por el lock del worker (archivo worker.pid), el lock de operaciones de voz
// (directorio con owner) y el lock de secuencia de la cola (directorio con
// owner). Renombrar es la única operación atómica disponible: un solo proceso
// gana el renombre del lock obsoleto, verifica el dueño reclamado y solo
// entonces crea el suyo; leer-borrar-crear a secas dejaba que dos procesos se
// pisaran el lock y creyeran tener la plaza a la vez.
import {
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

// Antigüedad mínima para barrer el resto de una reclamación interrumpida por
// un crash entre el renombre y el borrado; nunca se barre una en curso.
export const STALE_CLAIM_MS = 60_000;

function removePath(path: string, recursive: boolean): void {
  rmSync(path, recursive ? { recursive: true, force: true } : { force: true });
}

/**
 * Lee el PID del archivo `owner` de un directorio de lock; undefined si falta
 * o no es un entero positivo.
 */
export function readOwnerPid(dir: string): number | undefined {
  try {
    const pid = Number(readFileSync(join(dir, "owner"), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reclama un lock obsoleto renombrándolo a `claimPath` y verificando al dueño
 * reclamado: si sigue vivo se restaura el lock y se devuelve false; si murió
 * (o ya no es legible) se retira la reclamación y se devuelve true para que el
 * llamador cree el suyo. False también si otro proceso ganó el renombre.
 */
export function claimStaleLock(
  lockPath: string,
  claimPath: string,
  readClaimedOwner: () => number | undefined,
  isAliveOwner: (owner: number) => boolean,
  recursive: boolean,
): boolean {
  try {
    renameSync(lockPath, claimPath);
  } catch {
    return false;
  }
  const claimed = readClaimedOwner();
  if (claimed !== undefined && isAliveOwner(claimed)) {
    try {
      renameSync(claimPath, lockPath);
    } catch {
      // Si no se puede restaurar, el nuevo dueño manda.
    }
    return false;
  }
  removePath(claimPath, recursive);
  return true;
}

/**
 * Libera un directorio de lock solo si su `owner` sigue siendo nuestro PID:
 * borrarlo sin verificar expulsaría a un dueño que reclamó y recreó el lock
 * mientras tanto.
 */
export function releaseOwnedLockDir(lockDir: string): void {
  if (readOwnerPid(lockDir) === process.pid) removePath(lockDir, true);
}

/**
 * Barre restos de reclamaciones (`<prefijo>*`) envejecidos más de `maxAgeMs`
 * en un directorio. Mejor esfuerzo: ante cualquier fallo de lectura se sale
 * sin barrer y el próximo arranque lo reintenta.
 */
export function sweepStaleClaims(
  dir: string,
  prefix: string,
  maxAgeMs: number,
  recursive: boolean,
): void {
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix)) continue;
      const path = join(dir, name);
      try {
        if (Date.now() - statSync(path).mtimeMs > maxAgeMs)
          removePath(path, recursive);
      } catch {
        // Mejor esfuerzo por resto: se sigue con el siguiente.
      }
    }
  } catch {
    // Sin directorio legible no hay nada que barrer.
  }
}
