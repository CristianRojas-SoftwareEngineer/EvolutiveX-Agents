// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Gate de la política de idioma por capas: cada clase de defecto corregida en
// la canonización tiene aquí una aserción que falla si reaparece. Los conteos
// de artefactos ignoran bloques de código y citas entrecomilladas, donde las
// frases literales en español de activación son datos legítimos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const ES_STOP =
  /\b(el|la|los|las|de|en|para|con|una|que|se|del|por|y|es|al|cuando|antes)\b/gi;
const EN_STOP =
  /\b(the|and|with|for|when|your|you|this|that|are|from|into|each|before|after)\b/gi;

function proseOnly(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, "")
    .replace(/"[^"\n]*"|«[^»]*»/g, "");
}

const LLM_ARTIFACTS = [
  "plugins/evolutivex-agents/commands/install.md",
  "plugins/evolutivex-agents/commands/uninstall.md",
  "plugins/evolutivex-agents/commands/voice.md",
  "plugins/evolutivex-agents/skills/narrate/SKILL.md",
  ".claude/skills/sync-with-engine/SKILL.md",
  ".claude/skills/review-circleci-pipeline-logs/SKILL.md",
];

test("todo artefacto LLM del repo está en inglés fuera de citas y código", () => {
  for (const rel of LLM_ARTIFACTS) {
    if (!existsSync(join(ROOT, rel))) continue;
    const prose = proseOnly(read(rel));
    const es = prose.match(ES_STOP)?.length ?? 0;
    const en = prose.match(EN_STOP)?.length ?? 0;
    assert.ok(
      en >= es * 3,
      `${rel}: el cuerpo no está dominado por el inglés (ES=${es}, EN=${en})`,
    );
  }
});

test("los artefactos del plugin exigen el español en su salida al usuario", () => {
  for (const rel of LLM_ARTIFACTS.slice(0, 5)) {
    assert.match(
      read(rel),
      /respond to the user in Spanish|user-facing|user-facing output/,
      rel,
    );
  }
});

test("los literales visibles al usuario están en español", () => {
  const register = read("src/notifications/register.ts");
  assert.match(register, /no registrado\. Ejecuta/);
  assert.match(register, /registrado parcialmente/);
  assert.doesNotMatch(
    register,
    /not registered\.|partially registered|`registered:/,
  );
  const diagnostic = read("src/notifications/notifier-diagnostic.ts");
  assert.match(diagnostic, /"parcial"/);
  assert.match(diagnostic, /"ausente"/);
  const message = read(
    "src/notifications/hook-payload-notification-message.ts",
  );
  assert.match(message, /\?\? "desconocido"/);
  assert.doesNotMatch(message, /\?\? "unknown"/);
  const ctl = read("src/narrate-ctl.ts");
  assert.match(ctl, /row\("clave de Gemini:"/);
  assert.doesNotMatch(ctl, /gemini key:/);
  const worker = read("src/voice/narrate-worker.ts");
  assert.match(worker, /error del worker:/);
  assert.doesNotMatch(worker, /worker error:/);
});

function tsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return tsFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

test("ningún comentario remite a una spec o documento externo", () => {
  const files = [
    ...tsFiles(join(ROOT, "src")),
    ...tsFiles(join(ROOT, "plugins/evolutivex-agents/src/transcript")),
    ...tsFiles(join(ROOT, "tests")).filter((f) => f.endsWith(".spec.ts")),
  ];
  const forbidden = [
    /§\d/,
    /DOCTOR\.md/,
    /CONTRACT\.md/,
    /VOICE_CLONING\.md/,
    /\(ver\s/i,
  ];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const pattern of forbidden) {
      assert.doesNotMatch(
        text,
        pattern,
        `${file}: reapareció la remisión ${pattern}`,
      );
    }
  }
});

test("los mensajes de scripts y de CI están en español", () => {
  const preCommit = read(".githooks/pre-commit");
  assert.match(preCommit, /Compilando dist\//);
  assert.doesNotMatch(preCommit, /Building dist\/|Build failed/);
  const ci = read(".circleci/config.yml");
  const englishStep =
    /^\s*name:\s*(Install|Validate|Verify|Typecheck|Run|Set up|Format check)\b|\[STEP\] (Install|Validate|Verify|Typecheck|Run|Set up|Format check|Check)\b/m;
  assert.doesNotMatch(ci, englishStep);
});

test("la norma del repo y los títulos de la documentación están en español", () => {
  const agents = read("AGENTS.md");
  assert.match(agents, /## Table of Contents/);
  assert.match(agents, /\| LLM instruction artifacts:/);
  assert.match(agents, /self-contained/);
  assert.equal(read("CHANGELOG.md").split("\n")[0], "# Registro de cambios");
  assert.doesNotMatch(read("CHANGELOG.md"), /directorio de estado/);
  assert.match(read("docs/ROADMAP.md"), /^# Hoja de ruta/);
  assert.match(read("docs/RELEASING.md"), /^# Proceso de publicación/);
});
