// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Traduce el perfil de sonido del catálogo al nombre de sonido de cada plataforma.
import type { NotificationSoundProfile } from "./event-notification-profile.js";

/**
 * Tokens del catálogo (paridad BurntToast) → nombre simple de sonido WinRT
 * (`Default`, `IM`, `Reminder`, `SMS`, `Alarm7`), que es el vocabulario que
 * acepta el backend de toastify en Windows; un nombre con prefijo de
 * esquema se normaliza a ese mismo vocabulario.
 * @see https://learn.microsoft.com/en-us/uwp/schemas/tiles/toastschema/element-audio
 */
const WIN32_NOTIFICATION_SOUND: Record<string, string> = {
  Default: "Default",
  IM: "IM",
  Reminder: "Reminder",
  SMS: "SMS",
  LoopingAlarm7: "Alarm7",
};

export function toWin32NotificationSound(token: string): string {
  if (token.startsWith("Notification.Looping.")) {
    return token.slice("Notification.Looping.".length);
  }
  if (token.startsWith("Notification.")) {
    return token.slice("Notification.".length);
  }
  return WIN32_NOTIFICATION_SOUND[token] ?? "Default";
}

export function resolveNotificationSound(
  profile: NotificationSoundProfile | undefined,
  platform: NodeJS.Platform,
): boolean | string {
  if (!profile) {
    return false;
  }
  if (platform === "win32") {
    const token = profile.win32;
    if (token === false || token === undefined) {
      return false;
    }
    return toWin32NotificationSound(token);
  }
  if (platform === "darwin") {
    const name = profile.darwin;
    if (name === false || name === undefined) {
      return false;
    }
    return name;
  }
  if (platform === "linux") {
    return profile.linux === true;
  }
  return false;
}
