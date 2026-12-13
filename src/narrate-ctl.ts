// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Superficie de control de la narración (para la skill y uso manual). Las
// preferencias se configuran en /config → evolutivex-agents.* y no se leen
// aquí: la herramienta Bash no recibe las variables de userConfig. La voz
// activa sale de `--voice` o, si no se indica, de la caché `active-voice` que
// escriben los hooks (o `default` sin caché). La voz propia del usuario vive
// siempre en el motor como `custom`, la opción de /config que la activa; su
// nombre propio es un nombre de presentación (`--display-name`). La API key se lee
// del entorno. No participa en el flujo de hooks.
//
// Uso: node "${CLAUDE_PLUGIN_ROOT}/dist/narrate-ctl.js" <comando> [args]
//   status                                  muestra el estado y la voz activa (sin revelar las claves)
//   teardown                                limpia la cola, detiene el worker, revoca el
//                                           branding de Windows y borra el state dir
//   say [--voice <nombre>] "<texto>"        narra un texto a demanda vía ai-voice-interconnector
//                                           (el texto puede empezar por guion; tras `--`, todo es texto)
//   presynth [--voice <nombre>] [--force]   pre-sintetiza los anuncios estáticos con la voz
//                                           (idempotente; --force reescribe)
//   voice list                              lista las voces y marca las de fábrica, custom y la activa
//   voice clone [--display-name "<nombre>"] <ruta.wav> [--force] [--denoise]
//   voice clone [--display-name "<nombre>"] --mic [--duration <segs>] [--force] [--denoise]
//                                           clona tu voz en `custom` y pre-sintetiza sus anuncios
//                                           (--force reemplaza la voz custom existente
//                                           y sus locuciones; el motor recibe --yes)
//   voice remove <nombre> --yes             borra una voz de usuario y sus locuciones
//
// Las operaciones `voice *` exigen la versión mínima del motor; `voice clone`,
// `voice remove` y `presynth` se excluyen entre sí con voice-operation.lock.
import { rmSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadConfig } from "./lib/config.js";
import {
  notificationLogPath,
  readWorkerPid,
  stateDir,
  voiceOperationLockPath,
} from "./lib/state-dir.js";
import { readOwnerPid } from "./lib/rename-claim.js";
import { isAlive, killProcessTree } from "./lib/process.js";
import { resolveCli, runCli } from "./voice/resolve-cli.js";
import { ANNOUNCEMENTS } from "./voice/message/static-announcements.js";
import { readActiveVoice } from "./voice/active-voice.js";
import { withVoiceOperationLock } from "./voice/operation-lock.js";
import {
  readCustomDisplayName,
  removeCustomDisplayName,
  writeCustomDisplayName,
} from "./voice/custom-display-name.js";
import {
  CUSTOM_VOICE,
  MIN_ENGINE_VERSION,
  isFactoryVoice,
  meetsMinVersion,
  normalizeDisplayName,
  parseVoiceList,
} from "./voice/voice.js";
import { normalizeVoiceName } from "./lib/voice-name.js";
import { diagnoseNotifier } from "./notifications/notifier-diagnostic.js";
import { uninstallAction } from "./notifications/register.js";
import { clearQueue, listPending } from "./voice/queue.js";
import {
  UNEXPECTED_RESPONSE_MESSAGE,
  engineFailure,
  engineJson,
  type EngineFailure,
  type EngineRun,
} from "./voice/voice-errors.js";

/** Voz resuelta para una operación y de dónde salió. */
interface ResolvedVoice {
  voice: string;
  source: "flag" | "cache" | "default";
}

const SOURCE_LABELS: Record<ResolvedVoice["source"], string> = {
  flag: "indicada",
  cache: "según el último evento",
  default: "sin datos de /config todavía",
};

/** `--voice`, luego la caché de los hooks y por último `default`. */
function resolveVoice(flag: string | undefined): ResolvedVoice {
  if (flag !== undefined)
    return { voice: normalizeVoiceName(flag), source: "flag" };
  return readActiveVoice();
}

