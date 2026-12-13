// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Diagnóstico del notificador del sistema para `narrate-ctl status`: comprueba
// el binario toastify vendorizado para la plataforma actual y, en Windows,
// el registro AUMID del que depende la atribución del toast.
import { existsSync } from "node:fs";
import { resolvePluginRoot } from "./event-image-paths.js";
import { readRegistrationState } from "./register.js";
import { resolveToastifyBinary } from "./toastify-binary.js";

export interface NotifierDiagnostic {
  available: boolean;
  detail: string;
}

export interface NotifierDiagnosticDeps {
  pluginRoot: () => string;
  fileExists: (path: string) => boolean;
  readRegistrationState: () => Promise<{ status: string }>;
  arch: string;
}

export const defaultNotifierDiagnosticDeps: NotifierDiagnosticDeps = {
  pluginRoot: () => resolvePluginRoot(),
  fileExists: existsSync,
  readRegistrationState,
  arch: process.arch,
};

export async function diagnoseNotifier(
  platform: NodeJS.Platform = process.platform,
  deps: NotifierDiagnosticDeps = defaultNotifierDiagnosticDeps,
): Promise<NotifierDiagnostic> {
  const binary = resolveToastifyBinary(deps.pluginRoot(), platform, deps.arch);
  if (binary === undefined) {
    return {
      available: false,
      detail: `toastify no disponible para ${platform}/${deps.arch} en el paquete`,
    };
  }
  if (!deps.fileExists(binary)) {
    return { available: false, detail: `toastify ausente: ${binary}` };
  }
  if (platform !== "win32") {
    return { available: true, detail: "toastify presente" };
  }
  let registro: string;
  try {
    registro = (await deps.readRegistrationState()).status;
  } catch {
    registro = "ilegible";
  }
  // El estado sigue siendo el valor máquina del contrato; solo se traduce al mostrarlo.
  const registroVisible =
    { partial: "parcial", absent: "ausente" }[registro] ?? registro;
  return {
    available: true,
    detail:
      registro === "registered"
        ? "toastify presente; registro AUMID al día"
        : `toastify presente; registro AUMID ${registroVisible} (ejecuta notification-register --install para repararlo)`,
  };
}
