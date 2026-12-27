#!/usr/bin/env node
/**
 * Spiceify Crossfade — headless tests (zero dependencies).
 *
 * Loads the real extension source in a Node VM with a mocked Spicetify
 * runtime:
 *   - Platform.SettingsAPI.playback.audioCrossfade / audioCrossfadeMs
 *     (promise-based getValue/setValue backed by a fake native settings store)
 *   - Platform.initialProductState (account tier: Free / Premium / absent)
 *   - a Player spy that must never be called (the extension must not touch playback)
 *   - fake clock + timers, localStorage and (optionally) a tiny DOM stub
 *     for the playbar button and PopupModal panel.
 *
 * Covers: duration/option normalization, legacy option migration, account
 * tier classification, native crossfade writes and failures, startup
 * adoption/restore, no-skip / no-polling guarantees, Free vs Premium status
 * (panel, playbar, logs, lastResult), stop(), double-load guard, deferred
 * startup, playbar attach retries and every panel control.
 */

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const EXT_REL = "crossfade/spiceify-crossfade.js";
const EXT_SRC = fs.readFileSync(path.join(ROOT, EXT_REL), "utf8");
const STORAGE_KEY = "spiceify:crossfade:v1";
const START_AT = new Date(2026, 11, 26, 12, 0, 0).getTime();
const FREE_ACCOUNT = { product: "free", "financial-product": "pr:free,tc:0", "streaming-only-premium": "0", "enable-crossfade": "1" };
const PREMIUM_ACCOUNT = { product: "premium", "financial-product": "pr:premium,tc:0", "enable-crossfade": "1" };

let passed = 0;
const failures = [];
const registered = [];

function test(name, fn) {
  registered.push({ name, fn });
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const DEFAULT_SAVED = JSON.stringify({ v: 1, enabled: true, durationSec: 5 });

function savedOptions(patch) {
  return JSON.stringify(Object.assign(JSON.parse(DEFAULT_SAVED), patch));
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

function createHarness(opts = {}) {
  const clock = { now: opts.startAt !== undefined ? opts.startAt : START_AT };
  const storageMap = new Map(Object.entries(opts.storage || {}));

  // ── Fake timers ────────────────────────────────────────────────────────
  const timeouts = new Map();
  const intervals = new Map();
  let intervalsCreated = 0;
  let nextTimerId = 1;
  function fakeSetTimeout(fn, ms) {
    const id = nextTimerId++;
    timeouts.set(id, { fn, due: clock.now + Math.max(0, Number(ms) || 0) });
    return id;
  }
  function fakeClearTimeout(id) {
    timeouts.delete(id);
  }
  function fakeSetInterval(fn, ms) {
    intervalsCreated += 1;
    const id = nextTimerId++;
    const every = Math.max(1, Number(ms) || 1);
    intervals.set(id, { fn, every, due: clock.now + every });
    return id;
  }
  function fakeClearInterval(id) {
    intervals.delete(id);
  }
  function fireDue() {
    for (const [id, t] of [...timeouts]) {
      if (t.due <= clock.now) {
        timeouts.delete(id);
        t.fn();
      }
    }
    for (const t of [...intervals.values()]) {
      let guard = 0;
      while (t.due <= clock.now && guard++ < 100) {
        t.due += t.every;
        t.fn();
      }
    }
  }
  function advance(ms, step = 50) {
    let left = ms;
    while (left > 0) {
      const d = Math.min(step, left);
      clock.now += d;
      left -= d;
      fireDue();
    }
  }
  function realNow() {
    return clock.now;
  }

  // Date replacement: `new Date(ts)` works, `Date.now()` follows the fake clock.
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(realNow());
      else super(...args);
    }
    static now() {
      return realNow();
    }
  }

  // ── Fake native PlaybackSettings (SettingsAPI.playback) ───────────────
  const nativeCfg = opts.native === undefined ? { enabled: false, durationMs: 5000 } : opts.native;
  const nativeCalls = [];
  const nativeReads = { crossfade: 0, ms: 0 };
  const faults = { readError: opts.readError || null, writeError: opts.writeError || null };
  let nativeStore = null;
  let playback = null;
  const SettingsAPI = {};
  // Optional gates used by the concurrency tests: a held read answers with the
  // value from when it was issued (like a response that was already in flight),
  // and a held write delays its completion.
  let readGate = null;
  let writeGate = null;
  function makeGate() {
    let release;
    const gate = { promise: new Promise((r) => (release = r)) };
    gate.release = release;
    return gate;
  }
  function installNative(cfg) {
    nativeStore = { crossfade: !!cfg.enabled, ms: Number(cfg.durationMs) || 0 };
    const makeField = (name) => {
      const field = {
        rpc: opts.backend === false ? null : {},
        value: nativeStore[name],
        _name: name,
        async getValue() {
          nativeReads[name] += 1;
          if (faults.readError) throw new Error(faults.readError);
          const snapshot = nativeStore[name];
          const gate = readGate;
          if (gate) await gate.promise;
          return snapshot;
        },
        async setValue(v) {
          nativeCalls.push({ field: name, value: v });
          const gate = writeGate;
          if (gate) await gate.promise;
          if (faults.writeError) throw new Error(faults.writeError);
          nativeStore[name] = v;
          field.value = v;
        },
      };
      return field;
    };
    playback = { audioCrossfade: makeField("crossfade"), audioCrossfadeMs: makeField("ms") };
    SettingsAPI.playback = playback;
  }
  if (nativeCfg) installNative(nativeCfg);

  // ── Player spy ─────────────────────────────────────────────────────────
  // The extension no longer has any reason to touch playback. This spy reports
  // "5 s left on a 60 s track" forever; any call to it is a regression.
  const playerCalls = { next: 0, listeners: 0, isPlaying: 0, getProgress: 0, play: 0, pause: 0, seek: 0 };
  const Player = {
    data: { item: { type: "track", uri: "spotify:track:probe", duration: { milliseconds: 60000 } } },
    isPlaying: () => {
      playerCalls.isPlaying += 1;
      return true;
    },
    getProgress: () => {
      playerCalls.getProgress += 1;
      return 55000;
    },
    getDuration: () => 60000,
    next: () => {
      playerCalls.next += 1;
    },
    addEventListener: () => {
      playerCalls.listeners += 1;
    },
    removeEventListener: () => {},
    play: () => {
      playerCalls.play += 1;
    },
    pause: () => {
      playerCalls.pause += 1;
    },
    seek: () => {
      playerCalls.seek += 1;
    },
  };

  // ── Storage, console, Spicetify ───────────────────────────────────────
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k) => {
      storageMap.delete(k);
    },
  };
  const logs = [];
  const consoleMock = {
    log: (...a) => logs.push(a.join(" ")),
    info: (...a) => logs.push(a.join(" ")),
    warn: (...a) => logs.push("WARN " + a.join(" ")),
    error: (...a) => logs.push("ERROR " + a.join(" ")),
  };

  const popupCalls = [];
  const buttons = [];
  const platform = { SettingsAPI, version: "1.3.14.3042" };
  if (opts.account !== undefined && opts.account !== null) platform.initialProductState = opts.account;
  const Spicetify = {
    LocalStorage: {
      get: (k) => storage.getItem(k),
      set: (k, v) => storage.setItem(k, v),
      remove: (k) => storage.removeItem(k),
    },
    PopupModal: {
      display: (cfg) => {
        popupCalls.push(cfg);
      },
    },
  };
  if (!opts.noPlatformInitially) Spicetify.Platform = platform;
  if (!opts.noPlayer) Spicetify.Player = Player;

  // ── Tiny DOM stub (only when opts.dom is set) ─────────────────────────
  let document;
  let installPlaybar = () => {};
  if (opts.dom) {
    function makeClassList() {
      const set = new Set();
      return {
        add: (...c) => c.forEach((x) => set.add(x)),
        remove: (...c) => c.forEach((x) => set.delete(x)),
        toggle: (c, force) => {
          const on = force === undefined ? !set.has(c) : !!force;
          if (on) set.add(c);
          else set.delete(c);
          return on;
        },
        contains: (c) => set.has(c),
      };
    }
    function makeEl(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        id: "",
        className: "",
        classList: makeClassList(),
        style: {},
        textContent: "",
        innerHTML: "",
        disabled: false,
        value: "",
        isConnected: true,
        attributes: {},
        listeners: {},
        children: [],
        _bySelector: new Map(),
        addEventListener(type, fn) {
          (this.listeners[type] = this.listeners[type] || []).push(fn);
        },
        dispatch(type) {
          for (const fn of (this.listeners[type] || []).slice()) fn({ type, target: this });
        },
        setAttribute(k, v) {
          this.attributes[k] = String(v);
        },
        getAttribute(k) {
          return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
        },
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        querySelector(sel) {
          if (!this._bySelector.has(sel)) {
            const child = makeEl("div");
            child._selector = sel;
            this._bySelector.set(sel, child);
            this.children.push(child);
          }
          return this._bySelector.get(sel);
        },
      };
    }
    const stylesById = new Map();
    const head = makeEl("head");
    const origAppend = head.appendChild.bind(head);
    head.appendChild = (child) => {
      if (child && child.id) stylesById.set(child.id, child);
      return origAppend(child);
    };
    document = {
      head,
      documentElement: makeEl("html"),
      activeElement: null,
      createElement: (tag) => makeEl(tag),
      getElementById: (id) => stylesById.get(id) || null,
    };

    class Button {
      constructor(label, icon, onClick, disabled, active, registerOnCreate) {
        this.label = label;
        this.icon = icon;
        this.onClick = onClick;
        this.disabled = !!disabled;
        this.active = !!active;
        this.registered = !!registerOnCreate;
        this.element = makeEl("button");
        buttons.push(this);
      }
      deregister() {
        this.registered = false;
      }
    }
    installPlaybar = () => {
      Spicetify.Playbar = { Button };
    };
    if (!opts.noPlaybar) installPlaybar();
  }

  // ── Sandbox + boot ────────────────────────────────────────────────────
  const sandbox = {
    console: consoleMock,
    Spicetify,
    localStorage: storage,
    Date: FakeDate,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
  };
  if (document) sandbox.document = document;
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(EXT_SRC, sandbox, { filename: EXT_REL });

  const api = sandbox.SpicetifyCrossfade;

  async function settle() {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  }

  return {
    sandbox,
    Spicetify,
    platform,
    api,
    Player,
    clock,
    document,
    logs,
    buttons,
    popupCalls,
    nativeCalls,
    nativeReads,
    playerCalls,
    advance,
    settle,
    fireDue,
    saved: () => JSON.parse(storage.getItem(STORAGE_KEY) || "null"),
    getNativeStore: () => (nativeStore ? Object.assign({}, nativeStore) : null),
    attachNative: (cfg) => installNative(Object.assign({ enabled: false, durationMs: 5000 }, cfg)),
    setFaults: (patch) => {
      Object.assign(faults, patch);
    },
    mutateNative: (patch) => {
      if (nativeStore) Object.assign(nativeStore, patch);
    },
    holdReads: () => {
      const gate = makeGate();
      readGate = gate;
      return () => {
        if (readGate === gate) readGate = null;
        gate.release();
      };
    },
    holdWrites: () => {
      const gate = makeGate();
      writeGate = gate;
      return () => {
        if (writeGate === gate) writeGate = null;
        gate.release();
      };
    },
    installPlaybar,
    intervalsCreated: () => intervalsCreated,
    pendingTimeouts: () => timeouts.size,
    pendingIntervals: () => intervals.size,
    rawStorage: storageMap,
  };
}

