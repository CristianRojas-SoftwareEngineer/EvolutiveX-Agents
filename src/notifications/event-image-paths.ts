// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

import { existsSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resuelve la raíz del paquete del plugin (`plugins/evolutivex-agents/`)
 * tanto al ejecutarse desde `plugins/evolutivex-agents/dist/*.js` como desde
 * `src/notifications/*.ts` o `tests/.build/*.js` en el workspace.
 */
export function resolvePluginRoot(metaUrl: string = import.meta.url): string {
  let dir = dirname(fileURLToPath(metaUrl));
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(dir, "assets", "notifications"))) {
      return dir;
    }
    const packagedRoot = join(dir, "plugins", "evolutivex-agents");
    if (existsSync(join(packagedRoot, "assets", "notifications"))) {
      return packagedRoot;
    }
    const parent = resolvePath(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return resolvePath(dirname(fileURLToPath(metaUrl)), "..");
}

/** Permite sustituir el directorio de iconos de eventos en tests (ESM no intercepta llamadas internas). */
export const eventIconsDirProvider = {
  get(): string {
    return join(resolvePluginRoot(), "assets", "notifications", "events");
  },
};

export function getEventIconsDir(): string {
  return eventIconsDirProvider.get();
}

export function resolveEventImagePath(filename: string): string | undefined {
  const iconPath = join(getEventIconsDir(), filename);
  return existsSync(iconPath) ? iconPath : undefined;
}
