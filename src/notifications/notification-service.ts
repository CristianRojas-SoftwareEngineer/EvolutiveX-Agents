// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Puerto del servicio de notificaciones de escritorio.
// Sin imports de infraestructura: no binario toastify, no fs, no os, no path.
import type { NotificationPayload } from "./types.js";

/**
 * Contrato mínimo del servicio: un único método `notify`.
 * Hay dos implementaciones: la entrega en el mismo proceso
 * (`ToastifyNotificationAdapter`, ejecuta el binario `toastify` vendorizado
 * y espera al backend) y el despacho desanclado
 * (`DetachedNotificationDispatcher`, lanza `notification-deliver.js` sin
 * esperar). Este puerto permanece agnóstico del canal.
 */
export interface NotificationService {
  notify(payload: NotificationPayload): Promise<void> | void;
}

/**
 * Códigos cerrados de fallo de entrega: el texto de un error de backend
 * nunca llega al registro ni a la CLI; el adaptador lo traduce a uno de
 * estos códigos y el núcleo de entrega vuelve a validarlos.
 */
export const DELIVERY_ERROR_CODES = [
  "notifier_unavailable",
  "backend_timeout",
  "backend_failed",
] as const;

export type DeliveryErrorCode = (typeof DELIVERY_ERROR_CODES)[number];

export function isDeliveryErrorCode(value: string): value is DeliveryErrorCode {
  return (DELIVERY_ERROR_CODES as readonly string[]).includes(value);
}