async function boot(opts) {
  const h = createHarness(opts);
  await h.settle();
  return h;
}

// Boots with native crossfade already on at 5 s and saved defaults, i.e. the
// extension is fully in sync with Spotify on startup.
function bootOn(opts = {}) {
  const merged = Object.assign(
    {
      native: { enabled: true, durationMs: 5000 },
      storage: { [STORAGE_KEY]: DEFAULT_SAVED },
    },
    opts
  );
  return boot(merged);
}

// ===========================================================================
// 1. Pure helpers
// ===========================================================================

test("pure helpers: duration clamping and rounding", () => {
  const h = createHarness({});
  const { scfClampDuration, scfClampDurationStrict } = h.api._internals;
  assert.equal(scfClampDuration(5), 5);
  assert.equal(scfClampDuration("7.4"), 7);
  assert.equal(scfClampDuration("7.6"), 8);
  assert.equal(scfClampDuration(0), 1);
  assert.equal(scfClampDuration(-9), 1);
  assert.equal(scfClampDuration(99), 12);
  assert.equal(scfClampDuration("abc", 6), 6);
  assert.equal(scfClampDuration(undefined, 6), 6);
  assert.equal(scfClampDuration(null), 1); // Number(null) === 0 -> clamped to 1
  assert.equal(scfClampDurationStrict(null, 6), 6);
  assert.equal(scfClampDurationStrict(undefined, 6), 6);
  assert.equal(scfClampDurationStrict("", 6), 6);
  assert.equal(scfClampDurationStrict("9"), 9);
});