/** Voz con el nombre de presentación de `custom`, si lo hay: `custom «Cristián»`. */
function voiceDisplayName(voice: string): string {
  const shown = voice === CUSTOM_VOICE ? readCustomDisplayName() : undefined;
  return shown ? `${voice} «${shown}»` : voice;
}

function describeVoice({ voice, source }: ResolvedVoice): string {
  return `${voiceDisplayName(voice)} (${SOURCE_LABELS[source]})`;
}

async function printStatus(): Promise<void> {
  const cfg = loadConfig();
  const notifier = await diagnoseNotifier();
  // Etiquetas alineadas a 18 columnas también con la más larga
  // (`notification log:`), para que todos los valores arranquen igual.
  const row = (label: string, value: string) => `${label.padEnd(18)}${value}`;
  // Estado de ejecución en solo lectura: la cola cuenta archivos presentes
  // (los inválidos los descarta el worker al reclamarlos) y «activo» exige
  // PID entero y proceso vivo, la misma semántica que los locks.
  const pending = listPending().length;
  const workerPid = readWorkerPid();
  const worker =
    Number.isInteger(workerPid) && isAlive(workerPid)
      ? `activo (pid ${workerPid})`
      : "sin worker";
  const operationOwner = readOwnerPid(voiceOperationLockPath());
  const operation =
    operationOwner !== undefined && isAlive(operationOwner)
      ? `en curso (pid ${operationOwner})`
      : "sin operación";
  const lines = [
    row("preferencias:", "/config → evolutivex-agents.*"),
    row("voz activa:", describeVoice(readActiveVoice())),
    row("clave de Gemini:", cfg.geminiApiKey ? "configurada" : "ausente"),
    row("state dir:", stateDir()),
    row(
      "cola pendiente:",
      pending === 1 ? "1 pendiente" : `${pending} pendientes`,
    ),
    row("worker:", worker),
    row("operación de voz:", operation),
    row(
      "notificador:",
      `${notifier.available ? "disponible" : "no disponible"} (${notifier.detail})`,
    ),
    row("notification log:", notificationLogPath()),
  ];
  console.log(lines.join("\n"));
}

/** CLI resuelto o undefined tras avisar por stderr. */
function requireCli(action: string): string | undefined {
  const cli = resolveCli();
  if (!cli)
    console.error(
      `ai-voice-interconnector no está en el PATH; no se puede ${action}.`,
    );
  return cli;
}

/**
 * Narra un texto con `speech say --voice <voz> --daemon --json`. El progreso
 * del motor (stderr) se ve en la terminal; su JSON (stdout) se captura para
 * traducir un fallo a un remedio con engineFailure, y en un éxito no se
 * imprime. Un hijo no iniciado o terminado por señal es un fallo.
 */
function say(text: string, voice: ResolvedVoice): number {
  const cli = requireCli("narrar");
  if (!cli) return 1;
  console.log(`voz: ${describeVoice(voice)}`);
  const args = ["speech", "say", "--text", text, "--voice", voice.voice];
  const res = runCli(cli, [...args, "--daemon", "--json"], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
    windowsHide: true,
  });
  const failure = engineFailure(res, voice.voice);
  return failure ? reportFailure(failure) : 0;
}

/**
 * Pre-sintetiza los anuncios del catálogo con la voz indicada, vía
 * `speech synthesize --voice <voz> --daemon --json`, bajo el bloqueo de
 * operaciones manuales. Idempotente por defecto: pasa `--skip-existing` al
 * motor para que conserve la locución existente sin sintetizar (exit 0,
 * status "skipped"). Con `force`, pasa `--force` al motor para sobrescribir
 * el WAV del label existente: el re-sync manual tras un cambio de frase o
 * un re-clonado. Requiere el daemon caliente (exit `5` si está caído) y el
 * modelo provisionado (exit `4`), salvo con `--skip-existing` que responde
 * aunque falten. `resynth` decide si un éxito se informa como «re-sintetizado»
 * (por defecto, con `force`); tras clonar una voz nueva es «pre-sintetizado».
 * Devuelve 1 si algún anuncio falla (cualquier código ≠ 0).
 */
