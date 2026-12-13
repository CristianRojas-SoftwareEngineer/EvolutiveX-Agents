import type { EngineInterface, Timer } from "claude-code";
import { pad2 } from "./format.js";
import { messageOf, recordFailure, recordSuccess } from "./guard.js";

// ── Registro de bloques y persistencia ──────────────────────────────────────
//
// Cada bloque del transcript tiene una clave estable y una
// entrada `{ time, duration?, fromEvent? }` en ms. Hora y duración las fija el
// evento que las produce (`pinTiming`, marca `fromEvent`); el render solo crea una
// entrada con su propia hora cuando no hay ninguna (bloques sin evento de
// origen), y un evento posterior la corrige. Las entradas persistidas viven
// en `$.store` agrupadas por día local (`days/AAAA-MM-DD` → `{ [blockKey]: { h, d? } }`)
// para que una sesión reanudada muestre las mismas horas y footers; los días
// con más de RETENTION_DAYS o que hagan superar el presupuesto MAX_STORE_BYTES
// (3.5 MiB, bajo el límite duro de 4 MiB del motor) se desalojan en orden FIFO.

const RETENTION_DAYS = 30;
const MAX_STORE_BYTES = 3_670_016;
const DAY_PREFIX = "days/";

// Entrada de un bloque: hora de inicio (epoch ms), duración (ms) y si la
// fijó un evento (frente a la hora provisional de un render).
export type BlockTiming = {
  time: number;
  duration?: number;
  fromEvent?: boolean;
};

// Entradas persistidas de un día: `h` hora y `d` duración.
type DayData = Record<string, { h: number; d?: number }>;

export const blocks = new Map<string, BlockTiming>();
let storeLoaded: Promise<void> | undefined;
const pendingKeys = new Set<string>();
let flushTimer: Timer | undefined;
// Segmento propio (la sesión del host) dentro de la clave de cada día y las
// entradas que esta sesión ha fijado por día, acumuladas para escribir solo
// su clave: ninguna sesión escribe la clave de otra.
let sessionSegment: string | undefined;
const ownBuckets = new Map<string, DayData>();
// Cadena de volcados: un volcado nuevo espera al anterior, para que dos
// escrituras solapadas de la misma sesión no lleguen al store desordenadas.
let flushChain: Promise<void> = Promise.resolve();

const bucketBytes = (key: string, data: DayData) =>
  key.length + JSON.stringify(data).length + 4;

const dayOfKey = (key: string) => key.slice(DAY_PREFIX.length).split("/")[0]!;

// Desaloja en orden cronológico (FIFO) las claves más antiguas mientras el
// peso estimado del store supere MAX_STORE_BYTES (3.5 MiB). La decisión se
// toma con un escaneo fresco de claves y contenidos, nunca con la foto de la
// carga: otra sesión puede haber actualizado o añadido claves desde entonces.
async function enforceStoreBudget($: EngineInterface, keepDay?: string) {
  const keys = (await $.store.keys()).filter((k) => k.startsWith(DAY_PREFIX));
  const entries: { key: string; day: string; bytes: number }[] = [];
  let total = 0;
  for (const key of keys) {
    const data = ((await $.store.get(key)) ?? {}) as DayData;
    const bytes = bucketBytes(key, data);
    entries.push({ key, day: dayOfKey(key), bytes });
    total += bytes;
  }
  entries.sort((a, b) => (a.key < b.key ? -1 : 1));
  for (const entry of entries) {
    if (total <= MAX_STORE_BYTES) break;
    if (entry.day === keepDay) continue;
    await $.store.delete(entry.key);
    total -= entry.bytes;
  }
}

// Día local AAAA-MM-DD de un instante en epoch ms.
function dayOf(ms: number): string {
  const f = new Date(ms);
  return `${f.getFullYear()}-${pad2(f.getMonth() + 1)}-${pad2(f.getDate())}`;
}

// Segmento de la sesión del host para sus claves del store, resuelto una vez
// y normalizado a caracteres seguros para una clave. Sin `$.session.id()`
// (host sin esa superficie) todas las sesiones compartirían el segmento de
// reserva: se degrada a la clave compartida anterior en vez de fallar.
async function resolveSessionSegment($: EngineInterface): Promise<string> {
  sessionSegment ??= await (async () => {
    try {
      const id = await $.session.id();
      const clean = id
        .replace(/[^A-Za-z0-9_-]/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64);
      return clean || "session";
    } catch {
      return "session";
    }
  })();
  return sessionSegment;
}