test("pure helpers: scfNormalizeOptions keeps only enabled + durationSec", () => {
  const { scfNormalizeOptions, scfMsToSec } = createHarness({}).api._internals;
  assert.deepEqual(plain(scfNormalizeOptions(null)), { enabled: true, durationSec: 5 });
  assert.deepEqual(plain(scfNormalizeOptions({})), { enabled: true, durationSec: 5 });
  assert.deepEqual(plain(scfNormalizeOptions({ enabled: false, durationSec: "8.2" })), { enabled: false, durationSec: 8 });
  assert.deepEqual(plain(scfNormalizeOptions({ enabled: "no", durationSec: null })), { enabled: true, durationSec: 5 });
  // Keys saved by v1.0.0 are ignored and never come back.
  const legacy = scfNormalizeOptions({ enabled: true, durationSec: 7, earlyBlend: true, smartGapless: true });
  assert.deepEqual(plain(legacy), { enabled: true, durationSec: 7 });
  assert.deepEqual(Object.keys(legacy), ["enabled", "durationSec"]);
  assert.equal(scfNormalizeOptions({ durationSec: 99 }).durationSec, 12);
  assert.equal(scfNormalizeOptions({ durationSec: 0 }).durationSec, 1);

  assert.equal(scfMsToSec(12000), 12);
  assert.equal(scfMsToSec(5000), 5);
  assert.equal(scfMsToSec(2500), 3); // rounds
  assert.equal(scfMsToSec(1), 1); // clamped to the 1s floor
  assert.equal(scfMsToSec(0), 5);
  assert.equal(scfMsToSec(-100), 5);
  assert.equal(scfMsToSec(null), 5);
  assert.equal(scfMsToSec(undefined, 7), 7);
  assert.equal(scfMsToSec(999999), 12); // clamped to the 12s ceiling
});

test("pure helpers: scfAccountInfo classifies Free, Premium and unknown", () => {
  const { scfAccountInfo } = createHarness({}).api._internals;
  const unknown = { known: false, product: "", tier: "unknown", restricted: false };
  assert.deepEqual(plain(scfAccountInfo(null)), unknown);
  assert.deepEqual(plain(scfAccountInfo(undefined)), unknown);
  assert.deepEqual(plain(scfAccountInfo("free")), unknown, "a bare string is not a product state object");

  // Free is only flagged when positively recognized.
  assert.deepEqual(plain(scfAccountInfo(FREE_ACCOUNT)), { known: true, product: "free", tier: "free", restricted: true });
  assert.deepEqual(plain(scfAccountInfo({ code: 200, product: "FREE " })), { known: true, product: "free", tier: "free", restricted: true });
  assert.deepEqual(plain(scfAccountInfo({ "financial-product": "pr:free,tc:0" })), {
    known: true,
    product: "",
    tier: "free",
    restricted: true,
  });

  // Premium variants are not restricted.
  assert.deepEqual(plain(scfAccountInfo(PREMIUM_ACCOUNT)), { known: true, product: "premium", tier: "premium", restricted: false });
  assert.deepEqual(plain(scfAccountInfo({ "financial-product": "pr:premium,tc:0" })), {
    known: true,
    product: "",
    tier: "premium",
    restricted: false,
  });
  assert.deepEqual(plain(scfAccountInfo({ product: "premium-for-student" })), {
    known: true,
    product: "premium-for-student",
    tier: "premium",
    restricted: false,
  });

  // Anything we can't positively classify stays unknown and is never restricted.
  assert.deepEqual(plain(scfAccountInfo({ product: "free-tier" })), { known: true, product: "free-tier", tier: "free", restricted: true });
  assert.deepEqual(plain(scfAccountInfo({ product: "freemium" })), { known: true, product: "freemium", tier: "unknown", restricted: false });
  assert.deepEqual(plain(scfAccountInfo({ product: "open" })), { known: true, product: "open", tier: "unknown", restricted: false });
  assert.deepEqual(plain(scfAccountInfo({})), { known: true, product: "", tier: "unknown", restricted: false });
});

// ===========================================================================
// 2. Native crossfade control (SettingsAPI.playback)
// ===========================================================================

test("first run adopts the account's native duration and enables native crossfade", async () => {
  const h = await boot({ native: { enabled: true, durationMs: 12000 } });
  assert.equal(h.api.version, "1.1.0");
  assert.equal(h.api.storageKey, STORAGE_KEY);
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 12 });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 12000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 12 });
  const st = plain(await h.api.getState());
  assert.equal(st.version, "1.1.0");
  assert.equal(st.ready, true);
  assert.equal(st.native.available, true);
  assert.equal(st.native.backend, true);
  assert.equal(st.native.crossfade, true);
  assert.equal(st.native.durationMs, 12000);
  assert.equal(st.native.lastError, null);
  assert.equal(st.native.errorSource, null);
  assert.deepEqual(st.account, { known: false, product: "", tier: "unknown", restricted: false });
  assert.equal(st.lastResult, "active");
  assert.equal(typeof st.lastAppliedAt, "number");
  assert.ok(st.lastAppliedAt > 0);
  assert.ok(h.logs.some((l) => /\[Spiceify Crossfade\] ready — on, 12s, native=true, account=unknown/.test(l)));
});

test("first run defaults to 5s and turns native crossfade on", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 } });
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 5 });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 5000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 5000 });
});

test("legacy saved options from v1.0.0 are migrated to enabled + durationSec", async () => {
  const legacy = JSON.stringify({ v: 1, enabled: true, durationSec: 7, earlyBlend: true, smartGapless: true });
  const h = await boot({ native: { enabled: false, durationMs: 5000 }, storage: { [STORAGE_KEY]: legacy } });
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 7 });
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 7 }, "extra keys are dropped when options are re-saved");
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 7000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 7000 });
});

test("setOptions applies, persists and clamps the duration; unknown keys are ignored", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 } });
  h.nativeCalls.length = 0;

  let o = plain(await h.api.setOptions({ durationSec: 8 }));
  assert.deepEqual(o, { enabled: true, durationSec: 8 });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 8000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 8 });

  // Legacy toggles can't be switched back on through the debug API.
  o = plain(await h.api.setOptions({ earlyBlend: true, smartGapless: false }));
  assert.deepEqual(o, { enabled: true, durationSec: 8 });
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 8 });

  h.nativeCalls.length = 0;
  o = plain(await h.api.setOptions({ durationSec: 9, earlyBlend: true }));
  assert.deepEqual(o, { enabled: true, durationSec: 9 });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 9000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 9 });

  h.nativeCalls.length = 0;
  o = plain(await h.api.setOptions({ durationSec: 99 }));
  assert.equal(o.durationSec, 12);
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 12000 },
    { field: "crossfade", value: true },
  ]);

  h.nativeCalls.length = 0;
  o = plain(await h.api.setOptions({ durationSec: 0 }));
  assert.equal(o.durationSec, 1);
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 1000 },
    { field: "crossfade", value: true },
  ]);

  h.nativeCalls.length = 0;
  o = plain(await h.api.setOptions({ durationSec: "abc" }));
  assert.equal(o.durationSec, 5, "unparseable duration falls back to the 5s default");
  assert.equal(h.saved().durationSec, 5);
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 5000 },
    { field: "crossfade", value: true },
  ]);
});

test("turning crossfade off writes only the toggle; turning it on rewrites duration first", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 } });
  h.nativeCalls.length = 0;

  const off = plain(await h.api.setOptions({ enabled: false }));
  assert.deepEqual(off, { enabled: false, durationSec: 5 });
  assert.deepEqual(h.nativeCalls, [{ field: "crossfade", value: false }]);
  assert.deepEqual(h.getNativeStore(), { crossfade: false, ms: 5000 });
  assert.deepEqual(h.saved(), { v: 1, enabled: false, durationSec: 5 });
  let st = plain(await h.api.getState());
  assert.equal(st.native.crossfade, false);
  assert.equal(st.native.durationMs, 5000);
  assert.equal(st.lastResult, "disabled");

  h.nativeCalls.length = 0;
  await h.api.setOptions({ enabled: true, durationSec: 6 });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 6000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 6000 });
});

