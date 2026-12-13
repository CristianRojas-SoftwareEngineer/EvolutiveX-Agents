// Generado por build.mjs (esbuild). No editar a mano; editar src/ y recompilar.
import { createRequire as __createRequire } from "node:module";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __pathDirname } from "node:path";
const require = __createRequire(import.meta.url);
const __filename = __fileURLToPath(import.meta.url);
const __dirname = __pathDirname(__filename);

// src/voice/narrate-hook.ts
import { fileURLToPath } from "node:url";
import { dirname, join as join3 } from "node:path";

// src/lib/voice-name.ts
var DEFAULT_VOICE = "default";
function normalizeVoiceName(raw) {
  return raw.trim().toLowerCase();
}

// src/lib/config.ts
var DEFAULTS = {
  voiceEnabled: true,
  notificationsEnabled: true,
  messageMode: "local",
  voice: DEFAULT_VOICE
};
function loadConfig() {
  const env = process.env;
  const mode = env.CLAUDE_PLUGIN_OPTION_MESSAGEMODE;
  return {
    voiceEnabled: parseBoolean(
      env.CLAUDE_PLUGIN_OPTION_VOICEENABLED,
      DEFAULTS.voiceEnabled
    ),
    notificationsEnabled: parseBoolean(
      env.CLAUDE_PLUGIN_OPTION_NOTIFICATIONSENABLED,
      DEFAULTS.notificationsEnabled
    ),
    messageMode: mode === "llm" || mode === "local" ? mode : DEFAULTS.messageMode,
    voice: normalizeVoiceName(env.CLAUDE_PLUGIN_OPTION_VOICE ?? "") || DEFAULTS.voice,
    geminiApiKey: emptyToUndef(env.GEMINI_API_KEY)
  };
}
function parseBoolean(v, fallback) {
  if (v === "true") return true;
  if (v === "false") return false;
  return fallback;
}
function emptyToUndef(v) {
  return typeof v === "string" && v.trim() !== "" ? v : void 0;
}

// src/lib/state-dir.ts
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
var APP_DIR = "evolutivex-agents";
function stateDir() {
  const home = homedir();
  switch (platform()) {
    case "win32": {
      const base = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
      return join(base, APP_DIR);
    }
    case "darwin":
      return join(home, "Library", "Application Support", APP_DIR);
    default: {
      const base = process.env.XDG_STATE_HOME || join(home, ".local", "state");
      return join(base, APP_DIR);
    }
  }
}
function ensureStateDir() {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true, mode: 448 });
  return dir;
}
function workerPidPath() {
  return join(stateDir(), "worker.pid");
}
function readWorkerPid() {
  try {
    return Number.parseInt(readFileSync(workerPidPath(), "utf8").trim(), 10);
  } catch {
    return NaN;
  }
}
function queueDir() {
  return join(stateDir(), "queue");
}
function activeVoicePath() {
  return join(stateDir(), "active-voice");
}