// Carga el store una sola vez por carga del módulo: borra los días vencidos
// o que excedan el presupuesto de bytes y vuelca el resto en `blocks` sin
// pisar lo que ya haya en memoria. Fusiona por día la clave antigua
// compartida (`days/<día>`, solo lectura) con las claves por sesión
// (`days/<día>/<sesión>`), en ese orden: lo más nuevo gana por clave.
export function loadStore($: EngineInterface): Promise<void> {
  // Una carga fallida no se cachea para siempre: se olvida la promesa
  // rechazada y el siguiente render/persistencia reintenta (el guard cuenta
  // los fallos y apaga el transcript si se repiten). El catch adjunto solo
  // resetea; la promesa devuelta sigue rechazando para quien espera.
  storeLoaded ??= (async () => {
    await resolveSessionSegment($);
    const cutoff = dayOf(Date.now() - RETENTION_DAYS * 86_400_000);
    const dayKeys = (await $.store.keys())
      .filter((k) => k.startsWith(DAY_PREFIX))
      .sort();
    const entries: {
      key: string;
      day: string;
      data: DayData;
      bytes: number;
    }[] = [];
    for (const key of dayKeys) {
      const day = dayOfKey(key);
      if (day < cutoff) {
        await $.store.delete(key);
        continue;
      }
      const data = ((await $.store.get(key)) ?? {}) as DayData;
      entries.push({ key, day, data, bytes: bucketBytes(key, data) });
    }
    let total = entries.reduce((sum, e) => sum + e.bytes, 0);
    const survivors: typeof entries = [];
    for (const entry of entries) {
      if (total > MAX_STORE_BYTES) {
        await $.store.delete(entry.key);
        total -= entry.bytes;
        continue;
      }
      survivors.push(entry);
    }
    const mergedDays = new Map<string, DayData>();
    for (const { day, data } of survivors) {
      const merged = mergedDays.get(day) ?? {};
      Object.assign(merged, data);
      mergedDays.set(day, merged);
    }
    for (const data of mergedDays.values()) {
      for (const [blockKey, { h, d }] of Object.entries(data)) {
        if (!blocks.has(blockKey) || !blocks.get(blockKey)!.fromEvent) {
          blocks.set(blockKey, { time: h, duration: d, fromEvent: true });
        }
      }
    }
  })();
  storeLoaded.catch(() => {
    storeLoaded = undefined;
  });
  return storeLoaded;
}

// Devuelve la entrada de `blockKey`, creándola con la hora del render si no
// existe (bloque sin evento de origen). No se persiste: lo persistido sale
// siempre de un evento. Requiere el store ya cargado.
export function entryFor(blockKey: string): BlockTiming {
  let b = blocks.get(blockKey);
  if (!b) {
    b = { time: Date.now() };
    blocks.set(blockKey, b);
  }
  return b;
}

// Fija hora y duración de un bloque desde el evento que las produce, en el
// momento en que ocurre: el bloque puede dibujarse mucho después (al expandir
// un ToolGroup, en ctrl+o, en la vista de un subagente). Corrige la hora de
// una entrada creada antes por un render; una entrada de evento no cambia de
// hora y su duración, una vez fijada, no se toca.
export function pinTiming(
  $: EngineInterface,
  blockKey: string,
  {
    time,
    duration,
    persist,
  }: { time: number; duration?: number; persist?: boolean },
): void {
  const b = blocks.get(blockKey);
  if (b?.fromEvent) {
    if (b.duration !== undefined || duration === undefined) return;
    b.duration = duration;
  } else {
    blocks.set(blockKey, { time, duration, fromEvent: true });
  }
  // Sin captura: un store que falla al cargar no debe dejar un rechazo sin
  // atender flotando sobre el handler; el volcado se omite y el siguiente
  // pinTiming reintenta la carga.
  if (persist)
    void loadStore($)
      .then(() => markForSave($, blockKey))
      .catch(() => {});
}

// Marca la clave para el próximo volcado, agrupando escrituras en un solo
// temporizador pendiente. Un fallo del volcado cuenta para el guard bajo el
// nombre `flush`.
export function markForSave($: EngineInterface, blockKey: string): void {
  pendingKeys.add(blockKey);
  flushTimer ??= $.clock.after(1000, () => {
    flushChain = flushChain.then(async () => {
      try {
        await flush($);
        recordSuccess("flush");
      } catch (err) {
        await recordFailure($, "flush", messageOf(err));
      }
    });
  });
}

// Escribe las claves pendientes solo en la clave propia de la sesión
// (`days/<día>/<sesión>`, acumulada en memoria): ninguna otra sesión escribe
// esa clave, así que sus entradas no pueden pisarse entre sí. Antes de
// escribir se desalojan en fresco las claves que excedan el presupuesto.
async function flush($: EngineInterface): Promise<void> {
  flushTimer = undefined;
  const segment = await resolveSessionSegment($);
  const byDay = new Map<string, DayData>();
  for (const blockKey of pendingKeys) {
    const entry = blocks.get(blockKey);
    if (!entry) continue;
    const { time, duration } = entry;
    const day = DAY_PREFIX + dayOf(time);
    if (!byDay.has(day)) byDay.set(day, {});
    byDay.get(day)![blockKey] = { h: time, d: duration };
  }
  pendingKeys.clear();
  for (const [day, entries] of byDay) {
    const own = ownBuckets.get(day) ?? {};
    Object.assign(own, entries);
    ownBuckets.set(day, own);
    const key = `${day}/${segment}`;
    await enforceStoreBudget($, day);
    try {
      await $.store.set(key, own);
    } catch {
      await enforceStoreBudget($, day);
      try {
        await $.store.set(key, own);
      } catch {
        // Sin espacio ni tras desalojar lo más antiguo: se descarta este guardado.
      }
    }
  }
}