test("saved options are restored and re-applied on startup", async () => {
  const h = await boot({
    native: { enabled: false, durationMs: 5000 },
    storage: { [STORAGE_KEY]: JSON.stringify({ v: 1, enabled: true, durationSec: 7 }) },
  });
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 7 });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 7000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 7000 });
});

test("saved 'disabled' leaves Spotify's native setting untouched at startup", async () => {
  const h = await boot({
    native: { enabled: true, durationMs: 12000 },
    storage: { [STORAGE_KEY]: JSON.stringify({ enabled: false, durationSec: 4 }) },
  });
  assert.equal(h.nativeCalls.length, 0);
  assert.deepEqual(plain(h.api.getOptions()), { enabled: false, durationSec: 4 });
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 12000 });
  const st = plain(await h.api.getState());
  assert.equal(st.native.crossfade, true, "Spotify's real value is reported, not Spiceify's off switch");
  assert.equal(st.lastResult, "disabled");
});

test("corrupted saved JSON is ignored with a log line and defaults are adopted", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 6000 }, storage: { [STORAGE_KEY]: "{not json" } });
  assert.equal(h.api.getOptions().durationSec, 6);
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 6000 },
    { field: "crossfade", value: true },
  ]);
  assert.ok(
    h.logs.some((l) => /ignoring unreadable saved options/.test(l)),
    "expected a log about unreadable saved options"
  );
});

test("native settings unavailable: graceful no-op, no stale error, lastResult native-unavailable", async () => {
  const h = await boot({ native: null });
  let st = plain(await h.api.getState());
  assert.equal(st.ready, true);
  assert.equal(st.pendingAdopt, true, "first run keeps adoption open while native settings are missing");
  assert.equal(st.native.available, false);
  assert.equal(st.native.backend, false);
  assert.equal(st.native.crossfade, null);
  assert.equal(st.native.durationMs, null);
  assert.equal(st.native.lastError, null);
  assert.equal(st.lastResult, "native-unavailable");
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 5 });
  assert.equal(h.saved(), null, "defaults are not persisted while adoption is pending");

  assert.equal(await h.api.applyNative(), false);
  st = plain(await h.api.getState());
  assert.equal(st.native.available, false);
  assert.equal(st.native.lastError, null, "unavailability is not reported as a write error");
  assert.equal(st.lastResult, "native-unavailable");

  assert.deepEqual(plain(await h.api.setOptions({ durationSec: 9 })), { enabled: true, durationSec: 9 });
  assert.equal(h.saved().durationSec, 9);
  st = plain(await h.api.getState());
  assert.equal(st.pendingAdopt, false, "an explicit choice ends adoption");
  assert.equal(st.lastResult, "native-unavailable");

  h.advance(60000);
  assert.equal(h.playerCalls.next, 0, "no native engine means no track manipulation either");
  assert.equal(h.intervalsCreated(), 0);
});

test("without a native engine, pending defaults are saved once the startup retries give up", async () => {
  const h = await boot({ native: null });
  assert.equal(h.saved(), null);
  for (let i = 0; i < 22; i++) {
    h.advance(1500, 250);
    await h.settle();
  }
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 5 });
  const st = plain(await h.api.getState());
  assert.equal(st.pendingAdopt, false);
  assert.equal(st.native.available, false);
  assert.equal(st.native.lastError, null);
  assert.equal(st.lastResult, "native-unavailable");
});

test("first run: native settings that load after init are adopted, not overwritten", async () => {
  const h = await boot({ native: null });
  assert.equal(plain(await h.api.getState()).pendingAdopt, true);
  assert.equal(h.saved(), null);
  assert.equal(h.nativeCalls.length, 0);

  // Spotify's playback settings show up a moment after the extension loads.
  h.attachNative({ enabled: true, durationMs: 12000 });
  h.advance(1500, 250); // retryNative timer reads the account's settings
  await h.settle(); // adopt 12 s, persist, applyNative completes
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 12 });
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 12 });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 12000 },
    { field: "crossfade", value: true },
  ]);
  const st = plain(await h.api.getState());
  assert.equal(st.pendingAdopt, false);
  assert.equal(st.native.available, true);
  assert.equal(st.native.crossfade, true);
  assert.equal(st.native.durationMs, 12000);
  assert.equal(st.native.lastError, null);
  assert.equal(st.lastResult, "active");
  assert.ok(h.logs.some((l) => /native crossfade on @ 12000ms/.test(l)));
});

test("first run: a debug read (or open panel) before the retry fires does not cancel adoption", async () => {
  const h = await boot({ native: null });
  h.attachNative({ enabled: false, durationMs: 7000 });
  // getState()/openPanel() call syncNative(), which marks native available early.
  const early = plain(await h.api.getState());
  assert.equal(early.native.available, true);
  assert.equal(early.pendingAdopt, true);
  assert.equal(early.native.crossfade, false);
  assert.equal(early.native.durationMs, 7000);
  assert.equal(early.lastResult, "native-off");
  assert.equal(h.saved(), null);

  h.advance(1500, 250);
  await h.settle();
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 7 });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 7000 },
    { field: "crossfade", value: true },
  ]);
  const st = plain(await h.api.getState());
  assert.equal(st.pendingAdopt, false);
  assert.equal(st.lastResult, "active");
});

test("restored options are applied once late native settings appear, even if a read sees them first", async () => {
  const h = await boot({
    native: null,
    storage: { [STORAGE_KEY]: JSON.stringify({ v: 1, enabled: true, durationSec: 7 }) },
  });
  let st = plain(await h.api.getState());
  assert.equal(st.native.available, false);
  assert.equal(st.pendingAdopt, false);
  assert.equal(st.pendingApply, true, "the owed write is tracked");
  assert.equal(h.nativeCalls.length, 0);

  // Native settings show up, and a debug read / open panel runs before the retry timer.
  h.attachNative({ enabled: false, durationMs: 5000 });
  st = plain(await h.api.getState());
  assert.equal(st.native.available, true);
  assert.equal(st.native.crossfade, false);
  assert.equal(st.native.durationMs, 5000);
  assert.equal(st.pendingApply, true, "the read must not cancel the owed write");
  assert.equal(st.lastResult, "native-off");
  assert.equal(h.nativeCalls.length, 0, "reading alone does not write");

  h.advance(1500, 250);
  await h.settle();
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 7000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 7000 });
  st = plain(await h.api.getState());
  assert.equal(st.pendingApply, false);
  assert.equal(st.native.crossfade, true);
  assert.equal(st.lastResult, "active");
  assert.ok(st.lastAppliedAt > 0);
  assert.ok(h.logs.some((l) => /native crossfade on @ 7000ms/.test(l)));
});

