// Persistencia del transcript enriquecido (timing-store.ts) con el kit
// oficial: volcado diferido de lo fijado por los eventos, recarga de una
// sesión reanudada, caducidad de los días de más de 30 y recorte por el
// presupuesto de 3,5 MiB.

import { describe, expect, mock, test } from "claude-code/testing";
import { formatClockTime } from "./format.js";
import {
  ENABLED,
  dayKey,
  draw,
  engineRender,
  headerOf,
  memStore,
} from "./test-support.js";

const DAY_MS = 86_400_000;
const MAX_STORE_BYTES = 3_670_016;

// Entradas visibles de un día: la clave antigua compartida y todas las
// claves por sesión de ese día, fusionadas como las ve una carga nueva.
function unionForDay(
  store: { data: Map<string, unknown> },
  day: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of store.data) {
    if (key === day || key.startsWith(`${day}/`))
      Object.assign(out, value as object);
  }
  return out;
}

describe("pinTiming y flush", () => {
  test(
    "lo fijado se vuelca una sola vez, un segundo después",
    ENABLED,
    async ($, on) => {
      const store = memStore(on);
      const clock = mock.clock(on, { now: Date.now() });
      on("tool.call", async () => ({ result: "ok", text: "ok" }) as never);
      await $.tool.call({
        tool: "Bash",
        command: "a",
        tool_use_id: "x1",
      } as never);
      await $.tool.call({
        tool: "Bash",
        command: "b",
        tool_use_id: "x2",
      } as never);
      await clock.advance(999);
      expect(store.writes.filter((w) => w.startsWith("set"))).toEqual([]);
      await clock.advance(1);
      const today = dayKey(Date.now());
      // Una sola escritura, y a la clave propia de la sesión: la compartida
      // antigua ya no se escribe.
      expect(store.writes.length).toBe(1);
      expect(store.writes[0]).toContain(`set ${today}/`);
      expect(store.data.has(today)).toBe(false);
      expect(Object.keys(unionForDay(store, today)).sort()).toEqual([
        "r:x1",
        "r:x2",
      ]);
    },
  );

  test(
    "el volcado fusiona con lo que otra sesión ya guardó",
    ENABLED,
    async ($, on) => {
      const today = dayKey(Date.now());
      const store = memStore(on, { [today]: { ajena: { h: 1 } } });
      const clock = mock.clock(on, { now: Date.now() });
      on("tool.call", async () => ({ result: "ok", text: "ok" }) as never);
      await $.tool.call({
        tool: "Bash",
        command: "a",
        tool_use_id: "x1",
      } as never);
      await clock.advance(1000);
      expect(Object.keys(unionForDay(store, today)).sort()).toEqual([
        "ajena",
        "r:x1",
      ]);
    },
  );

  test(
    "otra sesión que escribe en su propia clave no pierde entradas entre volcados",
    ENABLED,
    async ($, on) => {
      const today = dayKey(Date.now());
      const store = memStore(on);
      const clock = mock.clock(on, { now: Date.now() });
      on("tool.call", async () => ({ result: "ok", text: "ok" }) as never);
      await $.tool.call({
        tool: "Bash",
        command: "a",
        tool_use_id: "x1",
      } as never);
      await clock.advance(1000); // primer volcado: la clave propia queda escrita
      // Otra sesión escribe en SU clave entre volcados de esta.
      store.data.set(`${today}/otra-sesion`, { ajena: { h: 2 } });
      await $.tool.call({
        tool: "Bash",
        command: "b",
        tool_use_id: "x2",
      } as never);
      await clock.advance(1000);
      expect(Object.keys(unionForDay(store, today)).sort()).toEqual([
        "ajena",
        "r:x1",
        "r:x2",
      ]);
      expect(store.data.has(today)).toBe(false);
    },
  );
});

describe("loadStore", () => {
  test(
    "una sesión reanudada muestra la hora guardada",
    ENABLED,
    async ($, on) => {
      const h = Date.now() - 3_600_000;
      memStore(on, { [dayKey(h)]: { R9: { h, d: 1_000 } } });
      engineRender(on);
      const ui = await draw($, "AssistantMessage", "R9", { text: "r" });
      expect(await headerOf(ui)).toBe(
        ` 🕐 ${formatClockTime(h)} | AssistantMessage `,
      );
    },
  );

  test(
    "una carga fallida no se cachea: el siguiente dibujo reintenta",
    ENABLED,
    async ($, on) => {
      const h = Date.now() - 3_600_000;
      const data = new Map<string, unknown>([
        [dayKey(h), { R9: { h, d: 1000 } }],
      ]);
      let keyCalls = 0;
      on("store.keys", async () => {
        keyCalls++;
        if (keyCalls === 1) throw new Error("store caído");
        return { value: [...data.keys()] };
      });
      on("store.get", async ($, e) => ({ value: data.get(e.key) ?? null }));
      on("store.set", async ($, e) => {
        data.set(e.key, e.value);
        return { value: undefined };
      });
      on("store.delete", async ($, e) => {
        data.delete(e.key);
        return { value: undefined };
      });
      engineRender(on);
      const first = await draw($, "AssistantMessage", "R9", { text: "r" });
      expect(await headerOf(first)).toBeUndefined();
      await first.unmount();
      const second = await draw($, "AssistantMessage", "R9", { text: "r" });
      expect(await headerOf(second)).toBe(
        ` 🕐 ${formatClockTime(h)} | AssistantMessage `,
      );
      expect(keyCalls).toBe(2);
    },
  );

  test(
    "borra los días de más de 30 y conserva el resto",
    ENABLED,
    async ($, on) => {
      const old = dayKey(Date.now() - 31 * DAY_MS);
      const recent = dayKey(Date.now() - 29 * DAY_MS);
      const store = memStore(on, {
        [old]: { a: { h: 1 } },
        [recent]: { b: { h: 2 } },
      });
      engineRender(on);
      await draw($, "AssistantMessage", "R1", { text: "r" });
      expect(store.writes).toEqual([`delete ${old}`]);
      expect(store.data.has(recent)).toBe(true);
    },
  );

  test(
    "recorta los días más antiguos que excedan el presupuesto",
    ENABLED,
    async ($, on) => {
      // Tres días de ~1,46 MiB: ~4,4 MiB superan el presupuesto de 3,5 MiB.
      const big = (tag: string) => ({
        [tag + "x".repeat(Math.ceil(MAX_STORE_BYTES / 2.4))]: { h: 1 },
      });
      const days = [3, 2, 1].map((n) => dayKey(Date.now() - n * DAY_MS));
      const store = memStore(on, {
        [days[0]!]: big("a"),
        [days[1]!]: big("b"),
        [days[2]!]: big("c"),
      });
      engineRender(on);
      await draw($, "AssistantMessage", "R1", { text: "r" });
      expect(store.writes).toEqual([`delete ${days[0]}`]);
      expect(store.data.has(days[1]!)).toBe(true);
      expect(store.data.has(days[2]!)).toBe(true);
    },
  );
});
