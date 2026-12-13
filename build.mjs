// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Compila los entry points de src/ a bundles autocontenidos en
// plugins/evolutivex-agents/dist/ con esbuild, regenera el manifiesto
// SHA-256 de los binarios vendorizados en plugins/evolutivex-agents/vendor/
// (toastify compilado desde el commit fijado y SnoreToast para el registro
// AUMID, ambos commiteados) y copia LICENSE y NOTICE desde la raíz (única
// fuente editable) al paquete del plugin. Sin --check: escribe dist/, el
// manifiesto de vendor/, LICENSE y NOTICE. Con --check: verifica que están
// sincronizados con src/ y con la raíz (usado por CI) sin tocar el árbol.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { copyFile, readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const root = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(root, "plugins", "evolutivex-agents");
const distDir = join(pluginRoot, "dist");
const vendorOutDir = join(pluginRoot, "vendor");
const VENDOR_MANIFEST = "SHA256SUMS";
const LICENSE_FILES = ["LICENSE", "NOTICE"];

/** SHA-256 hex de un archivo del árbol vendorizado. */
async function sha256File(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

/** Líneas `<hash>  <ruta>` de cada archivo de vendor/ salvo el manifiesto. */
async function vendorManifestLines() {
  const files = (await listTreeFiles(vendorOutDir)).filter(
    (rel) => rel !== VENDOR_MANIFEST,
  );
  const lines = [];
  for (const rel of files) {
    lines.push(`${await sha256File(join(vendorOutDir, rel))}  ${rel}`);
  }
  return lines;
}

/** Regenera `vendor/SHA256SUMS` desde el árbol commiteado (modo escritura). */
async function writeVendorManifest() {
  const lines = await vendorManifestLines();
  await writeFile(
    join(vendorOutDir, VENDOR_MANIFEST),
    lines.join("\n") + "\n",
    "utf8",
  );
}

/** true si el manifiesto commiteado no coincide con el árbol vendorizado. */
async function vendorManifestDrift() {
  let recorded;
  try {
    recorded = await readFile(join(vendorOutDir, VENDOR_MANIFEST), "utf8");
  } catch {
    return true;
  }
  const expected = (await vendorManifestLines()).join("\n") + "\n";
  return recorded.replaceAll("\r\n", "\n") !== expected;
}

/** Lista recursiva de archivos de un directorio, con rutas `/` relativas y ordenadas. */
async function listTreeFiles(dir) {
  const out = [];
  async function walk(current, prefix) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(current, entry.name), rel);
      else if (entry.isFile()) out.push(rel);
    }
  }
  await walk(dir, "");
  return out.sort();
}

const ENTRY_POINTS = {
  "narrate-hook": "src/voice/narrate-hook.ts",
  "narrate-worker": "src/voice/narrate-worker.ts",
  "health-check": "src/voice/health-check.ts",
  "narrate-ctl": "src/narrate-ctl.ts",
  "notification-hook": "src/notifications/notification-hook.ts",
  "notification-deliver": "src/notifications/deliver-entry.ts",
  "notification-cli": "src/notifications/cli.ts",
  "notification-register": "src/notifications/register.ts",
};

// Reglas de arquitectura verificadas contra el grafo real de cada bundle
// (metafile de esbuild): el hook solo decide y despacha, así que no contiene
// código de entrega; y los bundles del canal de notificaciones no contienen
// el canal de voz.
const HOOK_FORBIDDEN = [
  "node_modules/commander/",
  "src/notifications/toastify-notification-adapter.ts",
];
const VOICE_FREE_BUNDLES = [
  "notification-hook",
  "notification-deliver",
  "notification-cli",
  "notification-register",
];

/** Violaciones de las reglas de dependencia; cada una nombra bundle y módulo. */
function architectureViolations(metafile) {
  const violations = [];
  const inputsOf = (bundle) =>
    Object.entries(metafile.outputs)
      .filter(
        ([out]) =>
          relative(distDir, join(root, out)).replaceAll("\\", "/") ===
          `${bundle}.js`,
      )
      .flatMap(([, meta]) => Object.keys(meta.inputs));
  for (const input of inputsOf("notification-hook")) {
    const forbidden = HOOK_FORBIDDEN.find((f) => input.includes(f));
    if (forbidden) {
      violations.push(
        `notification-hook incluye ${input}: el hook solo decide y despacha, no puede contener código de entrega`,
      );
    }
  }
  for (const bundle of VOICE_FREE_BUNDLES) {
    for (const input of inputsOf(bundle)) {
      if (input.startsWith("src/voice/")) {
        violations.push(
          `${bundle} incluye ${input}: los bundles de notificaciones no pueden contener src/voice/`,
        );
      }
    }
  }
  return violations;
}