test("restored 'disabled' with late native settings leaves Spotify's setting untouched", async () => {
  const h = await boot({
    native: null,
    storage: { [STORAGE_KEY]: JSON.stringify({ v: 1, enabled: false, durationSec: 4 }) },
  });
  let st = plain(await h.api.getState());
  assert.equal(st.pendingApply, false, "nothing is owed while disabled");
  assert.equal(st.pendingAdopt, false);
  assert.equal(h.saved().enabled, false);

  h.attachNative({ enabled: true, durationMs: 12000 });
  h.advance(1500, 250);
  await h.settle();
  assert.equal(h.nativeCalls.length, 0);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 12000 }, "Spotify's real value is untouched");
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "disabled");
  assert.equal(st.native.crossfade, true);
  assert.equal(st.options.enabled, false);
});

test("first run: an explicit choice before native settings load is never overwritten", async () => {
  const h = await boot({ native: null });
  await h.api.setOptions({ durationSec: 8 });
  assert.equal(h.saved().durationSec, 8);
  h.attachNative({ enabled: true, durationMs: 12000 });
  h.advance(1500, 250);
  await h.settle();
  assert.equal(h.api.getOptions().durationSec, 8);
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 8000 },
    { field: "crossfade", value: true },
  ]);
  const st = plain(await h.api.getState());
  assert.equal(st.pendingAdopt, false);
  assert.equal(st.lastResult, "active");
});

test("a failed native write is caught, logged readably and reported as native-off", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 }, writeError: "RPC rejected" });
  let st = plain(await h.api.getState());
  assert.equal(st.ready, true);
  assert.equal(st.native.available, true);
  assert.equal(st.native.lastError, "RPC rejected");
  assert.equal(st.native.errorSource, "write");
  assert.equal(st.native.crossfade, false, "native toggle never became true");
  assert.equal(h.getNativeStore().crossfade, false);
  assert.deepEqual(st.options, { enabled: true, durationSec: 5 });
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 5 }, "user intent is still saved");
  assert.equal(st.lastResult, "native-off");
  assert.ok(
    h.logs.some((l) => l === "[Spiceify Crossfade] could not apply native crossfade settings RPC rejected"),
    "expected a readable error line"
  );

  assert.equal(await h.api.applyNative(), false);
  h.advance(60000);
  assert.equal(h.playerCalls.next, 0);
  assert.equal(h.intervalsCreated(), 0);
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "native-off");
});

test("a write error survives later successful reads and clears when a write succeeds", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 }, writeError: "RPC rejected" });
  let st = plain(await h.api.getState()); // fresh read, same write error underneath
  assert.equal(st.native.lastError, "RPC rejected");
  assert.equal(st.native.errorSource, "write");
  st = plain(await h.api.getState());
  assert.equal(st.native.lastError, "RPC rejected", "reads must not hide a failed write");

  // Spotify accepts writes again: reads alone keep the stale write error…
  h.setFaults({ writeError: null });
  st = plain(await h.api.getState());
  assert.equal(st.native.lastError, "RPC rejected");

  // …until the extension actually manages to write.
  assert.equal(await h.api.applyNative(), true);
  st = plain(await h.api.getState());
  assert.equal(st.native.lastError, null);
  assert.equal(st.native.errorSource, null);
  assert.equal(st.lastResult, "active");
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 5000 });
});

test("rapid option changes are written in order and the final state wins", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 } });
  await h.settle();
  h.nativeCalls.length = 0;

  const release = h.holdWrites();
  const p1 = h.api.setOptions({ enabled: false }); // starts writing crossfade=false, held mid-flight
  await h.settle();
  assert.deepEqual(h.nativeCalls, [{ field: "crossfade", value: false }]);

  const p2 = h.api.setOptions({ enabled: true, durationSec: 8 }); // must wait for the first write
  await h.settle();
  assert.deepEqual(h.nativeCalls, [{ field: "crossfade", value: false }], "second write does not interleave");

  release();
  await Promise.all([p1, p2]);
  await h.settle();
  assert.deepEqual(h.nativeCalls, [
    { field: "crossfade", value: false },
    { field: "ms", value: 8000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 8000 });
  const st = plain(await h.api.getState());
  assert.deepEqual(st.options, { enabled: true, durationSec: 8 });
  assert.equal(st.native.crossfade, true);
  assert.equal(st.native.durationMs, 8000);
  assert.equal(st.native.lastError, null);
  assert.equal(st.lastResult, "active");
});

test("a settings read that was in flight during a write can't overwrite the newer state", async () => {
  // Reproduces the live race: the toggle-off write resolves while a fresh read
  // (started before it) still carries the old crossfade=true / 5000 ms values.
  const h = await boot({ native: { enabled: false, durationMs: 5000 } });
  await h.settle();
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 5000 });

  const release = h.holdReads();
  const staleRead = h.api.getState(); // captures crossfade=true, ms=5000, then waits
  await h.settle();

  await h.api.setOptions({ enabled: false }); // write is not gated and wins the race
  assert.deepEqual(h.getNativeStore(), { crossfade: false, ms: 5000 });

  release();
  const st = plain(await staleRead);
  assert.deepEqual(st.options, { enabled: false, durationSec: 5 });
  assert.equal(st.native.crossfade, false, "stale read must not clobber the newer write");
  assert.equal(st.native.durationMs, 5000);

  const fresh = plain(await h.api.getState());
  assert.equal(fresh.native.crossfade, false, "a read issued after the write reports the new value");
});

test("native read failure falls back to the default duration without crashing startup", async () => {
  const h = await boot({ native: { enabled: true, durationMs: 12000 }, readError: "settings timeout" });
  const st = plain(await h.api.getState());
  assert.equal(st.ready, true);
  assert.equal(st.native.available, true);
  assert.match(st.native.lastError, /settings timeout/);
  assert.equal(st.native.errorSource, "read");
  assert.equal(st.options.durationSec, 5);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 5000 });
  assert.equal(st.native.crossfade, true);
  assert.equal(st.lastResult, "active");
});

test("local prefs mode (no backend RPC) is reported as non-backend but still works", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 }, backend: false });
  const st = plain(await h.api.getState());
  assert.equal(st.native.available, true);
  assert.equal(st.native.backend, false);
  assert.equal(st.native.crossfade, true);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 5000 });
});

// ===========================================================================
// 3. Account tier + status (honest Free account reporting)
// ===========================================================================

test("Free account: settings are still saved, status is account-free and the warning is logged", async () => {
  const h = await boot({
    native: { enabled: true, durationMs: 12000 },
    account: FREE_ACCOUNT,
    storage: { [STORAGE_KEY]: JSON.stringify({ enabled: true, durationSec: 12 }) },
  });
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 12 });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 12000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 12000 }, "the account setting is really written");
  const st = plain(await h.api.getState());
  assert.deepEqual(st.account, { known: true, product: "free", tier: "free", restricted: true });
  assert.equal(st.native.crossfade, true);
  assert.equal(st.native.durationMs, 12000);
  assert.equal(st.native.lastError, null);
  assert.equal(st.lastResult, "account-free");
  assert.equal(h.api.checkNow(), "account-free");
  assert.ok(
    h.logs.some((l) => /Spotify account is Free/.test(l) && /never skips tracks/.test(l)),
    "expected the Free-tier explanation in the logs"
  );
  assert.ok(h.logs.some((l) => /ready — on, 12s, native=true, account=free/.test(l)));
  assert.equal(h.playerCalls.next, 0);
  assert.equal(h.intervalsCreated(), 0);
});

