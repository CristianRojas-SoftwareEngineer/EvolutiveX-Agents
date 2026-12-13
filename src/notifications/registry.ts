// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Wrapper sobre `reg.exe` (built-in en Windows) para escribir, leer y
// borrar la clave de registro que registra el AUMID del plugin:
//
//   HKCU\Software\Classes\AppUserModelId\EvolutiveX.Agents
//     DisplayName (REG_SZ)         = "EvolutiveX Agents"
//     Icon        (REG_EXPAND_SZ)  = ruta al .ico (shell / acceso directo)
//     IconUri     (REG_SZ)         = ruta al .png estable (header WinRT)
//     IconBackgroundColor (REG_SZ) = "0" (sin tinte de acento extra)
//     ShowInSettings (REG_DWORD)   = 0
//     ShortcutEngine (REG_SZ)      = "snoretoast"
import { execFile } from "node:child_process";
import type { ExecFileOptions } from "node:child_process";
import { join } from "node:path";

const REG_KEY_BASE = "HKCU\\Software\\Classes\\AppUserModelId";

// `reg.exe` por ruta absoluta bajo SystemRoot: el PATH del proceso que
// entrega puede no incluir System32 (entornos de hook desanclados), y una
// búsqueda por PATH fallaría con ENOENT aunque el registro exista.
const REG_EXE = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "reg.exe",
);

const EXEC_OPTS: ExecFileOptions = { windowsHide: true };

// `reg.exe` exit codes:
//   0 = success
//   1 = failed (e.g. key not found on `reg query`, permission denied)
const REG_NOT_FOUND_EXIT_CODE = 1;

export type RegExecError = Error & {
  code?: number | string | null;
  stdout?: string;
  stderr?: string;
};

export type RegExecFn = (
  cmd: string,
  args: string[],
  opts: ExecFileOptions,
  cb: (
    err: RegExecError | null,
    stdout: string | Buffer,
    stderr: string | Buffer,
  ) => void,
) => void;

export const regExecProvider: { execFile: RegExecFn } = {
  execFile: (cmd, args, opts, cb) => {
    execFile(cmd, args, opts, (err, stdout, stderr) => {
      cb(err as RegExecError | null, stdout, stderr);
    });
  },
};

function buildKey(aumid: string): string {
  return `${REG_KEY_BASE}\\${aumid}`;
}

function execReg(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    regExecProvider.execFile(
      REG_EXE,
      args,
      EXEC_OPTS,
      (err, stdout, stderr) => {
        const out =
          typeof stdout === "string" ? stdout : stdout.toString("utf8");
        const errOut =
          typeof stderr === "string" ? stderr : stderr.toString("utf8");
        if (err) {
          reject(Object.assign(err, { stdout: out, stderr: errOut }));
          return;
        }
        resolve({ stdout: out, stderr: errOut });
      },
    );
  });
}

export const REG_SHORTCUT_ENGINE = "ShortcutEngine";

export interface RegistryState {
  exists: boolean;
  displayName?: string;
  icon?: string;
  iconUri?: string;
  shortcutEngine?: string;
}

/**
 * Lee la clave de registro del AUMID. Devuelve `exists: false` si la
 * clave no existe (cualquier otro error se propaga).
 */
export async function readRegistry(aumid: string): Promise<RegistryState> {
  try {
    const { stdout } = await execReg(["query", buildKey(aumid)]);
    return parseRegistryQuery(stdout);
  } catch (err) {
    if (isKeyNotFound(err)) return { exists: false };
    throw err;
  }
}

/** Valores del AUMID en la salida de `reg query` de una clave existente. */
function parseRegistryQuery(stdout: string): RegistryState {
  const result: RegistryState = { exists: true };
  for (const line of stdout.split(/\r?\n/)) {
    const match =
      /^\s+(DisplayName|Icon|IconUri|ShortcutEngine)\s+REG_(?:SZ|EXPAND_SZ|DWORD)\s+(.*?)\s*$/i.exec(
        line,
      );
    if (match) {
      const name = String(match[1]).toLowerCase();
      const value = String(match[2]);
      if (name === "displayname") result.displayName = value;
      if (name === "icon") result.icon = value;
      if (name === "iconuri") result.iconUri = value;
      if (name === "shortcutengine") result.shortcutEngine = value;
    }
  }
  return result;
}

/** ¿El fallo de `reg query` significa que la clave no existe? */
function isKeyNotFound(err: unknown): boolean {
  const code = (err as RegExecError).code;
  if (
    code === REG_NOT_FOUND_EXIT_CODE ||
    code === String(REG_NOT_FOUND_EXIT_CODE)
  ) {
    return true;
  }
  const stderr = (err as { stderr?: string }).stderr ?? "";
  return /unable to find/i.test(stderr);
}

/**
 * Escribe (o sobrescribe con `/f`) el branding del AUMID en registro.
 * `iconIcoPath` → shell (`Icon`); `iconUriPath` → header del toast (`IconUri`, suele ser el .png).
 */
export async function writeRegistry(
  aumid: string,
  displayName: string,
  iconIcoPath: string,
  iconUriPath: string,
): Promise<void> {
  const key = buildKey(aumid);
  // [nombre del valor, tipo REG_*, dato] en el orden de escritura estable.
  const values: Array<[string, string, string]> = [
    ["DisplayName", "REG_SZ", displayName],
    ["Icon", "REG_EXPAND_SZ", iconIcoPath],
    ["IconUri", "REG_SZ", iconUriPath],
    ["IconBackgroundColor", "REG_SZ", "0"],
    ["ShowInSettings", "REG_DWORD", "0"],
    [REG_SHORTCUT_ENGINE, "REG_SZ", "snoretoast"],
  ];
  for (const [name, type, data] of values) {
    await execReg(["add", key, "/v", name, "/t", type, "/d", data, "/f"]);
  }
}

/**
 * Borra la clave del AUMID. Es no-op si no existe.
 */
export async function deleteRegistry(aumid: string): Promise<void> {
  try {
    await execReg(["delete", buildKey(aumid), "/f"]);
  } catch (err) {
    if (isKeyNotFound(err)) return; // no-op: la clave ya no existe
    throw err;
  }
}
