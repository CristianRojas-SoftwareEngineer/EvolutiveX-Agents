// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Copyright (c) 2026 Cristián Rojas Arredondo.
// SPDX-License-Identifier: MPL-2.0

// Suite completa del canal de notificaciones de escritorio del plugin:
// adaptador toastify, catálogo de perfiles, sonidos por SO, rutas de
// imágenes, formatters de payload, CLI, MS-SHLLINK (.lnk), registro Windows,
// helper de registro AUMID e independencia entre canales de voz y escritorio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  ToastifyNotificationAdapter,
  toastifySoundName,
  type ToastifyExecutor,
} from "../src/notifications/toastify-notification-adapter.js";
import {
  resolveToastifyBinary,
  toastifyBinaryRelPath,
} from "../src/notifications/toastify-binary.js";
import {
  EVENT_NOTIFICATION_PROFILES,
  NOTIFICATION_BRAND_TITLE,
  NOTIFICATION_EVENT_KEYS,
  getProfileForEvent,
} from "../src/notifications/event-notification-profile.js";
import { resolveNotificationSound } from "../src/notifications/resolve-notification-sound.js";
import {
  eventIconsDirProvider,
  resolveEventImagePath,
  resolvePluginRoot,
} from "../src/notifications/event-image-paths.js";
import {
  formatPermissionRequestMessage,
  formatPreToolUseAskMessage,
  formatStopFailureMessage,
  formatStopMessage,
  formatTaskInProgressMessage,
  formatUserPromptSubmitMessage,
  repairMojibake,
  resolveHookNotificationMessage,
} from "../src/notifications/hook-payload-notification-message.js";
import {
  DEFAULT_APP_ID,
  buildNotificationPayload,
  globalFallbackIconProvider,
  normalizeStdinJsonText,
  resolveBranding,
  resolveEventKey,
  resolveEventSound,
  resolveNotificationMessage,
  resolveNotificationTitle,
  type CliOptions,
} from "../src/notifications/notification-payload.js";
import {
  parseIconLocation,
  patchIconLocation,
} from "../src/notifications/lnk-format.js";
import {
  deleteRegistry,
  readRegistry,
  regExecProvider,
  writeRegistry,
} from "../src/notifications/registry.js";
import {
  AUMID,
  DISPLAY_NAME,
  dispatch,
  getBrandingSnoreToastPath,
  getIconIcoPath,
  getIconPngPath,
  getSourceIconIcoPath,
  getSourceIconPngPath,
  getLnkPath,
  installAction,
  registryProvider,
  snoreToastProvider,
  statusAction,
  uninstallAction,
  readRegistrationState,
  ensureRegistered,
} from "../src/notifications/register.js";
import { brandingDir } from "../src/lib/state-dir.js";
import { DetachedNotificationDispatcher } from "../src/notifications/dispatcher.js";
import { parseDeliveryRequest } from "../src/notifications/delivery.js";
import {
  notificationEventKey,
  runNotificationHookFromRaw,
} from "../src/notifications/notification-hook.js";
import { isolateStateDir, makeTempDir, removeDir, withEnv } from "./helpers.js";

const baseCliOptions: CliOptions = {
  eventType: "Stop",
  message: "Test",
  title: undefined,
  sound: false,
  silent: false,
  stdinJson: false,
  appId: undefined,
  icon: undefined,
};

// --- ToastifyNotificationAdapter ---

interface ToastifyCall {
  binary: string;
  args: string[];
  stdin: string;
}

function toastifyHarness(
  overrides: Partial<
    ConstructorParameters<typeof ToastifyNotificationAdapter>[0]
  > = {},
) {
  const calls: ToastifyCall[] = [];
  const executor: ToastifyExecutor = async (binary, args, stdinText) => {
    calls.push({ binary, args, stdin: stdinText });
  };
  const adapter = new ToastifyNotificationAdapter({
    executor,
    binaryPath: "/fake/toastify",
    platform: "win32",
    arch: "x64",
    readRegistrationState: async () => ({ status: "registered" }),
    ...overrides,
  });
  return { calls, adapter };
}