test("Premium account: native crossfade reports active and logs the tier", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 }, account: PREMIUM_ACCOUNT });
  const st = plain(await h.api.getState());
  assert.deepEqual(st.account, { known: true, product: "premium", tier: "premium", restricted: false });
  assert.equal(st.native.crossfade, true);
  assert.equal(st.lastResult, "active");
  assert.equal(h.api.checkNow(), "active");
  assert.ok(h.logs.some((l) => /Spotify account is Premium/.test(l)));
});

test("account tier is re-read live: free ↔ premium ↔ unknown", async () => {
  const h = await bootOn();
  assert.equal(h.api.checkNow(), "active");
  assert.equal(h.logs.some((l) => /Spotify account is Free/.test(l)), false);

  h.platform.initialProductState = { product: "free", "financial-product": "pr:free,tc:0" };
  assert.equal(h.api.checkNow(), "account-free");
  assert.equal(h.logs.filter((l) => /Spotify account is Free/.test(l)).length, 1, "logs once per tier change");
  assert.equal(h.api.checkNow(), "account-free");
  assert.equal(h.logs.filter((l) => /Spotify account is Free/.test(l)).length, 1, "no log spam on repeated checks");
  assert.deepEqual(plain((await h.api.getState()).account), { known: true, product: "free", tier: "free", restricted: true });

  h.platform.initialProductState = PREMIUM_ACCOUNT;
  assert.equal(h.api.checkNow(), "active");
  assert.equal(h.logs.some((l) => /Spotify account is Premium/.test(l)), true);

  delete h.platform.initialProductState;
  assert.equal(h.api.checkNow(), "active", "unknown tier is not treated as restricted");
  assert.equal(plain((await h.api.getState()).account).known, false);
});

test("outcome priority: native-off and disabled beat account-free", async () => {
  const h = await boot({
    native: { enabled: false, durationMs: 5000 },
    account: FREE_ACCOUNT,
  });
  assert.equal(h.api.checkNow(), "account-free");

  await h.api.setOptions({ enabled: false });
  assert.deepEqual(h.getNativeStore(), { crossfade: false, ms: 5000 });
  assert.equal(h.api.checkNow(), "disabled");
  assert.equal(plain(await h.api.getState()).lastResult, "disabled");

  await h.api.setOptions({ enabled: true });
  assert.equal(h.api.checkNow(), "account-free");

  h.mutateNative({ crossfade: false }); // turned off elsewhere
  const st = plain(await h.api.getState());
  assert.equal(st.native.crossfade, false);
  assert.equal(st.lastResult, "native-off");
});

// ===========================================================================
// 4. No skipping, no polling, no Player dependency
// ===========================================================================

test("never registers timers/listeners or calls Player.next() during playback", async () => {
  const h = await bootOn({ account: PREMIUM_ACCOUNT });
  assert.equal(h.intervalsCreated(), 0);
  assert.equal(h.pendingIntervals(), 0);
  assert.equal(h.pendingTimeouts(), 0);

  // The Player spy reports "5 s left on a 60 s track" on every read. Walk a
  // full track duration through the (real-time) fake clock; nothing may happen.
  h.advance(70000, 100);
  assert.equal(h.intervalsCreated(), 0, "no polling interval");
  assert.equal(h.pendingTimeouts(), 0, "no deferred work");
  assert.equal(h.playerCalls.next, 0, "Player.next() must never be called");
  assert.equal(h.playerCalls.listeners, 0, "no Player listeners");
  assert.equal(h.playerCalls.isPlaying, 0);
  assert.equal(h.playerCalls.getProgress, 0);
  assert.equal(h.playerCalls.play, 0);
  assert.equal(h.playerCalls.pause, 0);
  assert.equal(h.playerCalls.seek, 0);

  const st = plain(await h.api.getState());
  assert.equal(st.lastResult, "active");
  assert.equal(st.native.crossfade, true);
  assert.equal(st.native.durationMs, 5000);
});

test("works without Spicetify.Player at all (the extension only needs Platform)", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 }, noPlayer: true });
  assert.equal(h.sandbox.Spicetify.Player, undefined);
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 5000 },
    { field: "crossfade", value: true },
  ]);
  const st = plain(await h.api.getState());
  assert.equal(st.ready, true);
  assert.equal(st.native.crossfade, true);
  assert.equal(st.lastResult, "active");
  assert.equal(h.logs.some((l) => /init failed/.test(l)), false);
});

// ===========================================================================
// 5. Playbar button + panel (tiny DOM stub)
// ===========================================================================