/** @type {import("esbuild").BuildOptions} */
const baseOptions = {
  metafile: true,
  entryPoints: Object.fromEntries(
    Object.entries(ENTRY_POINTS).map(([name, path]) => [
      name,
      join(root, path),
    ]),
  ),
  outdir: distDir,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  minify: false,
  sourcemap: false,
  // Bundle autocontenido: empaqueta commander dentro de dist/ (toastify es un binario externo vendorizado en vendor/)
  // e inyecta createRequire/__dirname para módulos CJS empacados en ESM.
  banner: {
    js: [
      "// Generado por build.mjs (esbuild). No editar a mano; editar src/ y recompilar.",
      'import { createRequire as __createRequire } from "node:module";',
      'import { fileURLToPath as __fileURLToPath } from "node:url";',
      'import { dirname as __pathDirname } from "node:path";',
      "const require = __createRequire(import.meta.url);",
      "const __filename = __fileURLToPath(import.meta.url);",
      "const __dirname = __pathDirname(__filename);",
    ].join("\n"),
  },
};

// Transcript enriquecido: se ejecuta en el sandbox de function hooks de Claude
// Code (sin Node ni sistema de archivos), así que se empaqueta neutral y sin
// el banner de Node.
/** @type {import("esbuild").BuildOptions} */
const transcriptOptions = {
  entryPoints: {
    transcript: join(pluginRoot, "src/transcript/index.ts"),
  },
  outdir: distDir,
  bundle: true,
  platform: "neutral",
  format: "esm",
  minify: false,
  sourcemap: false,
};

const isCheck = process.argv.includes("--check");

if (isCheck) {
  const results = await Promise.all([
    build({ ...baseOptions, write: false }),
    build({ ...transcriptOptions, write: false }),
  ]);
  let drift = false;
  const violations = architectureViolations(results[0].metafile);
  for (const violation of violations) {
    drift = true;
    console.error(`regla de arquitectura violada: ${violation}`);
  }
  for (const out of results.flatMap((result) => result.outputFiles)) {
    const rel = relative(distDir, out.path);
    let current = "";
    try {
      current = await readFile(out.path, "utf8");
    } catch {
      current = "\0__MISSING__";
    }
    if (current !== out.text) {
      drift = true;
      console.error(
        `dist desincronizado: ${rel} difiere de la compilación de src/`,
      );
    }
  }
  // vendor/ son binarios commiteados (toastify vendorizado y SnoreToast del
  // registro): el manifiesto SHA-256 commiteado fija su contenido exacto, así
  // que un binario alterado rompe el gate aunque nadie regenere nada.
  if (await vendorManifestDrift()) {
    drift = true;
    console.error(
      "plugins/evolutivex-agents/vendor/SHA256SUMS no coincide con el árbol vendorizado. Ejecuta `npm run build` y commitea el manifiesto resultante.",
    );
  }
  for (const name of LICENSE_FILES) {
    let source = "";
    let packaged = "";
    try {
      source = await readFile(join(root, name), "utf8");
    } catch {
      source = "\0__MISSING__";
    }
    try {
      packaged = await readFile(join(pluginRoot, name), "utf8");
    } catch {
      packaged = "\0__MISSING__";
    }
    if (source !== packaged) {
      drift = true;
      console.error(`${name} del plugin difiere de la raíz del repositorio.`);
    }
  }
  if (drift) {
    console.error(
      "\nEjecuta `npm run build` y commitea dist/, vendor/, LICENSE y NOTICE del plugin.",
    );
    process.exit(1);
  }
  console.log("plugins/evolutivex-agents/dist/ está sincronizado con src/.");
} else {
  await Promise.all([build(baseOptions), build(transcriptOptions)]);
  await writeVendorManifest();
  for (const name of LICENSE_FILES) {
    await copyFile(join(root, name), join(pluginRoot, name));
  }
  console.log(
    `Compilados ${Object.keys(ENTRY_POINTS).length + 1} bundles en dist/.`,
  );
}