function presynth(
  voice: ResolvedVoice,
  force: boolean,
  resynth = force,
): number {
  const cli = requireCli("pre-sintetizar");
  if (!cli) return 1;
  return withVoiceOperationLock(() => {
    console.log(`voz: ${describeVoice(voice)}`);
    let failed = false;
    for (const [eventKey, { text, label }] of Object.entries(ANNOUNCEMENTS)) {
      const args = ["speech", "synthesize", "--text", text, "--label", label];
      args.push("--voice", voice.voice);
      if (force) args.push("--force");
      else args.push("--skip-existing");
      args.push("--daemon", "--json");
      const res = runCli(cli, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
        windowsHide: true,
      });
      if (!reportPresynth(eventKey, label, voice.voice, res, resynth))
        failed = true;
    }
    return failed ? 1 : 0;
  });
}

/**
 * Informa el resultado de pre-sintetizar un anuncio. Devuelve false si falló.
 * Exit 0 con status "skipped" cuenta como «ya pre-sintetizado». Cualquier
 * otro código ≠ 0 es fallo.
 */
function reportPresynth(
  eventKey: string,
  label: string,
  voice: string,
  res: EngineRun,
  resynth: boolean,
): boolean {
  const failure = engineFailure(res, voice);
  if (!failure) {
    const status = engineJson(res.stdout)?.status;
    if (status === "skipped") {
      console.log(`${eventKey}: ya pre-sintetizado (${label})`);
    } else {
      console.log(
        `${eventKey}: ${resynth ? "re-sintetizado" : "pre-sintetizado"} (${label})`,
      );
    }
    return true;
  }
  const reason = engineJson(res.stdout)?.reason;
  const detail =
    res.status === null
      ? "no se pudo completar"
      : `exit ${res.status}${typeof reason === "string" ? `, ${reason}` : ""}`;
  console.error(
    `${eventKey}: fallo (${detail}) (${label}) — ${failure.message}`,
  );
  return false;
}

/** Informa un fallo del motor o del plugin y devuelve su exit. */
function reportFailure(failure: EngineFailure): number {
  console.error(failure.message);
  return failure.exitCode;
}

/**
 * ¿El motor instalado alcanza la versión mínima de la gestión de voces? Lo
 * comprueba con `version --json` (timeout de 5 s); una versión inferior o
 * ilegible se informa por stderr.
 */
function meetsEngineVersion(cli: string): boolean {
  const res = runCli(cli, ["version", "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5000,
    windowsHide: true,
  });
  const version = res.status === 0 ? engineJson(res.stdout)?.version : "";
  if (typeof version === "string" && meetsMinVersion(version)) return true;
  console.error(
    `La gestión de voces requiere AI Voice-InterConnector ${MIN_ENGINE_VERSION} o posterior.`,
  );
  return false;
}

/** CLI resuelto con la versión mínima de la gestión de voces, o undefined. */
function requireVoiceCli(action: string): string | undefined {
  const cli = requireCli(action);
  return cli && meetsEngineVersion(cli) ? cli : undefined;
}