test("playbar button and panel: two controls only, native status, toggle and slider", async () => {
  const h = await boot({ dom: true, native: { enabled: false, durationMs: 5000 } });
  assert.equal(h.buttons.length, 1);
  const btn = h.buttons[0];
  assert.equal(btn.label, "Spiceify Crossfade — on · 5 s");
  assert.equal(btn.active, true);
  assert.equal(btn.registered, true);
  assert.equal(btn.disabled, false);
  assert.equal(btn.element.getAttribute("aria-label"), "Spiceify Crossfade — on · 5 s");
  assert.match(btn.icon, /^<svg[\s\S]*<\/svg>$/);

  await btn.onClick();
  assert.equal(h.popupCalls.length, 1);
  const cfg = h.popupCalls[0];
  assert.equal(cfg.title, "Spiceify Crossfade");
  assert.equal(cfg.isLarge, false);
  const root = cfg.content;
  assert.equal(root.className, "scf-wrap");
  assert.ok(root.innerHTML.includes("never skips tracks"));
  assert.equal((root.innerHTML.match(/data-scf-toggle=/g) || []).length, 1, "only the Enable crossfade switch exists");
  assert.equal(/earlyBlend|smartGapless|Start blending early|Keep albums gapless/.test(root.innerHTML), false);

  const styleEl = h.document.getElementById("spiceify-crossfade-styles");
  assert.ok(styleEl, "panel stylesheet injected");
  assert.ok(styleEl.textContent.includes(".scf-switch.on"));
  assert.ok(styleEl.textContent.includes(".scf-status.warn"));
  assert.equal(h.document.head.children.filter((c) => c.tagName === "STYLE").length, 1);

  const status = root.querySelector("[data-scf-status]");
  const statusText = root.querySelector("[data-scf-status-text]");
  assert.equal(status.className, "scf-status");
  assert.equal(statusText.textContent, "Native crossfade is active · 5 s overlap");

  const enabledBtn = root.querySelector('[data-scf-toggle="enabled"]');
  assert.equal(enabledBtn.classList.contains("on"), true);
  assert.equal(enabledBtn.getAttribute("aria-checked"), "true");
  assert.equal(enabledBtn.disabled, false);

  const range = root.querySelector("[data-scf-duration]");
  const durationValue = root.querySelector("[data-scf-duration-value]");
  const durationSection = root.querySelector("[data-scf-duration-section]");
  assert.equal(range.value, "5");
  assert.equal(range.disabled, false);
  assert.ok(range.style.background.includes("linear-gradient"));
  assert.equal(durationValue.textContent, "5");
  assert.equal(durationSection.classList.contains("scf-muted"), false);

  // Turn crossfade off through the panel toggle.
  h.nativeCalls.length = 0;
  enabledBtn.dispatch("click");
  await h.settle();
  assert.deepEqual(h.nativeCalls, [{ field: "crossfade", value: false }]);
  assert.equal(h.api.getOptions().enabled, false);
  assert.deepEqual(h.saved(), { v: 1, enabled: false, durationSec: 5 });
  assert.equal(enabledBtn.classList.contains("on"), false);
  assert.equal(enabledBtn.getAttribute("aria-checked"), "false");
  assert.match(statusText.textContent, /^Crossfade is off/);
  assert.equal(status.className, "scf-status off");
  assert.equal(durationSection.classList.contains("scf-muted"), true);
  assert.equal(btn.label, "Spiceify Crossfade — off");
  assert.equal(btn.element.getAttribute("aria-label"), "Spiceify Crossfade — off");
  assert.equal(btn.active, false);

  // Turn it back on.
  h.nativeCalls.length = 0;
  enabledBtn.dispatch("click");
  await h.settle();
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 5000 },
    { field: "crossfade", value: true },
  ]);
  assert.equal(statusText.textContent, "Native crossfade is active · 5 s overlap");
  assert.equal(status.className, "scf-status");
  assert.equal(btn.label, "Spiceify Crossfade — on · 5 s");
  assert.equal(btn.element.getAttribute("aria-label"), "Spiceify Crossfade — on · 5 s");
  assert.equal(btn.active, true);
  assert.equal(durationSection.classList.contains("scf-muted"), false);

  // Drag the duration slider: input previews, change commits.
  h.nativeCalls.length = 0;
  range.value = "9";
  range.dispatch("input");
  assert.equal(durationValue.textContent, "9");
  assert.ok(range.style.background.includes("72.727"), "range fill tracks the dragged value: " + range.style.background);
  assert.equal(h.api.getOptions().durationSec, 5, "input alone does not commit");
  range.dispatch("change");
  await h.settle();
  assert.equal(h.api.getOptions().durationSec, 9);
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 9000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 9 });
  assert.equal(durationValue.textContent, "9");
  assert.equal(btn.label, "Spiceify Crossfade — on · 9 s");
  assert.equal(range.value, "9");

  // Reopening builds a fresh panel from current options and reuses the stylesheet.
  await h.api.openPanel();
  assert.equal(h.popupCalls.length, 2);
  assert.equal(h.document.head.children.filter((c) => c.tagName === "STYLE").length, 1);
  const root2 = h.popupCalls[1].content;
  assert.equal(root2.querySelector("[data-scf-duration-value]").textContent, "9");
  assert.equal(root2.querySelector("[data-scf-status-text]").textContent, "Native crossfade is active · 9 s overlap");
  assert.equal(root2.querySelector('[data-scf-toggle="enabled"]').classList.contains("on"), true);
});

test("Free account: panel warns honestly, playbar is not highlighted, no skip is promised", async () => {
  const h = await boot({
    dom: true,
    native: { enabled: true, durationMs: 12000 },
    account: FREE_ACCOUNT,
    storage: { [STORAGE_KEY]: JSON.stringify({ enabled: true, durationSec: 12 }) },
  });
  assert.equal(h.buttons.length, 1);
  const btn = h.buttons[0];
  assert.equal(btn.label, "Spiceify Crossfade — on · 12 s · Spotify Free won't overlap");
  assert.equal(btn.element.getAttribute("aria-label"), "Spiceify Crossfade — on · 12 s · Spotify Free won't overlap");
  assert.equal(btn.active, false, "nothing will actually overlap on this account");
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 12000 });

  await btn.onClick();
  const root = h.popupCalls[0].content;
  const status = root.querySelector("[data-scf-status]");
  const statusText = root.querySelector("[data-scf-status-text]");
  assert.equal(status.className, "scf-status warn");
  assert.equal(
    statusText.textContent,
    "Spotify Free account — native crossfade is saved (12 s), but Spotify's engine doesn't overlap songs on Free accounts, so tracks change at their normal end. Spiceify never skips tracks early."
  );
  const enabledBtn = root.querySelector('[data-scf-toggle="enabled"]');
  assert.equal(enabledBtn.classList.contains("on"), true);
  assert.equal(root.querySelector("[data-scf-duration-value]").textContent, "12");
  assert.equal(h.api.checkNow(), "account-free");

  // Turning it off shows the normal "off" state…
  enabledBtn.dispatch("click");
  await h.settle();
  assert.equal(enabledBtn.classList.contains("on"), false);
  assert.equal(status.className, "scf-status off");
  assert.match(statusText.textContent, /^Crossfade is off/);
  assert.equal(btn.label, "Spiceify Crossfade — off");
  assert.equal(btn.active, false);
  assert.deepEqual(h.getNativeStore(), { crossfade: false, ms: 12000 });

  // …and back on returns to the honest warning (still no highlight).
  h.nativeCalls.length = 0;
  enabledBtn.dispatch("click");
  await h.settle();
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 12000 },
    { field: "crossfade", value: true },
  ]);
  assert.equal(status.className, "scf-status warn");
  assert.match(statusText.textContent, /Spotify Free account — native crossfade is saved \(12 s\)/);
  assert.equal(btn.label, "Spiceify Crossfade — on · 12 s · Spotify Free won't overlap");
  assert.equal(btn.active, false);
});

test("Premium account: panel and playbar show the active, highlighted state", async () => {
  const h = await boot({ dom: true, native: { enabled: false, durationMs: 5000 }, account: PREMIUM_ACCOUNT });
  const btn = h.buttons[0];
  assert.equal(btn.label, "Spiceify Crossfade — on · 5 s");
  assert.equal(btn.active, true);

  await btn.onClick();
  const root = h.popupCalls[0].content;
  const status = root.querySelector("[data-scf-status]");
  assert.equal(status.className, "scf-status");
  assert.equal(root.querySelector("[data-scf-status-text]").textContent, "Native crossfade is active · 5 s overlap · Spotify Premium");
  assert.equal(h.api.checkNow(), "active");
});