// src/voice/queue.ts
import {
  mkdirSync as mkdirSync2,
  readFileSync as readFileSync2,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { join as join2 } from "node:path";
var DEFAULT_SNAPSHOT = {
  messageMode: "local",
  voiceEnabled: true,
  notificationsEnabled: true
};
var PAYLOAD_FIELDS = [
  "session_id",
  "cwd",
  "hook_event_name",
  "transcript_path",
  "last_assistant_message",
  "message",
  "prompt",
  "tool_name",
  "tool_input",
  "error",
  "task_subject"
];
function minimalPayload(payload) {
  const clean = {};
  for (const field of PAYLOAD_FIELDS) {
    const value = payload[field];
    if (value !== void 0) clean[field] = value;
  }
  return clean;
}
var MAX_AGE_MS = 60 * 60 * 1e3;
var SEQ_FILE = ".seq";
var SEQ_LOCK_DIR = ".seq.lock";
var SEQ_LOCK_TIMEOUT_MS = 2e3;
var SEQ_LOCK_POLL_MS = 5;
var SEQ_LOCK_STALE_MS = 5e3;
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function seqLockPath(dir) {
  return join2(dir, SEQ_LOCK_DIR);
}
function acquireSeqLock(dir) {
  const lockDir = seqLockPath(dir);
  const deadline = Date.now() + SEQ_LOCK_TIMEOUT_MS;
  for (; ; ) {
    try {
      mkdirSync2(lockDir, { mode: 448 });
      return true;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    try {
      if (Date.now() - statSync(lockDir).mtimeMs > SEQ_LOCK_STALE_MS) {
        const claim = `${lockDir}.reclamar-${process.pid}`;
        try {
          renameSync(lockDir, claim);
          rmSync(claim, { recursive: true, force: true });
        } catch {
        }
        continue;
      }
    } catch {
    }
    if (Date.now() >= deadline) return false;
    sleepSync(SEQ_LOCK_POLL_MS);
  }
}
function releaseSeqLock(dir) {
  rmSync(seqLockPath(dir), { recursive: true, force: true });
}
function readSeqState(dir) {
  let current = 0;
  try {
    const parsed = Number.parseInt(
      readFileSync2(join2(dir, SEQ_FILE), "utf8").trim(),
      10
    );
    if (Number.isInteger(parsed) && parsed > current) current = parsed;
  } catch {
  }
  for (const name of listPendingIn(dir)) {
    const seq = Number.parseInt(name.split("-")[0] ?? "", 10);
    if (Number.isInteger(seq) && seq > current) current = seq;
  }
  return current;
}
function persistSeq(dir, seq) {
  const tmp = join2(dir, `.tmp-seq-${process.pid}`);
  writeFileSync(tmp, `${seq}
`, { encoding: "utf8", mode: 384 });
  renameSync(tmp, join2(dir, SEQ_FILE));
}
function queueFileName(seq) {
  const ts = String(Date.now()).padStart(13, "0");
  const order = String(seq).padStart(12, "0");
  const pid = String(process.pid).padStart(10, "0");
  const rand = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
  return `${order}-${ts}-${pid}-${rand}.json`;
}
function enqueuePayload(payload, voice, snapshot = DEFAULT_SNAPSHOT) {
  ensureStateDir();
  const dir = queueDir();
  mkdirSync2(dir, { recursive: true, mode: 448 });
  const item = {
    payload: minimalPayload(payload),
    voice,
    messageMode: snapshot.messageMode,
    voiceEnabled: snapshot.voiceEnabled,
    notificationsEnabled: snapshot.notificationsEnabled
  };
  const locked = acquireSeqLock(dir);
  try {
    const seq = readSeqState(dir) + 1;
    if (locked) persistSeq(dir, seq);
    const name = queueFileName(seq);
    const finalPath = join2(dir, name);
    writeFileSync(join2(dir, `.tmp-${name}`), JSON.stringify(item), {
      encoding: "utf8",
      mode: 384
    });
    renameSync(join2(dir, `.tmp-${name}`), finalPath);
    return finalPath;
  } finally {
    if (locked) releaseSeqLock(dir);
  }
}
function listPendingIn(dir) {
  try {
    return readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith(".tmp-")).sort();
  } catch {
    return [];
  }
}
function listPending() {
  return listPendingIn(queueDir());
}
function listTempFiles() {
  try {
    return readdirSync(queueDir()).filter((f) => f.startsWith(".tmp-"));
  } catch {
    return [];
  }
}
function clearQueue() {
  try {
    for (const name of [...listPending(), ...listTempFiles()]) {
      rmSync(join2(queueDir(), name), { force: true });
    }
  } catch {
  }
}

// src/lib/process.ts
import { spawn, spawnSync } from "node:child_process";
function spawnDetached(cmd, args, input) {
  const child = spawn(cmd, args, {
    detached: true,
    stdio: input === void 0 ? "ignore" : ["pipe", "ignore", "ignore"],
    windowsHide: true
  });
  child.unref();
  if (input !== void 0) {
    child.stdin?.on("error", () => {
    });
    child.stdin?.end(input);
  }
  return child.pid;
}
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

// src/voice/active-voice.ts
import { readFileSync as readFileSync3, renameSync as renameSync2, rmSync as rmSync2, writeFileSync as writeFileSync2 } from "node:fs";
function writeActiveVoice(voice) {
  const path = activeVoicePath();
  const tmpPath = `${path}.${process.pid}.tmp`;
  try {
    const current = readOrUndefined(path);
    if (current === voice) return;
    if (current === void 0 && voice === DEFAULT_VOICE) return;
    ensureStateDir();
    writeFileSync2(tmpPath, `${voice}
`, { encoding: "utf8", mode: 384 });
    renameSync2(tmpPath, path);
  } catch {
    rmSync2(tmpPath, { force: true });
  }
}
function readOrUndefined(path) {
  try {
    return readFileSync3(path, "utf8").trim() || void 0;
  } catch {
    return void 0;
  }
}

// src/lib/hook-payload.ts
function parsePayload(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed;
  } catch {
  }
  return {};
}
function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    const stdin = process.stdin;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    stdin.on("data", (c) => chunks.push(c));
    stdin.on("end", done);
    stdin.on("error", done);
    stdin.on("close", done);
  });
}

// src/voice/narrate-hook.ts
async function main() {
  const raw = await readStdin();
  const cfg = loadConfig();
  writeActiveVoice(cfg.voice);
  if (!cfg.voiceEnabled) {
    clearQueue();
    return;
  }
  const payload = parsePayload(raw);
  enqueuePayload(payload, cfg.voice, {
    messageMode: cfg.messageMode,
    voiceEnabled: cfg.voiceEnabled,
    notificationsEnabled: cfg.notificationsEnabled
  });
  const owner = readWorkerPid();
  if (!Number.isInteger(owner) || !isAlive(owner)) {
    const here = dirname(fileURLToPath(import.meta.url));
    const worker = join3(here, "narrate-worker.js");
    spawnDetached(process.execPath, [worker]);
  }
}
main().catch(() => {
}).finally(() => process.exit(0));