test("ToastifyNotificationAdapter: cuerpo por stdin, título posicional y appId solo con registro al día", async () => {
  const { calls, adapter } = toastifyHarness();

  await adapter.notify({ title: "Hola", message: "Mundo" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.binary, "/fake/toastify");
  assert.equal(calls[0]!.stdin, "Mundo");
  assert.deepEqual(calls[0]!.args.slice(-2), ["Hola", "-"]);
  assert.ok(!calls[0]!.args.includes("--app-id"));
  assert.ok(!calls[0]!.args.includes("--sound-name"));

  await adapter.notify({
    title: "Hola",
    message: "Mundo",
    sound: "Notification.SMS",
    appId: "EvolutiveX.Agents",
    icon: "/ruta/icon.png",
  });
  const args = calls[1]!.args;
  assert.equal(args[args.indexOf("--app-id") + 1], "EvolutiveX.Agents");
  // En Windows la imagen viaja con --image; el binario vendorizado la emite
  // como icono pequeño (appLogoOverride) por el parche local de notify-rust.
  assert.equal(args[args.indexOf("--image") + 1], "/ruta/icon.png");
  assert.equal(args[args.indexOf("--sound-name") + 1], "SMS");

  const linux = toastifyHarness({ platform: "linux" });
  await linux.adapter.notify({
    title: "Hola",
    message: "Mundo",
    icon: "/ruta/icon.png",
  });
  const linuxArgs = linux.calls[0]!.args;
  assert.equal(linuxArgs[linuxArgs.indexOf("--icon") + 1], "/ruta/icon.png");

  await adapter.notify({
    title: "Hola",
    message: "Mundo",
    sound: true,
    silent: true,
  });
  assert.ok(!calls[2]!.args.includes("--sound-name"));
});

test("ToastifyNotificationAdapter en Windows: sin registro al día omite --app-id para no perder el toast en silencio", async () => {
  const { calls, adapter } = toastifyHarness({
    readRegistrationState: async () => ({ status: "partial" }),
  });
  await adapter.notify({
    title: "Hola",
    message: "Mundo",
    appId: "EvolutiveX.Agents",
  });
  assert.ok(!calls[0]!.args.includes("--app-id"));

  // Con la clave válida aunque el acceso directo no esté al día, sí se pasa.
  const keyOk = toastifyHarness({
    readRegistrationState: async () => ({
      status: "partial",
      registryOk: true,
    }),
  });
  await keyOk.adapter.notify({
    title: "Hola",
    message: "Mundo",
    appId: "EvolutiveX.Agents",
  });
  assert.ok(keyOk.calls[0]!.args.includes("--app-id"));

  // Y si la lectura del registro falló, también: puede existir y haber
  // fallado solo la lectura en este proceso.
  const unreadable = toastifyHarness({
    readRegistrationState: async () => ({
      status: "partial",
      registryReadError: "spawn ENOENT",
    }),
  });
  await unreadable.adapter.notify({
    title: "Hola",
    message: "Mundo",
    appId: "EvolutiveX.Agents",
  });
  assert.ok(unreadable.calls[0]!.args.includes("--app-id"));
});

test("ToastifyNotificationAdapter: los errores ajenos colapsan a código cerrado sin el texto del backend", async () => {
  const secret = "extracto sensible CANARY_BODY_9b21";
  const failing = new ToastifyNotificationAdapter({
    executor: async () => {
      throw new Error(`backend roto: ${secret}`);
    },
    binaryPath: "/fake/toastify",
    platform: "linux",
    arch: "x64",
  });
  await assert.rejects(
    () => failing.notify({ title: "x", message: "y" }),
    (err: Error) => {
      assert.equal(err.message, "backend_failed");
      assert.doesNotMatch(err.message, /CANARY/);
      return true;
    },
  );

  const coded = new ToastifyNotificationAdapter({
    executor: async () => {
      throw new Error("notifier_unavailable");
    },
    binaryPath: "/fake/toastify",
    platform: "linux",
    arch: "x64",
  });
  await assert.rejects(
    () => coded.notify({ title: "x", message: "y" }),
    /notifier_unavailable/,
  );
});

test("ToastifyNotificationAdapter: sin binario para la plataforma rechaza notifier_unavailable", async () => {
  const adapter = new ToastifyNotificationAdapter({
    executor: async () => {},
    platform: "win32",
    arch: "ia32",
  });
  await assert.rejects(
    () => adapter.notify({ title: "x", message: "y" }),
    /notifier_unavailable/,
  );
});

test("toastifySoundName: traduce tokens WinRT y respeta el silencio", () => {
  assert.equal(
    toastifySoundName(
      { title: "t", message: "m", sound: "Notification.Looping.Alarm7" },
      "win32",
    ),
    "Alarm7",
  );
  assert.equal(
    toastifySoundName(
      { title: "t", message: "m", sound: "Notification.Desconocido" },
      "win32",
    ),
    "Default",
  );
  assert.equal(
    toastifySoundName({ title: "t", message: "m", sound: true }, "win32"),
    "Default",
  );
  assert.equal(
    toastifySoundName({ title: "t", message: "m", sound: true }, "linux"),
    undefined,
  );
  assert.equal(
    toastifySoundName({ title: "t", message: "m", sound: "Ping" }, "darwin"),
    "Ping",
  );
  assert.equal(
    toastifySoundName(
      { title: "t", message: "m", sound: "SMS", silent: true },
      "win32",
    ),
    undefined,
  );
});

test("vendor/toastify: el binario del host existe, está en el manifiesto y responde --version", () => {
  const rel = toastifyBinaryRelPath(process.platform, process.arch);
  assert.ok(
    rel,
    `sin binario vendorizado para ${process.platform}/${process.arch}`,
  );
  const binary = resolveToastifyBinary(resolvePluginRoot());
  assert.ok(binary && existsSync(binary), `falta el binario ${rel}`);
  const manifest = readFileSync(
    join(resolvePluginRoot(), "vendor", "SHA256SUMS"),
    "utf8",
  );
  assert.ok(manifest.includes(`  ${rel}`), `el manifiesto no lista ${rel}`);
  const res = spawnSync(binary, ["--version"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(res.status, 0, String(res.stderr ?? ""));
  assert.match(res.stdout, /toastify/);
});

// --- Catálogo de perfiles, sonidos e imágenes ---

test("event-notification-profile y assets: 12 eventos con imágenes existentes en el plugin", () => {
  assert.equal(NOTIFICATION_BRAND_TITLE, "EvolutiveX Agents");
  assert.equal(NOTIFICATION_EVENT_KEYS.length, 12);
  for (const key of NOTIFICATION_EVENT_KEYS) {
    const profile = getProfileForEvent(key);
    assert.ok(profile, `Falta perfil para ${key}`);
    assert.equal(EVENT_NOTIFICATION_PROFILES[key]?.sound.linux, true);
    const imgPath = resolveEventImagePath(profile.image);
    assert.ok(imgPath && existsSync(imgPath), `Falta imagen para ${key}`);
  }
  assert.ok(existsSync(getSourceIconIcoPath()));
  assert.ok(existsSync(getSourceIconPngPath()));
  assert.equal(getProfileForEvent("PostToolUse"), undefined);
});

test("resolveNotificationSound: traduce tokens por plataforma", () => {
  assert.equal(
    resolveNotificationSound(getProfileForEvent("StopFailure")?.sound, "win32"),
    "Alarm7",
  );
  assert.equal(
    resolveNotificationSound(getProfileForEvent("PreToolUse")?.sound, "win32"),
    "SMS",
  );
  assert.equal(
    resolveNotificationSound(
      getProfileForEvent("SubagentStart")?.sound,
      "darwin",
    ),
    "Ping",
  );
  assert.equal(
    resolveNotificationSound(
      getProfileForEvent("PermissionRequest")?.sound,
      "linux",
    ),
    true,
  );
  assert.equal(resolveNotificationSound(undefined, "win32"), false);
});

test("resolveEventImagePath: respeta eventIconsDirProvider y devuelve undefined si falta", () => {
  const tmp = makeTempDir("event-img-");
  const prev = eventIconsDirProvider.get;
  try {
    const p = join(tmp, "stop.png");
    writeFileSync(p, "data");
    eventIconsDirProvider.get = () => tmp;
    assert.equal(resolveEventImagePath("stop.png"), p);
    assert.equal(resolveEventImagePath("missing.png"), undefined);
  } finally {
    eventIconsDirProvider.get = prev;
    removeDir(tmp);
  }
});

// --- Formatters de payload y mojibake ---

test("hook-payload-notification-message: formatea eventos, repara mojibake y trunca", () => {
  assert.match(
    formatStopFailureMessage({
      error: "rate_limit",
      last_assistant_message: "Voy a ejecutar los tests",
    }),
    /Límite de tasa \(API\)[\s\S]*Voy a ejecutar los tests/,
  );
  assert.match(
    formatStopFailureMessage({ error: "custom_code" }),
    /custom_code/,
  );
  assert.match(formatStopFailureMessage({}), /Error de API \(desconocido\)/);
  assert.equal(
    formatPermissionRequestMessage({
      tool_name: "Bash",
      tool_input: { command: "npm test" },
    }),
    "Permiso para: Bash\nnpm test",
  );
  assert.equal(
    formatPermissionRequestMessage({ tool_name: "Read" }),
    "Permiso para: Read",
  );
  assert.match(
    formatPreToolUseAskMessage({
      tool_input: {
        questions: [{ question: "¿Usamos Redis?" }, { header: "Otro" }],
      },
    }) ?? "",
    /2 preguntas pendientes\n¿Usamos Redis\?/,
  );
  assert.equal(formatPreToolUseAskMessage({ tool_input: {} }), null);
  assert.equal(
    formatUserPromptSubmitMessage({
      prompt: "Prueba: sesión, configuración, acción, niño",
    }),
    "Prueba: sesión, configuración, acción, niño",
  );
  assert.equal(formatUserPromptSubmitMessage({}), null);
  assert.equal(
    formatStopMessage({ last_assistant_message: "Listo el refactor" }),
    "Listo el refactor",
  );
  assert.equal(formatStopMessage({}), null);
  assert.equal(resolveHookNotificationMessage("SessionStart", {}), null);
  assert.equal(repairMojibake("Hola, Â¿quÃ© hace?"), "Hola, ¿qué hace?");
  // Mezcla con Unicode fuera de Latin-1: no se recodifica (corrompería el emoji).
  assert.equal(repairMojibake("Ã© 😀"), "Ã© 😀");
  assert.equal(
    resolveHookNotificationMessage("UserPromptSubmit", {
      prompt: "Hola, Â¿quÃ© hace?",
    }),
    "Hola, ¿qué hace?",
  );
  assert.equal(
    resolveHookNotificationMessage("TaskInProgress", {
      tool_input: { subject: "ConfiguraciÃ³n regional", status: "in_progress" },
    }),
    "Tarea iniciada: Configuración regional",
  );
  assert.equal(
    resolveHookNotificationMessage("TaskCreated", {
      task_subject: "Ejecutar pruebas",
    }),
    "Tarea creada: Ejecutar pruebas",
  );
  assert.equal(
    resolveHookNotificationMessage("TaskCompleted", {
      task_subject: "Ejecutar pruebas",
    }),
    "Tarea completada: Ejecutar pruebas",
  );
  const longMsg = formatTaskInProgressMessage({
    tool_input: { subject: "A".repeat(200) },
  });
  assert.ok(longMsg && longMsg.endsWith("…"));
});

// --- CLI de notificaciones ---

test("CLI: branding EvolutiveX.Agents, precedencias, overrides y degradación de icono", () => {
  assert.deepEqual(
    JSON.parse(normalizeStdinJsonText('\uFEFF{"hook_event_name":"Stop"}\n')),
    { hook_event_name: "Stop" },
  );
  const branding = resolveBranding(baseCliOptions, "Stop");
  assert.equal(branding.appId, DEFAULT_APP_ID);
  assert.match(branding.icon ?? "", /stop\.png$/);

  assert.equal(
    resolveBranding({ ...baseCliOptions, appId: "Custom.Id" }).appId,
    "Custom.Id",
  );
  assert.equal(
    resolveBranding({ ...baseCliOptions, icon: "/tmp/custom.png" }).icon,
    "/tmp/custom.png",
  );
  assert.equal(
    resolveEventSound(
      { ...baseCliOptions, silent: true },
      "StopFailure",
      "win32",
    ),
    false,
  );
  assert.equal(
    resolveEventSound(
      { ...baseCliOptions, sound: true },
      "StopFailure",
      "win32",
    ),
    true,
  );
  assert.equal(
    resolveEventKey(
      { ...baseCliOptions, eventType: "Stop" },
      { hook_event_name: "Other" },
    ),
    "Stop",
  );
  assert.equal(
    resolveNotificationTitle(baseCliOptions, undefined),
    NOTIFICATION_BRAND_TITLE,
  );
  assert.equal(
    resolveNotificationTitle({ ...baseCliOptions, title: "Custom" }, "Stop"),
    "Custom",
  );
  assert.equal(
    resolveNotificationMessage(
      { ...baseCliOptions, stdinJson: true, message: "Override" },
      "StopFailure",
      { error: "rate_limit" },
    ),
    "Override",
  );

  const errNoEvent = buildNotificationPayload({
    ...baseCliOptions,
    eventType: undefined,
  });
  assert.ok("error" in errNoEvent);

  const errNoStdin = buildNotificationPayload({
    ...baseCliOptions,
    stdinJson: true,
    eventType: undefined,
    message: undefined,
  });
  assert.ok("error" in errNoStdin);

  // Degradación cuando ni la imagen del evento ni el fallback global existen
  const prevEvents = eventIconsDirProvider.get;
  const prevGlobal = globalFallbackIconProvider.get;
  try {
    eventIconsDirProvider.get = () => "/no/existe/events";
    globalFallbackIconProvider.get = () => "/no/existe/ai-assistant.png";
    const built = buildNotificationPayload(baseCliOptions, undefined, "win32");
    assert.ok(!("error" in built));
    assert.equal(built.appId, "EvolutiveX.Agents");
    assert.equal(built.icon, undefined);
  } finally {
    eventIconsDirProvider.get = prevEvents;
    globalFallbackIconProvider.get = prevGlobal;
  }
});

// --- Formato MS-SHLLINK (.lnk) ---

/**
 * Construye un buffer `.lnk` Unicode sintético mínimo (76 bytes de cabecera +
 * `IconLocation` opcional + terminador de 4 bytes) para ejercitar `parseIconLocation`
 * y `patchIconLocation` sin depender de ejecutables de Windows.
 */
function buildTestLnkBytes(iconLocation?: string): Buffer {
  const header = Buffer.alloc(0x4c);
  header.writeUInt32LE(0x4c, 0x00);
  Buffer.from([
    0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x46,
  ]).copy(header, 0x04);
  // IsUnicode (0x80) y opcionalmente HasIconLocation (0x40)
  header.writeUInt32LE(iconLocation ? 0x80 | 0x40 : 0x80, 0x14);
  const terminator = Buffer.from([0, 0, 0, 0]);
  const base = Buffer.concat([header, terminator]);
  return iconLocation ? patchIconLocation(base, iconLocation) : base;
}

test("lnk-format: inserción, reemplazo y lectura de IconLocation", () => {
  const withoutIcon = buildTestLnkBytes();
  assert.equal(withoutIcon.readUInt32LE(0), 0x4c);
  assert.equal(parseIconLocation(withoutIcon), undefined);

  const inserted = patchIconLocation(
    withoutIcon,
    "C:\\repo\\assets\\notifications\\ai-assistant.ico,0",
  );
  assert.equal(
    parseIconLocation(inserted),
    "C:\\repo\\assets\\notifications\\ai-assistant.ico,0",
  );

  const replaced = patchIconLocation(inserted, "C:\\nuevo\\ai-assistant.ico,1");
  assert.equal(parseIconLocation(replaced), "C:\\nuevo\\ai-assistant.ico,1");
  assert.equal(parseIconLocation(Buffer.alloc(20)), undefined);

  // MS-SHLLINK: el conteo excluye el terminador NUL (sin él, la cadena se
  // truncaría en el lector; con él, el escritor viola la especificación).
  const icon = "C:\\repo\\assets\\notifications\\ai-assistant.ico,0";
  assert.equal(
    inserted.readUInt16LE(0x4c),
    icon.length,
    "el conteo de la cadena insertada es la longitud exacta, sin NUL",
  );
  // Fixture conforme construido a mano (como uno creado por Windows):
  // conteo exacto, sin terminador dentro del conteo.
  const header = Buffer.alloc(0x4c);
  header.writeUInt32LE(0x4c, 0x00);
  Buffer.from([
    0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x46,
  ]).copy(header, 0x04);
  header.writeUInt32LE(0x80 | 0x40, 0x14);
  const countBuf = Buffer.alloc(2);
  countBuf.writeUInt16LE(icon.length, 0);
  const conforming = Buffer.concat([
    header,
    countBuf,
    Buffer.from(icon, "utf16le"),
    Buffer.from([0, 0, 0, 0]),
  ]);
  assert.equal(parseIconLocation(conforming), icon);
});

// --- Registro Windows y helper register.ts (con proveedores simulados) ---

test("registry: readRegistry, writeRegistry y deleteRegistry usan reg.exe", async () => {
  const prevExec = regExecProvider.execFile;
  const calls: Array<{ cmd: string; args: string[] }> = [];
  try {
    regExecProvider.execFile = (cmd, args, _opts, cb) => {
      calls.push({ cmd, args });
      if (args[0] === "query") {
        cb(
          null,
          [
            `HKEY_CURRENT_USER\\Software\\Classes\\AppUserModelId\\${AUMID}`,
            `    DisplayName    REG_SZ    ${DISPLAY_NAME}`,
            "    Icon           REG_EXPAND_SZ    C:\\icon.ico",
            "    IconUri        REG_SZ    C:\\icon.png",
            "    ShortcutEngine REG_SZ    snoretoast",
            "",
          ].join("\r\n"),
          "",
        );
        return;
      }
      cb(null, "", "");
    };

    const state = await readRegistry(AUMID);
    assert.equal(state.exists, true);
    assert.equal(state.displayName, DISPLAY_NAME);
    assert.equal(state.shortcutEngine, "snoretoast");

    await writeRegistry(AUMID, DISPLAY_NAME, "C:\\icon.ico", "C:\\icon.png");
    await deleteRegistry(AUMID);
    assert.equal(calls.length, 8);

    regExecProvider.execFile = (_cmd, _args, _opts, cb) => {
      cb(Object.assign(new Error("not found"), { code: 1 }), "", "");
    };
    assert.deepEqual(await readRegistry(AUMID), { exists: false });
    await assert.doesNotReject(() => deleteRegistry(AUMID));
  } finally {
    regExecProvider.execFile = prevExec;
  }
});

test("register: installAction, statusAction, uninstallAction y dispatch multiplataforma", async () => {
  const tmpAppData = makeTempDir("register-test-");
  const state = isolateStateDir();
  const prevAppData = process.env.APPDATA;
  const prevReg = { ...registryProvider };
  const prevSnore = { ...snoreToastProvider };
  try {
    process.env.APPDATA = tmpAppData;
    const lnkPath = getLnkPath();
    mkdirSync(dirname(lnkPath), { recursive: true });
    const fakeSnore = join(tmpAppData, "snoretoast-x64.exe");
    writeFileSync(fakeSnore, "fake");

    let regWrites = 0;
    let snoreInstalls = 0;
    registryProvider.readRegistry = async () => ({ exists: false });
    registryProvider.writeRegistry = async () => {
      regWrites++;
    };
    registryProvider.deleteRegistry = async () => {};
    snoreToastProvider.getSnoreToastPath = () => fakeSnore;
    snoreToastProvider.installSnoreToastShortcut = async (
      _name,
      _target,
      _aumid,
      dest,
      iconLoc,
    ) => {
      snoreInstalls++;
      writeFileSync(dest, buildTestLnkBytes(iconLoc));
    };

    assert.equal(await installAction(), 0);
    assert.equal(regWrites, 1);
    assert.equal(snoreInstalls, 1);
    assert.equal(existsSync(lnkPath), true);
    // Los activos registrados son las copias estables en branding/, no el paquete.
    assert.equal(existsSync(getIconIcoPath()), true);
    assert.equal(existsSync(getIconPngPath()), true);
    assert.equal(existsSync(getBrandingSnoreToastPath()), true);

    // Ahora simulamos estado ya registrado: debe ser idempotente
    registryProvider.readRegistry = async () => ({
      exists: true,
      displayName: DISPLAY_NAME,
      icon: getIconIcoPath(),
      iconUri: getIconPngPath(),
      shortcutEngine: "snoretoast",
    });
    assert.equal(await installAction(), 0);
    assert.equal(regWrites, 1);
    assert.equal(snoreInstalls, 1);
    assert.equal(await statusAction(), 0);

    // readRegistrationState: registered / partial / absent.
    assert.equal((await readRegistrationState()).status, "registered");
    registryProvider.readRegistry = async () => ({
      exists: true,
      displayName: DISPLAY_NAME,
      icon: "C:\\otra\\ai-assistant.ico",
      iconUri: getIconPngPath(),
      shortcutEngine: "snoretoast",
    });
    const partial = await readRegistrationState();
    assert.equal(partial.status, "partial");
    assert.equal(partial.registryOk, false);
    assert.equal(partial.lnkExists, true);
    // ensureRegistered repara solo el registro y es idempotente tras repararlo.
    const writesBefore = regWrites;
    assert.deepEqual(await ensureRegistered(), { ok: true, changed: true });
    assert.equal(regWrites, writesBefore + 1);
    registryProvider.readRegistry = async () => ({ exists: false });
    rmSync(lnkPath);
    const absent = await readRegistrationState();
    assert.equal(absent.status, "absent");
    assert.equal(absent.lnkExists, false);

    assert.equal(await uninstallAction(), 0);
    assert.equal(existsSync(lnkPath), false);
    assert.equal(existsSync(brandingDir()), false);
    assert.equal(await dispatch({ install: true }, "linux"), 0);
  } finally {
    if (prevAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = prevAppData;
    Object.assign(registryProvider, prevReg);
    Object.assign(snoreToastProvider, prevSnore);
    state.restore();
    removeDir(tmpAppData);
  }
});

// --- El hook decide y despacha: no espera a la entrega ---

test("notification-hook: despacha a notification-deliver.js sin esperar la entrega", async () => {
  const state = isolateStateDir();
  const restoreOptions = withEnv({
    CLAUDE_PLUGIN_OPTION_NOTIFICATIONSENABLED: "true",
  });
  try {
    const spawned: Array<{ cmd: string; args: string[]; input?: string }> = [];
    const dispatcher = new DetachedNotificationDispatcher("SessionEnd", {
      spawn: (cmd, args, input) => {
        spawned.push({ cmd, args, input });
        return 4242;
      },
    });
    const started = Date.now();
    const emitted = await runNotificationHookFromRaw(
      JSON.stringify({ hook_event_name: "SessionEnd" }),
      dispatcher,
    );
    assert.equal(emitted, true);
    assert.ok(Date.now() - started < 500);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0]?.cmd, process.execPath);
    assert.match(spawned[0]?.args[0] ?? "", /notification-deliver\.js$/);
    const request = parseDeliveryRequest(spawned[0]?.input);
    assert.equal(request?.event, "SessionEnd");
    assert.equal(request?.payload.title, "SessionEnd");
  } finally {
    restoreOptions();
    state.restore();
  }
});

// --- Independencia entre canales y filtros de notification-hook ---

test("notification-hook: filtra eventos y funciona con voz desactivada sin bloquear", async () => {
  const state = isolateStateDir();
  let restoreOptions = () => {};
  try {
    assert.equal(
      notificationEventKey({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
      }),
      undefined,
    );
    assert.equal(
      notificationEventKey({
        hook_event_name: "PreToolUse",
        tool_name: "AskUserQuestion",
      }),
      "PreToolUse",
    );
    assert.equal(
      notificationEventKey({
        hook_event_name: "PostToolUse",
        tool_name: "TaskUpdate",
        tool_input: { status: "in_progress" },
      }),
      "TaskInProgress",
    );
    assert.equal(
      notificationEventKey({
        hook_event_name: "PostToolUse",
        tool_name: "TaskUpdate",
        tool_input: { status: "completed" },
      }),
      undefined,
    );

    // Con voz desactivada (voiceEnabled: false) y notificaciones activas (notificationsEnabled: true)
    restoreOptions = withEnv({
      CLAUDE_PLUGIN_OPTION_VOICEENABLED: "false",
      CLAUDE_PLUGIN_OPTION_NOTIFICATIONSENABLED: "true",
    });
    const received: unknown[] = [];
    const adapter = {
      notify(ev: unknown) {
        received.push(ev);
      },
    };

    const emitted = await runNotificationHookFromRaw(
      JSON.stringify({
        hook_event_name: "Stop",
        last_assistant_message: "Respuesta lista",
      }),
      adapter,
    );
    assert.equal(emitted, true);
    assert.equal(received.length, 1);

    // PreToolUse AskUserQuestion sin questions no emite toast
    const skippedAsk = await runNotificationHookFromRaw(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "AskUserQuestion",
        tool_input: { questions: [] },
      }),
      adapter,
    );
    assert.equal(skippedAsk, false);

    // Si notificationsEnabled se apaga, no emite aunque voz esté encendida
    restoreOptions();
    restoreOptions = withEnv({
      CLAUDE_PLUGIN_OPTION_VOICEENABLED: "true",
      CLAUDE_PLUGIN_OPTION_NOTIFICATIONSENABLED: "false",
    });
    const blocked = await runNotificationHookFromRaw(
      JSON.stringify({
        hook_event_name: "Stop",
        last_assistant_message: "No debe salir",
      }),
      adapter,
    );
    assert.equal(blocked, false);
    assert.equal(received.length, 1);
  } finally {
    restoreOptions();
    state.restore();
  }
});
