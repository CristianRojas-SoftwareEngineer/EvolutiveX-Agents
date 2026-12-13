// Generado por build.mjs (esbuild). No editar a mano; editar src/ y recompilar.
import { createRequire as __createRequire } from "node:module";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __pathDirname } from "node:path";
const require = __createRequire(import.meta.url);
const __filename = __fileURLToPath(import.meta.url);
const __dirname = __pathDirname(__filename);

// src/voice/narrate-hook.ts
import { fileURLToPath } from "node:url";
import { dirname, join as join4 } from "node:path";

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
  readFileSync as readFileSync3,
  readdirSync as readdirSync2,
  renameSync as renameSync2,
  rmSync as rmSync2,
  statSync as statSync2,
  writeFileSync
} from "node:fs";
import { join as join3 } from "node:path";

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

// src/lib/rename-claim.ts
import {
  readdirSync,
  readFileSync as readFileSync2,
  renameSync,
  rmSync,
  statSync
} from "node:fs";
import { join as join2 } from "node:path";
var STALE_CLAIM_MS = 6e4;
function removePath(path, recursive) {
  rmSync(path, recursive ? { recursive: true, force: true } : { force: true });
}
function readOwnerPid(dir) {
  try {
    const pid = Number(readFileSync2(join2(dir, "owner"), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : void 0;
  } catch {
    return void 0;
  }
}
function claimStaleLock(lockPath, claimPath, readClaimedOwner, isAliveOwner, recursive) {
  try {
    renameSync(lockPath, claimPath);
  } catch {
    return false;
  }
  const claimed = readClaimedOwner();
  if (claimed !== void 0 && isAliveOwner(claimed)) {
    try {
      renameSync(claimPath, lockPath);
    } catch {
    }
    return false;
  }
  removePath(claimPath, recursive);
  return true;
}
function releaseOwnedLockDir(lockDir) {
  if (readOwnerPid(lockDir) === process.pid) removePath(lockDir, true);
}
function sweepStaleClaims(dir, prefix, maxAgeMs, recursive) {
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix)) continue;
      const path = join2(dir, name);
      try {
        if (Date.now() - statSync(path).mtimeMs > maxAgeMs)
          removePath(path, recursive);
      } catch {
      }
    }
  } catch {
  }
}

// src/voice/queue.ts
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
  return join3(dir, SEQ_LOCK_DIR);
}
function tryCreateSeqLock(dir) {
  const lockDir = seqLockPath(dir);
  try {
    mkdirSync2(lockDir, { mode: 448 });
  } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  }
  try {
    writeFileSync(join3(lockDir, "owner"), String(process.pid), {
      encoding: "utf8",
      mode: 384
    });
  } catch (err) {
    rmSync2(lockDir, { recursive: true, force: true });
    throw err;
  }
  return true;
}
function acquireSeqLock(dir) {
  const lockDir = seqLockPath(dir);
  sweepStaleClaims(dir, ".seq.lock.reclamar-", STALE_CLAIM_MS, true);
  const deadline = Date.now() + SEQ_LOCK_TIMEOUT_MS;
  for (; ; ) {
    if (tryCreateSeqLock(dir)) return true;
    try {
      const owner = readOwnerPid(lockDir);
      const reclaimable = owner === void 0 ? Date.now() - statSync2(lockDir).mtimeMs > SEQ_LOCK_STALE_MS : !isAlive(owner);
      if (reclaimable) {
        const claim = `${lockDir}.reclamar-${process.pid}`;
        claimStaleLock(
          lockDir,
          claim,
          () => readOwnerPid(claim),
          isAlive,
          true
        );
        continue;
      }
    } catch {
    }
    if (Date.now() >= deadline) return false;
    sleepSync(SEQ_LOCK_POLL_MS);
  }
}
function releaseSeqLock(dir) {
  releaseOwnedLockDir(seqLockPath(dir));
}
function readSeqState(dir) {
  let current = 0;
  try {
    const parsed = Number.parseInt(
      readFileSync3(join3(dir, SEQ_FILE), "utf8").trim(),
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
  const tmp = join3(dir, `.tmp-seq-${process.pid}`);
  writeFileSync(tmp, `${seq}
`, { encoding: "utf8", mode: 384 });
  renameSync2(tmp, join3(dir, SEQ_FILE));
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
    const finalPath = join3(dir, name);
    writeFileSync(join3(dir, `.tmp-${name}`), JSON.stringify(item), {
      encoding: "utf8",
      mode: 384
    });
    renameSync2(join3(dir, `.tmp-${name}`), finalPath);
    return finalPath;
  } finally {
    if (locked) releaseSeqLock(dir);
  }
}
function listPendingIn(dir) {
  try {
    return readdirSync2(dir).filter((f) => f.endsWith(".json") && !f.startsWith(".tmp-")).sort();
  } catch {
    return [];
  }
}
function listPending() {
  return listPendingIn(queueDir());
}
function listTempFiles() {
  try {
    return readdirSync2(queueDir()).filter((f) => f.startsWith(".tmp-"));
  } catch {
    return [];
  }
}
function clearQueue() {
  try {
    for (const name of [...listPending(), ...listTempFiles()]) {
      rmSync2(join3(queueDir(), name), { force: true });
    }
  } catch {
  }
}

// src/voice/active-voice.ts
import { readFileSync as readFileSync4, renameSync as renameSync3, rmSync as rmSync3, writeFileSync as writeFileSync2 } from "node:fs";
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
    renameSync3(tmpPath, path);
  } catch {
    rmSync3(tmpPath, { force: true });
  }
}
function readOrUndefined(path) {
  try {
    return readFileSync4(path, "utf8").trim() || void 0;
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
    const worker = join4(here, "narrate-worker.js");
    spawnDetached(process.execPath, [worker]);
  }
}
main().catch(() => {
}).finally(() => process.exit(0));