/** `voice list`: imprime las voces y marca las de fábrica y la activa. */
function voiceList(): number {
  const cli = requireVoiceCli("listar las voces");
  if (!cli) return 1;
  const res = runCli(cli, ["voice", "list", "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  const failure = engineFailure(res);
  if (failure) return reportFailure(failure);
  const voices =
    typeof res.stdout === "string" ? parseVoiceList(res.stdout) : undefined;
  if (!voices)
    return reportFailure({ exitCode: 1, message: UNEXPECTED_RESPONSE_MESSAGE });
  const active = readActiveVoice();
  console.log(`voz activa: ${describeVoice(active)}`);
  for (const voice of voices) {
    const tags = [
      isFactoryVoice(voice) ? "fábrica" : "",
      voice === CUSTOM_VOICE ? "tu voz" : "",
      voice === active.voice ? "activa" : "",
    ].filter(Boolean);
    const name = voiceDisplayName(voice);
    console.log(`  ${name}${tags.length ? ` (${tags.join(", ")})` : ""}`);
  }
  if (!voices.includes(CUSTOM_VOICE))
    console.log(
      `  ${CUSTOM_VOICE} (sin clonar; clónala con /evolutivex-agents:voice clone)`,
    );
  if (!voices.includes(active.voice))
    console.log(
      `Aviso: la voz activa ${active.voice} no existe en el motor; la ` +
        "narración fallará hasta clonarla o elegir otra en /config → " +
        "evolutivex-agents.voice.",
    );
  return 0;
}

/** Petición de clonado ya parseada; la voz es siempre `custom`. */
interface CloneRequest {
  displayName?: string;
  wav?: string;
  mic: boolean;
  duration?: string;
  force: boolean;
  denoise: boolean;
}

/**
 * Parsea `voice clone`; exige exactamente una fuente, `--duration` solo con
 * `--mic` y, si se indica, un nombre de presentación válido.
 */
function parseClone(rest: string[]): CloneRequest | undefined {
  const parsed = parseOptions(rest, {
    "display-name": { type: "string" },
    mic: { type: "boolean" },
    duration: { type: "string" },
    force: { type: "boolean", short: "f" },
    denoise: { type: "boolean" },
  });
  if (!parsed) return undefined;
  const [wav, ...extra] = parsed.positionals;
  const mic = parsed.values.mic === true;
  const duration = parsed.values.duration as string | undefined;
  const rawDisplayName = parsed.values["display-name"] as string | undefined;
  const displayName =
    rawDisplayName === undefined
      ? undefined
      : normalizeDisplayName(rawDisplayName);
  if (extra.length > 0 || mic === (wav !== undefined)) return undefined;
  if (duration !== undefined && !mic) return undefined;
  if (rawDisplayName !== undefined && displayName === undefined)
    return undefined;
  return {
    displayName,
    wav,
    mic,
    duration,
    force: parsed.values.force === true,
    denoise: parsed.values.denoise === true,
  };
}

/**
 * Argumentos de `voice clone` del motor, siempre con `--daemon --json`. Con
 * `--force`, el motor borra también las locuciones de la voz sobrescrita y,
 * sin terminal, exige `--yes`: el comando `/evolutivex-agents:voice` ya
 * confirmó el reemplazo con el usuario, así que se pasa siempre junto a
 * `--force`.
 */
function cloneArgs(req: CloneRequest): string[] {
  const args = ["voice", "clone", "--name", CUSTOM_VOICE];
  if (req.wav !== undefined) args.push("--speech-reference", req.wav);
  else args.push("--mic");
  if (req.duration !== undefined) args.push("--duration", req.duration);
  if (req.force) args.push("--force", "--yes");
  if (req.denoise) args.push("--denoise");
  args.push("--daemon", "--json");
  return args;
}

/**
 * `voice clone`: clona la voz del usuario en `custom`. Rechaza el
 * push-to-talk sin terminal antes de invocar al motor; luego, con la versión
 * mínima y el bloqueo, clona y pre-sintetiza los anuncios con la voz nueva.
 */
function voiceClone(rest: string[]): number {
  const req = parseClone(rest);
  if (!req) {
    console.error(
      'Uso: voice clone [--display-name "<nombre>"] (<ruta.wav> | --mic [--duration <segs>]) [--force] [--denoise]',
    );
    console.error(
      "El nombre de presentación tiene de 1 a 64 caracteres, sin saltos de línea.",
    );
    return 2;
  }
  if (req.mic && req.duration === undefined && !process.stdin.isTTY) {
    console.error(
      "Usa `--duration <segs>` (se sugieren 10) o ejecuta el comando en tu terminal para el push-to-talk.",
    );
    return 2;
  }
  const cli = requireVoiceCli("clonar la voz");
  if (!cli) return 1;
  return withVoiceOperationLock(() => runClone(cli, req));
}

/**
 * Clona con stdin y stderr heredados (push-to-talk y progreso) y stdout
 * capturado para el JSON, guarda el nombre de presentación (o borra el
 * anterior, que
 * describía la voz reemplazada) y termina con `presynth --voice custom
 * --force` dentro del mismo bloqueo. Solo con los seis anuncios
 * pre-sintetizados indica el valor de /config.
 */
function runClone(cli: string, req: CloneRequest): number {
  const res = runCli(cli, cloneArgs(req), {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
    windowsHide: true,
  });
  const failure = engineFailure(res);
  if (failure) return reportFailure(failure);
  const payload = engineJson(res.stdout);
  if (!payload)
    return reportFailure({ exitCode: 1, message: UNEXPECTED_RESPONSE_MESSAGE });
  if (req.displayName) writeCustomDisplayName(req.displayName);
  else removeCustomDisplayName();
  const name = voiceDisplayName(CUSTOM_VOICE);
  // Al re-clonar, el motor borra las locuciones grabadas con la voz anterior.
  const removed = payload.removed_speech;
  if (Array.isArray(removed) && removed.length > 0)
    console.log(`Locuciones anteriores borradas: ${removed.join(", ")}.`);
  console.log(`Voz ${name} clonada; pre-sintetizando sus anuncios…`);
  if (presynth({ voice: CUSTOM_VOICE, source: "flag" }, true, false) !== 0) {
    console.error(
      `La huella de la voz ${name} ya cambió, pero la pre-síntesis falló; ` +
        `reintenta con: narrate-ctl presynth --voice ${CUSTOM_VOICE} --force`,
    );
    return 1;
  }
  console.log(
    `Voz ${name} lista. Para usarla, elige ${CUSTOM_VOICE} en /config → evolutivex-agents.voice`,
  );
  return 0;
}

/**
 * `voice remove <nombre> --yes`: sin `--yes` sale con 2 sin invocar al motor;
 * con la versión mínima y el bloqueo, borra la voz y sus locuciones. El motor
 * protege las voces de fábrica.
 */
function voiceRemove(rest: string[]): number {
  const parsed = parseOptions(rest, { yes: { type: "boolean" } });
  const name = normalizeVoiceName(parsed?.positionals[0] ?? "");
  if (!parsed || parsed.positionals.length !== 1 || !name) {
    console.error("Uso: voice remove <nombre> --yes");
    return 2;
  }
  if (parsed.values.yes !== true) {
    console.error("Confirma el borrado con `--yes`.");
    return 2;
  }
  const cli = requireVoiceCli("borrar la voz");
  if (!cli) return 1;
  return withVoiceOperationLock(() => runRemove(cli, name));
}

/** Borra la voz, informa sus locuciones y advierte si es la voz activa. */
function runRemove(cli: string, name: string): number {
  const res = runCli(
    cli,
    ["voice", "remove", "--name", name, "--yes", "--json"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      windowsHide: true,
    },
  );
  const failure = engineFailure(res);
  if (failure) return reportFailure(failure);
  const removed = engineJson(res.stdout)?.removed_speech;
  if (!Array.isArray(removed))
    return reportFailure({ exitCode: 1, message: UNEXPECTED_RESPONSE_MESSAGE });
  const shown = voiceDisplayName(name);
  if (name === CUSTOM_VOICE) removeCustomDisplayName();
  console.log(
    `Voz ${shown} borrada; locuciones borradas: ${removed.length > 0 ? removed.join(", ") : "ninguna"}.`,
  );
  const active = readActiveVoice();
  if (active.source === "cache" && active.voice === name)
    console.log(
      `Aviso: ${name} es la voz activa según el último evento; la narración ` +
        "fallará hasta elegir otra en /config → evolutivex-agents.voice.",
    );
  return 0;
}

/** Familia `voice`: list, clone y remove. */
function runVoice([sub, ...rest]: string[]): number {
  switch (sub) {
    case "list":
      if (rest.length === 0) return voiceList();
      break;
    case "clone":
      return voiceClone(rest);
    case "remove":
      return voiceRemove(rest);
  }
  console.error(
    'Uso: voice list | voice clone [--display-name "<nombre>"] (<ruta.wav> | --mic [--duration <segs>]) [--force] [--denoise] | voice remove <voz> --yes',
  );
  return 2;
}

/** Parseo estricto de opciones; undefined si son inválidas. */
function parseOptions(
  rest: string[],
  options: NonNullable<Parameters<typeof parseArgs>[0]>["options"],
):
  | {
      values: Record<string, string | boolean | undefined>;
      positionals: string[];
    }
  | undefined {
  try {
    const { values, positionals } = parseArgs({
      args: rest,
      options,
      allowPositionals: true,
      strict: true,
    });
    return {
      values: values as Record<string, string | boolean | undefined>,
      positionals,
    };
  } catch {
    return undefined;
  }
}

/**
 * Separa `--voice <nombre>` (o `--voice=<nombre>`) del texto de `say`. El
 * resto de los argumentos es texto aunque empiece por guion (p. ej.
 * «-5 grados»); tras `--`, todo es texto. undefined si `--voice` no trae valor.
 */
function parseSayArgs(
  rest: string[],
): { text: string; voiceFlag?: string } | undefined {
  const words: string[] = [];
  let voiceFlag: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--") {
      words.push(...rest.slice(i + 1));
      break;
    }
    if (arg === "--voice") {
      if (i + 1 >= rest.length) return undefined;
      voiceFlag = rest[++i];
    } else if (arg.startsWith("--voice=")) {
      voiceFlag = arg.slice("--voice=".length);
    } else {
      words.push(arg);
    }
  }
  return { text: words.join(" ").trim(), voiceFlag };
}

