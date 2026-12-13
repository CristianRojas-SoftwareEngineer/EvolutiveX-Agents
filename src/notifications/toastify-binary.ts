// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Resolución del binario toastify vendorizado por plataforma y arquitectura.
// Los binarios viven en vendor/toastify/<so>-<arch>/ commiteados y fijados
// por el manifiesto SHA-256 que verifica build.mjs; sin correspondencia en
// esta tabla no hay entrega (código cerrado notifier_unavailable).
import { join } from "node:path";

const TARGETS: Record<string, string> = {
  "win32/x64": "toastify/windows-x64/toastify.exe",
  "linux/x64": "toastify/linux-x64/toastify",
  "linux/arm64": "toastify/linux-arm64/toastify",
  "darwin/arm64": "toastify/macos-arm64/toastify",
  "darwin/x64": "toastify/macos-x64/toastify",
};

/** Ruta relativa (con `/`) del binario para la plataforma, o undefined. */
export function toastifyBinaryRelPath(
  platform: string,
  arch: string,
): string | undefined {
  return TARGETS[`${platform}/${arch}`];
}

/** Ruta absoluta del binario vendorizado, o undefined si no hay para la plataforma. */
export function resolveToastifyBinary(
  pluginRoot: string,
  platform: string = process.platform,
  arch: string = process.arch,
): string | undefined {
  const rel = toastifyBinaryRelPath(platform, arch);
  if (rel === undefined) return undefined;
  return join(pluginRoot, "vendor", ...rel.split("/"));
}
