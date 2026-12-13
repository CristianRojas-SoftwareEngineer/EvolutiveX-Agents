// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Adaptador concreto que ejecuta el binario toastify vendorizado.
// El cuerpo viaja por stdin (argumento `-`); el título va como posicional y
// es visible en el argv del proceso hijo durante su corta ejecución. El
// resultado del backend se traduce a códigos cerrados de entrega, sin
// propagar jamás el texto de error ni la línea de comando.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolvePluginRoot } from "./event-image-paths.js";
import {
  isDeliveryErrorCode,
  type NotificationService,
} from "./notification-service.js";
import { readRegistrationState } from "./register.js";
import { resolveToastifyBinary } from "./toastify-binary.js";
import {
  NOTIFICATION_DISPLAY_NAME,
  type NotificationPayload,
} from "./types.js";

export type ToastifyExecutor = (
  binary: string,
  args: string[],
  stdinText: string,
) => Promise<void>;

export interface ToastifyNotificationAdapterDeps {
  executor?: ToastifyExecutor;
  /** Ruta explícita del binario (tests); salta la resolución por plataforma y su comprobación de existencia. */
  binaryPath?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  readRegistrationState?: () => Promise<{
    status: string;
    registryOk?: boolean;
    registryReadError?: string;
  }>;
}

const EXEC_TIMEOUT_MS = 10_000;

// Nombres de sonido WinRT que toastify entiende a través de
// tauri-winrt-notification: simples y loopables de una sola reproducción.
const WIN32_SOUND_NAMES = new Set([
  "Default",
  "IM",
  "Mail",
  "Reminder",
  "SMS",
  ...Array.from({ length: 10 }, (_, i) =>
    i === 0 ? "Alarm" : `Alarm${i + 1}`,
  ),
  ...Array.from({ length: 10 }, (_, i) => (i === 0 ? "Call" : `Call${i + 1}`)),
]);

/**
 * Traduce el sonido del payload al `--sound-name` de toastify, o undefined
 * para no pedir sonido expreso. En Windows la omisión es silencio real
 * (`<audio silent="true"/>`); en Linux y macOS la omisión deja el sonido
 * por defecto del sistema. Los nombres con prefijo de esquema WinRT
 * (`Notification.Looping.Alarm7`) pierden el prefijo y un nombre
 * desconocido cae a `Default`.
 */
export function toastifySoundName(
  payload: NotificationPayload,
  platform: NodeJS.Platform,
): string | undefined {
  if (payload.silent === true) return undefined;
  const sound = payload.sound;
  if (sound === undefined || sound === false) return undefined;
  if (sound === true) return platform === "win32" ? "Default" : undefined;
  if (platform !== "win32") return sound;
  const stripped = sound.startsWith("Notification.Looping.")
    ? sound.slice("Notification.Looping.".length)
    : sound.startsWith("Notification.")
      ? sound.slice("Notification.".length)
      : sound;
  return WIN32_SOUND_NAMES.has(stripped) ? stripped : "Default";
}

function defaultExecutor(
  binary: string,
  args: string[],
  stdinText: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = execFile(
      binary,
      args,
      {
        shell: false,
        timeout: EXEC_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
      (err) => {
        if (!err) {
          resolve();
          return;
        }
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          reject(new Error("notifier_unavailable"));
        } else if (
          (err as { killed?: boolean }).killed ||
          code === "ETIMEDOUT"
        ) {
          reject(new Error("backend_timeout"));
        } else {
          reject(new Error("backend_failed"));
        }
      },
    );
    child.stdin?.on("error", () => {
      // El proceso ya terminó o no acepta la entrada: el callback resuelve el resultado.
    });
    child.stdin?.end(stdinText);
  });
}

export class ToastifyNotificationAdapter implements NotificationService {
  private readonly executor: ToastifyExecutor;
  private readonly binaryPath?: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly depsReadRegistrationState: ToastifyNotificationAdapterDeps["readRegistrationState"];
  private registrationPromise?: Promise<{
    status: string;
    registryOk?: boolean;
    registryReadError?: string;
  }>;

  constructor(deps: ToastifyNotificationAdapterDeps = {}) {
    this.executor = deps.executor ?? defaultExecutor;
    this.binaryPath = deps.binaryPath;
    this.platform = deps.platform ?? process.platform;
    this.arch = deps.arch ?? process.arch;
    this.depsReadRegistrationState = deps.readRegistrationState;
  }

  private resolveBinary(): string {
    if (this.binaryPath !== undefined) return this.binaryPath;
    const resolved = resolveToastifyBinary(
      resolvePluginRoot(),
      this.platform,
      this.arch,
    );
    if (resolved === undefined || !existsSync(resolved)) {
      throw new Error("notifier_unavailable");
    }
    return resolved;
  }

  /**
   * En Windows el `--app-id` solo surte efecto si la clave del registro
   * AUMID existe: con el registro ausente el sistema descarta el toast en
   * silencio aunque el proceso salga con 0. Se pasa el flag con el registro
   * al día, con la clave válida aunque el acceso directo no lo esté, y
   * también cuando la lectura del registro falló —el registro puede existir
   * y lo que falló es leerlo en este proceso—; solo se omite cuando consta
   * ausente o parcial sin clave válida, y el toast se muestra entonces con
   * la atribución por defecto del sistema.
   */
  private async shouldUseAppId(payload: NotificationPayload): Promise<boolean> {
    if (this.platform !== "win32" || payload.appId === undefined) return false;
    this.registrationPromise ??= (
      this.depsReadRegistrationState ?? readRegistrationState
    )().catch(() => ({ status: "absent" as const }));
    const state = await this.registrationPromise;
    return (
      state.status === "registered" ||
      state.registryOk === true ||
      state.registryReadError !== undefined
    );
  }

  async notify(payload: NotificationPayload): Promise<void> {
    const binary = this.resolveBinary();
    const sound = toastifySoundName(payload, this.platform);
    const useAppId = await this.shouldUseAppId(payload);
    // La imagen del evento viaja como icono en Linux (`--icon`) y como
    // imagen en macOS y Windows (`--image`). El binario de Windows vendorizado
    // incluye un parche local sobre notify-rust que emite esa imagen como
    // icono pequeño en la cabecera (placement appLogoOverride, recorte
    // circular) en lugar de la imagen grande sin placement que pinta el
    // sistema por defecto; el parche versionado en
    // `patches/notify-rust-windows-icon-placement.patch` se aplica al
    // compilar el binario vendorizado.
    const args = [
      "send",
      "--app-name",
      NOTIFICATION_DISPLAY_NAME,
      ...(sound !== undefined ? ["--sound-name", sound] : []),
      ...(useAppId ? ["--app-id", payload.appId!] : []),
      ...(payload.icon !== undefined
        ? [this.platform === "linux" ? "--icon" : "--image", payload.icon]
        : []),
      payload.title,
      "-",
    ];
    // El error crudo del backend se descarta a propósito: solo sobrevive el
    // código cerrado, así ninguna cadena del payload puede filtrarse.
    let failureCode: string | undefined;
    try {
      await this.executor(binary, args, payload.message);
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      failureCode = isDeliveryErrorCode(message) ? message : "backend_failed";
    }
    if (failureCode !== undefined) throw new Error(failureCode);
  }
}