test("panel + button show an explicit error state when native settings are unavailable", async () => {
  const h = await boot({ dom: true, native: null });
  assert.equal(h.buttons.length, 1);
  const btn = h.buttons[0];
  assert.equal(btn.label, "Spiceify Crossfade — native engine unavailable");
  assert.equal(btn.active, false);

  await btn.onClick();
  assert.equal(h.popupCalls.length, 1);
  const root = h.popupCalls[0].content;
  const status = root.querySelector("[data-scf-status]");
  assert.match(status.className, /scf-status/);
  assert.match(status.className, /err/);
  assert.match(root.querySelector("[data-scf-status-text]").textContent, /aren't available/);

  const enabledBtn = root.querySelector('[data-scf-toggle="enabled"]');
  const range = root.querySelector("[data-scf-duration]");
  assert.equal(enabledBtn.disabled, true);
  assert.equal(range.disabled, true);

  h.nativeCalls.length = 0;
  enabledBtn.dispatch("click");
  await h.settle();
  assert.equal(h.api.getOptions().enabled, true, "clicks are ignored while unavailable");
  assert.equal(h.nativeCalls.length, 0);
});

test("panel reports apply failures with the error and the real native state", async () => {
  const h = await boot({ dom: true, native: { enabled: false, durationMs: 5000 }, writeError: "RPC rejected" });
  const btn = h.buttons[0];
  assert.equal(btn.label, "Spiceify Crossfade — not applied · open panel");
  assert.equal(btn.active, false);

  await h.api.openPanel();
  const root = h.popupCalls[0].content;
  const status = root.querySelector("[data-scf-status]");
  const text = root.querySelector("[data-scf-status-text]");
  assert.match(status.className, /^scf-status/);
  assert.match(status.className, /err/);
  assert.equal(
    text.textContent,
    "Couldn't apply Spotify's crossfade settings — RPC rejected. Spotify's native crossfade is still off; toggle crossfade off and on to retry."
  );
  assert.equal(root.querySelector('[data-scf-toggle="enabled"]').classList.contains("on"), true, "wanted state stays visible");
  assert.equal(plain(await h.api.getState()).lastResult, "native-off");
});

test("panel reports native read failures distinctly from write failures", async () => {
  const h = await boot({ dom: true, native: { enabled: false, durationMs: 5000 }, readError: "settings timeout" });
  // Startup write succeeded before the read fault, so the toggle is really on.
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 5000 });
  await h.api.openPanel();
  const root = h.popupCalls[0].content;
  const status = root.querySelector("[data-scf-status]");
  const text = root.querySelector("[data-scf-status-text]");
  assert.match(status.className, /err/);
  assert.equal(
    text.textContent,
    "Couldn't read Spotify's crossfade settings — settings timeout. Spotify's native crossfade is still on; toggle crossfade off and on to retry."
  );
});

test("panel flags crossfade turned off outside Spiceify and updates the playbar button", async () => {
  const h = await boot({ dom: true, native: { enabled: true, durationMs: 5000 } });
  const btn = h.buttons[0];
  assert.equal(btn.label, "Spiceify Crossfade — on · 5 s");
  assert.equal(btn.active, true);

  h.mutateNative({ crossfade: false }); // user flipped the native toggle elsewhere
  await h.api.openPanel();
  const root = h.popupCalls[0].content;
  const status = root.querySelector("[data-scf-status]");
  const text = root.querySelector("[data-scf-status-text]");
  assert.match(status.className, /err/);
  assert.match(text.textContent, /currently off even though Spiceify Crossfade is enabled/);
  assert.equal(btn.label, "Spiceify Crossfade — not applied · open panel");
  assert.equal(btn.element.getAttribute("aria-label"), "Spiceify Crossfade — not applied · open panel");
  assert.equal(btn.active, false);
});

// ===========================================================================
// 6. Lifecycle
// ===========================================================================

test("stop() deregisters the button, frees the double-load guard and reports stopped", async () => {
  const h = await bootOn({ dom: true });
  assert.equal(h.buttons.length, 1);
  assert.equal(h.buttons[0].registered, true);
  h.api.stop();
  assert.equal(h.sandbox.__spiceifyCrossfadeActive, false);
  assert.equal(h.buttons[0].registered, false);
  assert.equal(h.api.checkNow(), "stopped");
  assert.equal(plain(await h.api.getState()).lastResult, "stopped");
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 5 }, "saved options survive stop()");
  assert.equal(h.playerCalls.next, 0);
});

test("loading the script twice in the same window does not duplicate writes or buttons", async () => {
  const h = await bootOn({ dom: true });
  assert.equal(h.nativeCalls.length, 2);
  assert.equal(h.buttons.length, 1);
  vm.runInContext(EXT_SRC, h.sandbox, { filename: EXT_REL });
  await h.settle();
  assert.equal(h.nativeCalls.length, 2, "no duplicate native writes");
  assert.equal(h.buttons.length, 1, "no duplicate playbar button");
  assert.equal(plain(await h.api.getState()).ready, true);
});

test("waits for Spicetify.Platform to appear before starting, then initializes", async () => {
  const h = createHarness({ noPlatformInitially: true, native: { enabled: false, durationMs: 5000 } });
  await h.settle();
  assert.equal(h.nativeCalls.length, 0, "engine must not start before Spicetify.Platform exists");
  assert.equal(typeof h.api.getState, "function");

  h.Spicetify.Platform = h.platform;
  h.advance(200, 100); // waitForSpicetify poll fires
  await h.settle();

  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 5000 },
    { field: "crossfade", value: true },
  ]);
  const st = plain(await h.api.getState());
  assert.equal(st.ready, true);
  assert.equal(st.native.crossfade, true);
  assert.equal(st.lastResult, "active");
});

test("playbar button retries attaching until Spicetify.Playbar.Button exists, and stop() cancels it", async () => {
  const h = await bootOn({ dom: true, noPlaybar: true });
  assert.equal(h.buttons.length, 0);
  assert.equal(h.pendingTimeouts(), 1, "attach retry is scheduled while the playbar isn't ready");

  h.installPlaybar();
  h.advance(500, 100);
  await h.settle();
  assert.equal(h.buttons.length, 1);
  assert.equal(h.buttons[0].label, "Spiceify Crossfade — on · 5 s");
  assert.equal(h.buttons[0].active, true);

  // A second instance that is stopped before the playbar appears never attaches.
  const h2 = await bootOn({ dom: true, noPlaybar: true });
  h2.api.stop();
  h2.installPlaybar();
  h2.advance(1500, 100);
  await h2.settle();
  assert.equal(h2.buttons.length, 0);
});

// ---------------------------------------------------------------------------

(async () => {
  for (const t of registered) {
    try {
      await t.fn();
      passed += 1;
      console.log("  ok    " + t.name);
    } catch (e) {
      failures.push({ name: t.name, error: e });
      const stack = e && e.stack ? e.stack.split("\n").slice(0, 8).join("\n          ") : String(e);
      console.error("  FAIL  " + t.name + "\n          " + stack);
    }
  }
  console.log("");
  if (failures.length) {
    console.error("✗ " + failures.length + " failed, " + passed + " passed");
    process.exit(1);
  }
  console.log("✓ all " + passed + " tests passed");
})();
