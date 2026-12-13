// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Primitivo común de reclamación por renombre: reclama solo locks de dueños
// muertos, restaura intacto un lock cuyo dueño cambió a uno vivo, libera solo
// el lock propio y barre únicamente restos envejecidos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isAlive } from "../src/lib/process.js";
import {
  claimStaleLock,
  readOwnerPid,
  releaseOwnedLockDir,
  sweepStaleClaims,
} from "../src/lib/rename-claim.js";
import { makeTempDir } from "./helpers.js";

function makeLock(ownerPid: number): { lock: string; claim: string } {
  const dir = makeTempDir("avi-claim-test-");
  const lock = join(dir, "test.lock");
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, "owner"), String(ownerPid));
  return { lock, claim: `${lock}.reclamar-999` };
}

test("claimStaleLock retira el lock de un dueño muerto y deja la plaza libre", () => {
  const { lock, claim } = makeLock(999999);
  assert.equal(
    claimStaleLock(lock, claim, () => readOwnerPid(claim), isAlive, true),
    true,
  );
  assert.equal(existsSync(lock), false);
  assert.equal(existsSync(claim), false);
});

test("claimStaleLock restaura sin tocar un lock cuyo dueño reclamado sigue vivo", () => {
  const { lock, claim } = makeLock(process.pid);
  assert.equal(
    claimStaleLock(lock, claim, () => readOwnerPid(claim), isAlive, true),
    false,
  );
  assert.equal(readOwnerPid(lock), process.pid);
  assert.equal(existsSync(claim), false);
});

test("releaseOwnedLockDir solo libera el lock propio", () => {
  const foreign = makeLock(999999);
  releaseOwnedLockDir(foreign.lock);
  assert.equal(existsSync(foreign.lock), true, "el lock ajeno sobrevive");
  const own = makeLock(process.pid);
  releaseOwnedLockDir(own.lock);
  assert.equal(existsSync(own.lock), false);
});

test("sweepStaleClaims barre solo restos envejecidos, nunca uno en curso", () => {
  const dir = makeTempDir("avi-claim-sweep-");
  const fresh = join(dir, "lock.reclamar-1");
  const old = join(dir, "lock.reclamar-2");
  mkdirSync(fresh);
  mkdirSync(old);
  const past = new Date(Date.now() - 120_000);
  utimesSync(old, past, past);
  sweepStaleClaims(dir, "lock.reclamar-", 60_000, true);
  assert.equal(existsSync(fresh), true);
  assert.equal(existsSync(old), false);
});
