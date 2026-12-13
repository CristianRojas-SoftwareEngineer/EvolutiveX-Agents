// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Dependencias reales del núcleo de entrega: el binario toastify vendorizado
// y el log. Solo lo importan los bundles que entregan (notification-deliver
// y notification-cli); el hook y el worker de voz no.
import { appendNotificationLog } from "./delivery.js";
import type { DeliveryDeps } from "./delivery.js";
import { ToastifyNotificationAdapter } from "./toastify-notification-adapter.js";

export function createDeliveryDeps(): DeliveryDeps {
  return {
    notifier: new ToastifyNotificationAdapter(),
    now: () => Date.now(),
    log: appendNotificationLog,
  };
}