function runSay(rest: string[]): number {
  const parsed = parseSayArgs(rest);
  const voice = resolveVoice(parsed?.voiceFlag);
  if (!parsed?.text || !voice.voice) {
    console.error('Uso: say [--voice <nombre>] "<texto>"');
    return 2;
  }
  return say(parsed.text, voice);
}

function runPresynth(rest: string[]): number {
  const parsed = parseOptions(rest, {
    voice: { type: "string" },
    force: { type: "boolean", short: "f" },
  });
  const voice = resolveVoice(parsed?.values.voice as string | undefined);
  if (!parsed || parsed.positionals.length > 0 || !voice.voice) {
    console.error("Uso: presynth [--voice <nombre>] [--force]");
    return 2;
  }
  return presynth(voice, parsed.values.force === true);
}

/**
 * Limpieza completa previa a desinstalar el plugin: vacía la cola pendiente,
 * detiene al worker si sigue vivo (para que ningún proceso en vuelo vuelva a
 * escribir en el state dir), revoca el registro AUMID de Windows y borra el
 * state dir. Idempotente; nunca toca el daemon ni los datos del motor.
 */
async function runTeardown(rest: string[]): Promise<number> {
  if (rest.length > 0) {
    console.error("Uso: teardown");
    return 2;
  }
  clearQueue();
  console.log("cola de narración vaciada");

  const owner = readWorkerPid();
  if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) {
    killProcessTree(owner);
    console.log(`worker detenido (pid ${owner})`);
  }

  let exitCode = 0;
  if (process.platform === "win32") {
    exitCode = await uninstallAction();
  }

  try {
    rmSync(stateDir(), { recursive: true, force: true });
    console.log(`state dir eliminado: ${stateDir()}`);
  } catch (err) {
    console.error(
      `No se pudo eliminar el state dir: ${(err as Error).message}`,
    );
    exitCode = exitCode === 0 ? 1 : exitCode;
  }
  return exitCode;
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "status":
    case undefined:
      await printStatus();
      return 0;
    case "say":
      return runSay(rest);
    case "presynth":
      return runPresynth(rest);
    case "teardown":
      return runTeardown(rest);
    case "voice":
      return runVoice(rest);
    default:
      console.error(`Comando desconocido: ${cmd}`);
      return 2;
  }
}

// Nunca un stack trace: un error inesperado sale con 1 y un mensaje genérico.
let exitCode: number;
try {
  exitCode = await main();
} catch {
  console.error("No se pudo completar la operación.");
  exitCode = 1;
}
process.exit(exitCode);
