#!/usr/bin/env node
/**
 * Spiceify Crossfade — headless tests (zero dependencies).
 *
 * Loads the real extension source in a Node VM with a mocked Spicetify
 * runtime:
 *   - Platform.SettingsAPI.playback.audioCrossfade / audioCrossfadeMs
 *     (promise-based getValue/setValue backed by a fake native settings store)
 *   - Platform.PlayerAPI.getQueue() -> { queued, nextUp }
 *   - Player (isPlaying/getProgress/getDuration/next/getRepeat/data/events)
 *   - fake clock + timers, localStorage and (optionally) a tiny DOM stub
 *     for the playbar button and PopupModal panel.
 *
 * Covers: duration/option normalization, native crossfade writes and
 * failures, startup adoption/restore, early-blend trigger rules (window,
 * pause, seek guard, replay, repeat, gapless albums, end of queue, short
 * and non-track items), next() failure retry, stop(), double-load guard,
 * playbar button state, panel toggles/slider/status and deferred startup.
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

let passed = 0;
const failures = [];
const registered = [];

function test(name, fn) {
  registered.push({ name, fn });
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Mock track factory
// ---------------------------------------------------------------------------

function makeTrack(id, opts = {}) {
  const albumId = opts.albumId !== undefined ? opts.albumId : "alb-" + id;
  const durationMs = opts.durationMs !== undefined ? opts.durationMs : 60000;
  const item = {
    type: "track",
    uri: opts.uri || "spotify:track:" + id,
    name: "Track " + id,
    duration: { milliseconds: durationMs },
    album: { type: "album", uri: albumId ? "spotify:album:" + albumId : "", name: "Album " + albumId },
    metadata: {
      title: "Track " + id,
      album_uri: albumId ? "spotify:album:" + albumId : "",
      duration: String(durationMs),
    },
  };
  if (opts.noAlbum) delete item.album;
  return item;
}

const DEFAULT_SAVED = JSON.stringify({ v: 1, enabled: true, durationSec: 5, earlyBlend: true, smartGapless: true });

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

  // ── Fake queue + player ───────────────────────────────────────────────
  const queue = {
    queued: (opts.queued || []).slice(),
    nextUp: (opts.nextUp !== undefined ? opts.nextUp : [makeTrack("b")]).slice(),
  };
  const queueKnown = opts.queueKnown !== false;

  const ps = { isPaused: true, timestamp: clock.now, positionAsOfTimestamp: 0, item: null };
  const playerListeners = new Map();
  const nextCalls = [];
  const nextAttempts = { count: 0 };
  let nextThrowsLeft = opts.nextThrows || 0;
  const autoAdvance = opts.autoAdvance !== false;
  let repeatState = opts.repeat || 0;

  function playerProgress() {
    return (ps.isPaused ? 0 : clock.now - ps.timestamp) + ps.positionAsOfTimestamp;
  }

  let isPlayingThrows = 0;
  const Player = {
    get data() {
      return ps.item ? { item: ps.item } : null;
    },
    isPlaying: () => {
      if (isPlayingThrows > 0) {
        isPlayingThrows -= 1;
        throw new Error("player state not ready");
      }
      return !ps.isPaused;
    },
    getProgress: playerProgress,
    getDuration: () => (ps.item && ps.item.duration && ps.item.duration.milliseconds) || 0,
    getRepeat: () => repeatState,
    next: () => {
      nextAttempts.count += 1;
      const remainingMs = Player.getDuration() - Player.getProgress();
      if (nextThrowsLeft > 0) {
        nextThrowsLeft -= 1;
        throw new Error("next boom");
      }
      nextCalls.push({ at: clock.now, fromUri: ps.item && ps.item.uri, remainingMs });
      if (!autoAdvance) return;
      const nx = queue.queued.length ? queue.queued.shift() : queue.nextUp.length ? queue.nextUp.shift() : null;
      if (nx) {
        ps.item = nx;
        ps.positionAsOfTimestamp = 0;
        ps.timestamp = clock.now;
        ps.isPaused = false;
      }
      for (const fn of (playerListeners.get("songchange") || []).slice()) fn({ type: "songchange" });
    },
    addEventListener: (type, fn) => {
      if (!playerListeners.has(type)) playerListeners.set(type, []);
      playerListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const arr = playerListeners.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
  };
  function playerListenerCount(type) {
    return (playerListeners.get(type) || []).length;
  }

  const PlayerAPI = {};
  if (queueKnown) {
    PlayerAPI.getQueue = () => ({ current: ps.item, queued: queue.queued.slice(), nextUp: queue.nextUp.slice() });
  }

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
  const Spicetify = {
    Platform: { SettingsAPI, PlayerAPI, version: "1.3.14.3042" },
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
  if (opts.legacyQueue) Spicetify.Queue = { nextTracks: opts.legacyQueue };
  if (!opts.noPlayerInitially) Spicetify.Player = Player;

  // ── Tiny DOM stub (only when opts.dom is set) ─────────────────────────
  let document;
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
    Spicetify.Playbar = { Button };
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
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  }

  function play(item, progressMs = 0) {
    ps.item = item;
    ps.positionAsOfTimestamp = progressMs;
    ps.timestamp = clock.now;
    ps.isPaused = false;
  }
  function pause() {
    if (ps.isPaused) return;
    ps.positionAsOfTimestamp = playerProgress();
    ps.timestamp = clock.now;
    ps.isPaused = true;
  }
  function resume() {
    if (!ps.isPaused) return;
    ps.timestamp = clock.now;
    ps.isPaused = false;
  }
  function seekTo(pos) {
    ps.positionAsOfTimestamp = pos;
    ps.timestamp = clock.now;
  }

  return {
    sandbox,
    Spicetify,
    api,
    Player,
    ps,
    clock,
    queue,
    document,
    logs,
    buttons,
    popupCalls,
    nativeCalls,
    nativeReads,
    advance,
    settle,
    fireDue,
    play,
    pause,
    resume,
    seekTo,
    playerListenerCount,
    nextCalls,
    nextAttempts,
    setRepeat: (r) => {
      repeatState = r;
    },
    throwIsPlaying: (n) => {
      isPlayingThrows = n;
    },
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
    rawStorage: storageMap,
  };
}

async function boot(opts) {
  const h = createHarness(opts);
  await h.settle();
  return h;
}

function bootEngine(opts = {}) {
  const merged = Object.assign(
    {
      native: { enabled: true, durationMs: 5000 },
      storage: { [STORAGE_KEY]: DEFAULT_SAVED },
    },
    opts
  );
  if (opts.next !== undefined) merged.nextUp = opts.next;
  delete merged.next;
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

test("pure helpers: scfNormalizeOptions defaults and strictness", () => {
  const { scfNormalizeOptions, scfMsToSec } = createHarness({}).api._internals;
  assert.deepEqual(plain(scfNormalizeOptions(null)), { enabled: true, durationSec: 5, earlyBlend: true, smartGapless: true });
  assert.deepEqual(plain(scfNormalizeOptions({})), { enabled: true, durationSec: 5, earlyBlend: true, smartGapless: true });
  assert.deepEqual(plain(scfNormalizeOptions({ enabled: false, durationSec: "8.2", earlyBlend: false, smartGapless: false })), {
    enabled: false,
    durationSec: 8,
    earlyBlend: false,
    smartGapless: false,
  });
  assert.deepEqual(plain(scfNormalizeOptions({ enabled: "no", durationSec: null, earlyBlend: 0, smartGapless: 1 })), {
    enabled: true,
    durationSec: 5,
    earlyBlend: true,
    smartGapless: true,
  });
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

test("pure helpers: track URIs and album extraction", () => {
  const { scfIsTrackUri, scfAlbumUriOfItem, scfAlbumUriOfQueued } = createHarness({}).api._internals;
  assert.equal(scfIsTrackUri("spotify:track:abc"), true);
  assert.equal(scfIsTrackUri("spotify:local:Artist:Album:Title:123"), true);
  assert.equal(scfIsTrackUri("spotify:episode:abc"), false);
  assert.equal(scfIsTrackUri("spotify:ad:abc"), false);
  assert.equal(scfIsTrackUri("spotify:album:abc"), false);
  assert.equal(scfIsTrackUri(""), false);
  assert.equal(scfIsTrackUri(null), false);

  assert.equal(scfAlbumUriOfItem(makeTrack("a", { albumId: "z" })), "spotify:album:z");
  assert.equal(scfAlbumUriOfItem(makeTrack("a", { albumId: "z", noAlbum: true })), "spotify:album:z");
  assert.equal(scfAlbumUriOfItem({ metadata: {} }), "");
  assert.equal(scfAlbumUriOfItem(null), "");

  assert.equal(scfAlbumUriOfQueued({ album: { uri: "spotify:album:q1" } }), "spotify:album:q1");
  assert.equal(scfAlbumUriOfQueued({ metadata: { album_uri: "spotify:album:q2" } }), "spotify:album:q2");
  assert.equal(scfAlbumUriOfQueued({ contextTrack: { metadata: { album_uri: "spotify:album:q3" } } }), "spotify:album:q3");
  assert.equal(scfAlbumUriOfQueued({ contextTrack: { uri: "spotify:track:x" } }), "");
  assert.equal(scfAlbumUriOfQueued(undefined), "");
});

// ===========================================================================
// 2. Native crossfade control (SettingsAPI.playback)
// ===========================================================================

test("first run adopts the account's native duration and enables native crossfade", async () => {
  const h = await boot({ native: { enabled: true, durationMs: 12000 } });
  assert.equal(h.api.version, "1.0.0");
  assert.equal(h.api.storageKey, STORAGE_KEY);
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 12, earlyBlend: true, smartGapless: true });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 12000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 12, earlyBlend: true, smartGapless: true });
  const st = plain(await h.api.getState());
  assert.equal(st.ready, true);
  assert.equal(st.native.available, true);
  assert.equal(st.native.backend, true);
  assert.equal(st.native.crossfade, true);
  assert.equal(st.native.durationMs, 12000);
  assert.equal(st.native.lastError, null);
  assert.equal(st.windowMs, 12000);
});

test("first run defaults to 5s and turns native crossfade on", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 } });
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 5, earlyBlend: true, smartGapless: true });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 5000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 5000 });
});

test("setOptions applies, persists and clamps the duration", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 } });
  h.nativeCalls.length = 0;

  let o = plain(await h.api.setOptions({ durationSec: 8, smartGapless: false }));
  assert.deepEqual(o, { enabled: true, durationSec: 8, earlyBlend: true, smartGapless: false });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 8000 },
    { field: "crossfade", value: true },
  ]);
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 8, earlyBlend: true, smartGapless: false });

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
  assert.equal(off.enabled, false);
  assert.deepEqual(h.nativeCalls, [{ field: "crossfade", value: false }]);
  assert.deepEqual(h.getNativeStore(), { crossfade: false, ms: 5000 });
  assert.equal(h.saved().enabled, false);
  let st = plain(await h.api.getState());
  assert.equal(st.native.crossfade, false);
  assert.equal(st.native.durationMs, 5000);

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
    storage: { [STORAGE_KEY]: JSON.stringify({ v: 1, enabled: true, durationSec: 7, earlyBlend: false, smartGapless: true }) },
  });
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 7, earlyBlend: false, smartGapless: true });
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
  assert.deepEqual(plain(h.api.getOptions()), { enabled: false, durationSec: 4, earlyBlend: true, smartGapless: true });
  assert.deepEqual(h.getNativeStore(), { crossfade: true, ms: 12000 });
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

test("native settings unavailable: graceful no-op, no stale error, engine never triggers", async () => {
  const h = await boot({ native: null });
  let st = plain(await h.api.getState());
  assert.equal(st.ready, true);
  assert.equal(st.pendingAdopt, true, "first run keeps adoption open while native settings are missing");
  assert.equal(st.native.available, false);
  assert.equal(st.native.backend, false);
  assert.equal(st.native.crossfade, null);
  assert.equal(st.native.lastError, null);
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 5, earlyBlend: true, smartGapless: true });
  assert.equal(h.saved(), null, "defaults are not persisted while adoption is pending");

  assert.equal(await h.api.applyNative(), false);
  st = plain(await h.api.getState());
  assert.equal(st.native.available, false);
  assert.equal(st.native.lastError, null, "unavailability is not reported as a write error");

  assert.equal((await h.api.setOptions({ durationSec: 9 })).durationSec, 9);
  assert.equal(h.saved().durationSec, 9);
  assert.equal(plain(await h.api.getState()).pendingAdopt, false, "an explicit choice ends adoption");

  h.play(makeTrack("a"), 0);
  h.advance(60000);
  assert.equal(h.nextCalls.length, 0);
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "native-unavailable");
});

test("without a native engine, pending defaults are saved once the startup retries give up", async () => {
  const h = await boot({ native: null });
  assert.equal(h.saved(), null);
  for (let i = 0; i < 22; i++) {
    h.advance(1500, 250);
    await h.settle();
  }
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 5, earlyBlend: true, smartGapless: true });
  const st = plain(await h.api.getState());
  assert.equal(st.pendingAdopt, false);
  assert.equal(st.native.available, false);
  assert.equal(st.native.lastError, null);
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
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 12, earlyBlend: true, smartGapless: true });
  assert.deepEqual(h.saved(), { v: 1, enabled: true, durationSec: 12, earlyBlend: true, smartGapless: true });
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
  assert.ok(h.logs.some((l) => /native crossfade on @ 12000ms/.test(l)));

  h.play(makeTrack("a"), 0);
  h.advance(48200); // first poll inside the last 12 s
  assert.equal(h.nextCalls.length, 1, "the adopted 12 s window drives early blending");
  assert.ok(h.nextCalls[0].remainingMs <= 12000 && h.nextCalls[0].remainingMs > 11800, "triggered inside the adopted window: " + h.nextCalls[0].remainingMs);
});

test("first run: a debug read (or open panel) before the retry fires does not cancel adoption", async () => {
  const h = await boot({ native: null });
  h.attachNative({ enabled: false, durationMs: 7000 });
  // getState()/openPanel() call syncNative(), which marks native available early.
  const early = plain(await h.api.getState());
  assert.equal(early.native.available, true);
  assert.equal(early.pendingAdopt, true);
  assert.equal(early.native.crossfade, false);
  assert.equal(h.saved(), null);

  h.advance(1500, 250);
  await h.settle();
  assert.deepEqual(plain(h.api.getOptions()), { enabled: true, durationSec: 7, earlyBlend: true, smartGapless: true });
  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 7000 },
    { field: "crossfade", value: true },
  ]);
  assert.equal(plain(await h.api.getState()).pendingAdopt, false);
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
  assert.equal(plain(await h.api.getState()).pendingAdopt, false);
});

test("a failed native write is caught, logged and blocks early blending", async () => {
  const h = await boot({ native: { enabled: false, durationMs: 5000 }, writeError: "RPC rejected" });
  let st = plain(await h.api.getState());
  assert.equal(st.ready, true);
  assert.equal(st.native.available, true);
  assert.equal(st.native.lastError, "RPC rejected");
  assert.equal(st.native.errorSource, "write");
  assert.equal(st.native.crossfade, false, "native toggle never became true");
  assert.equal(h.getNativeStore().crossfade, false);
  assert.equal(st.options.enabled, true);
  assert.equal(h.saved().enabled, true, "user intent is still saved");

  assert.equal(await h.api.applyNative(), false);

  h.play(makeTrack("a"), 0);
  h.advance(55000);
  assert.equal(h.nextCalls.length, 0, "no early skip while the native engine is not on");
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
  assert.equal(st.options.enabled, true);
  assert.equal(st.options.durationSec, 8);
  assert.equal(st.native.crossfade, true);
  assert.equal(st.native.durationMs, 8000);
  assert.equal(st.native.lastError, null);
});

test("a settings read that was in flight during a write can't overwrite the newer state", async () => {
  // Reproduces the live race: the toggle-off write resolves while a fresh read
  // (started before it) still carries the old crossfade=true / 6000 ms values.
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
  assert.equal(st.options.enabled, false);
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
// 3. Transition engine
// ===========================================================================

test("blends early inside the window, once per track, and again on the next track", async () => {
  const a = makeTrack("a", { durationMs: 60000 });
  const b = makeTrack("b", { durationMs: 60000 });
  const c = makeTrack("c", { durationMs: 60000 });
  const h = await bootEngine({ next: [b, c] });
  h.play(a, 0);

  h.advance(54000); // remaining 6s
  assert.equal(h.nextCalls.length, 0);
  let st = plain(await h.api.getState());
  assert.equal(st.lastResult, "waiting");

  h.advance(800); // remaining 5.2s
  assert.equal(h.nextCalls.length, 0, "still 200ms outside the 5s window");
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "waiting");

  h.advance(200); // remaining exactly 5s -> trigger
  assert.equal(h.nextCalls.length, 1);
  assert.equal(h.nextCalls[0].fromUri, "spotify:track:a");
  assert.equal(h.nextCalls[0].remainingMs, 5000);
  assert.equal(h.ps.item.uri, "spotify:track:b", "next() handed playback to the queued track");
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "triggered");
  assert.equal(st.lastAction.type, "early-blend");
  assert.equal(st.lastAction.uri, "spotify:track:a");
  assert.equal(st.lastAction.remainingMs, 5000);
  assert.equal(st.lastAction.durationSec, 5);
  assert.equal(st.lastAction.at, START_AT + 55000);

  h.advance(5000);
  assert.equal(h.nextCalls.length, 1, "no repeated next() for the same track");
  st = plain(await h.api.getState());
  assert.equal(st.track.uri, "spotify:track:b");
  assert.equal(st.track.triggered, false);

  h.advance(49000); // track b at 54s, 6s remaining
  assert.equal(h.nextCalls.length, 1);
  h.advance(1000); // track b at 55s -> second blend
  assert.equal(h.nextCalls.length, 2);
  assert.equal(h.nextCalls[1].fromUri, "spotify:track:b");
  assert.equal(h.nextCalls[1].remainingMs, 5000);
  assert.equal(h.nextCalls[1].at, START_AT + 110000);
  assert.equal(h.ps.item.uri, "spotify:track:c");
});

test("paused playback never triggers, and resuming continues from where it stopped", async () => {
  const h = await bootEngine({});
  h.play(makeTrack("a"), 0);
  h.advance(10000);
  h.pause();
  h.advance(30000);
  let st = plain(await h.api.getState());
  assert.equal(h.nextCalls.length, 0);
  assert.equal(st.lastResult, "paused");
  assert.equal(st.track.prevProgress, null);

  h.resume();
  h.advance(44800); // 10s + 44.8s = 54.8s
  assert.equal(h.nextCalls.length, 0);
  h.advance(200); // 55.0s
  assert.equal(h.nextCalls.length, 1);
  assert.equal(h.nextCalls[0].remainingMs, 5000);
});

test("non-track items (podcasts, ads) are ignored, then normal tracks blend again", async () => {
  const h = await bootEngine({});
  h.play({ type: "episode", uri: "spotify:episode:abc", duration: { milliseconds: 60000 } }, 0);
  h.advance(56000);
  let st = plain(await h.api.getState());
  assert.equal(h.nextCalls.length, 0);
  assert.equal(st.lastResult, "unsupported");
  assert.equal(st.track, null);

  h.play(makeTrack("a"), 0);
  h.advance(55000);
  assert.equal(h.nextCalls.length, 1);
});

test("tracks shorter than twice the window are never early-blended", async () => {
  const h = await bootEngine({});
  h.play(makeTrack("a", { durationMs: 9000 }), 0);
  h.advance(200);
  let st = plain(await h.api.getState());
  assert.equal(st.lastResult, "too-short");
  assert.equal(st.track.triggered, true);
  h.advance(9000);
  assert.equal(h.nextCalls.length, 0);
});

test("seeking into the last seconds is guarded; seeking back out re-arms the blend", async () => {
  const h = await bootEngine({});
  h.play(makeTrack("a", { durationMs: 60000 }), 0);
  h.advance(10000);
  h.seekTo(57000); // jump forward into the window
  h.advance(2000); // 59s, 1s remaining
  let st = plain(await h.api.getState());
  assert.equal(h.nextCalls.length, 0, "jumping into the final seconds must not skip the song");
  assert.equal(st.lastResult, "seek-guard");
  assert.equal(st.track.seekGuard, true);

  h.seekTo(20000); // scrub back out of the window
  h.advance(1000); // 21s
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "waiting");
  assert.equal(st.track.seekGuard, false);

  h.advance(33000); // 54s -> 6s left
  assert.equal(h.nextCalls.length, 0);
  h.advance(1000); // 55s -> 5s left
  assert.equal(h.nextCalls.length, 1);
  assert.equal(h.nextCalls[0].remainingMs, 5000);
});

test("starting playback inside the window is seek-guarded, then re-arms on seek back", async () => {
  const h = await bootEngine({});
  h.play(makeTrack("a", { durationMs: 60000 }), 57000);
  h.advance(2800); // plays out the last 2.8s
  let st = plain(await h.api.getState());
  assert.equal(h.nextCalls.length, 0);
  assert.equal(st.lastResult, "seek-guard");
  assert.equal(st.track.seekGuard, true);

  h.seekTo(10000);
  h.advance(45000); // 55s -> 5s left
  assert.equal(h.nextCalls.length, 1);
});

test("repeat-one never early-blends; repeat-all still blends when a next track exists", async () => {
  const h = await bootEngine({ repeat: 2 });
  h.play(makeTrack("a"), 0);
  h.advance(54800); // 5.2s remaining
  let st = plain(await h.api.getState());
  assert.equal(st.lastResult, "waiting");
  h.advance(200); // 5.0s remaining
  assert.equal(h.nextCalls.length, 0);
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "repeat-one");
  assert.equal(st.track.triggered, true);
  h.advance(10000);
  assert.equal(h.nextCalls.length, 0);

  const h2 = await bootEngine({ repeat: 1 });
  h2.play(makeTrack("a"), 0);
  h2.advance(55000);
  assert.equal(h2.nextCalls.length, 1);
});

test("the end of the queue is left to Spotify (no next() call)", async () => {
  const h = await bootEngine({ next: [] });
  h.play(makeTrack("a"), 0);
  h.advance(54800);
  h.advance(200); // exactly 5s remaining
  let st = plain(await h.api.getState());
  assert.equal(h.nextCalls.length, 0, "must not call next() when nothing follows");
  assert.equal(st.lastResult, "no-next");
  assert.equal(st.track.triggered, true);
  h.advance(4000);
  assert.equal(h.nextCalls.length, 0);
});

test("when queue info is unavailable the blend still happens", async () => {
  const h = await bootEngine({
    queueKnown: false,
    next: [makeTrack("b", { albumId: "alb-a" })], // same album, but gapless can't be checked
  });
  h.play(makeTrack("a", { albumId: "alb-a" }), 0);
  h.advance(55000);
  assert.equal(h.nextCalls.length, 1);
});

test("legacy Spicetify.Queue.nextTracks is used when PlayerAPI.getQueue is missing", async () => {
  const h = await bootEngine({
    queueKnown: false,
    next: [],
    legacyQueue: [makeTrack("b", { albumId: "alb-other" })],
  });
  h.play(makeTrack("a", { albumId: "alb-a" }), 0);
  h.advance(54800);
  h.advance(200);
  assert.equal(h.nextCalls.length, 1);
});

test("consecutive tracks from the same album stay gapless by default", async () => {
  const h = await bootEngine({ next: [makeTrack("b", { albumId: "alb-shared" })] });
  h.play(makeTrack("a", { albumId: "alb-shared" }), 0);
  h.advance(54800);
  assert.equal(plain(await h.api.getState()).lastResult, "waiting");
  h.advance(200);
  const st = plain(await h.api.getState());
  assert.equal(h.nextCalls.length, 0);
  assert.equal(st.lastResult, "gapless-album");
  assert.equal(st.track.triggered, true);
  h.advance(5000);
  assert.equal(h.nextCalls.length, 0);
});

test("smart gapless compares metadata.album_uri when album objects are absent", async () => {
  const nextItem = { uri: "spotify:track:b", contextTrack: { metadata: { album_uri: "spotify:album:alb-z" } } };
  const h = await bootEngine({ next: [nextItem] });
  h.play(makeTrack("a", { albumId: "alb-z", noAlbum: true }), 0);
  h.advance(54800);
  h.advance(200);
  const st = plain(await h.api.getState());
  assert.equal(h.nextCalls.length, 0);
  assert.equal(st.lastResult, "gapless-album");
});

test("smartGapless:false blends consecutive tracks from the same album", async () => {
  const h = await bootEngine({
    next: [makeTrack("b", { albumId: "alb-shared" })],
    storage: { [STORAGE_KEY]: savedOptions({ smartGapless: false }) },
  });
  h.play(makeTrack("a", { albumId: "alb-shared" }), 0);
  h.advance(55000);
  assert.equal(h.nextCalls.length, 1);
});

test("user-queued tracks take precedence over the context's same-album nextUp", async () => {
  const h = await bootEngine({
    queued: [makeTrack("q", { albumId: "alb-queue" })],
    next: [makeTrack("n", { albumId: "alb-shared" })],
  });
  h.play(makeTrack("a", { albumId: "alb-shared" }), 0);
  h.advance(55000);
  assert.equal(h.nextCalls.length, 1);
  assert.equal(h.ps.item.uri, "spotify:track:q");
});

test("a user-queued track from the same album is also treated as gapless", async () => {
  const h = await bootEngine({
    queued: [makeTrack("q", { albumId: "alb-shared" })],
    next: [makeTrack("n", { albumId: "alb-other" })],
  });
  h.play(makeTrack("a", { albumId: "alb-shared" }), 0);
  h.advance(54800);
  h.advance(200);
  assert.equal(h.nextCalls.length, 0);
  assert.equal(plain(await h.api.getState()).lastResult, "gapless-album");
});

test("earlyBlend:false never calls next(); enabling it mid-window is guarded until the next track", async () => {
  const h = await bootEngine({ storage: { [STORAGE_KEY]: savedOptions({ earlyBlend: false }) } });
  h.play(makeTrack("a"), 0);
  h.advance(56000); // 4s remaining, still inside the window
  assert.equal(h.nextCalls.length, 0);
  let st = plain(await h.api.getState());
  assert.equal(st.lastResult, "early-blend-off");

  // Enabling inside the last seconds must not yank the current song away.
  await h.api.setOptions({ earlyBlend: true });
  h.advance(400); // 56.4s -> 3.6s remaining
  assert.equal(h.nextCalls.length, 0, "first sighting inside the window is seek-guarded");
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "seek-guard");

  // The next track starts from 0:00, so the early blend applies normally.
  h.play(makeTrack("b2"), 0);
  h.advance(54800);
  assert.equal(h.nextCalls.length, 0);
  h.advance(200);
  assert.equal(h.nextCalls.length, 1);
  assert.equal(h.nextCalls[0].remainingMs, 5000);
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "triggered");
});

test("enabling earlyBlend outside the window blends at the end of the current track", async () => {
  const h = await bootEngine({ storage: { [STORAGE_KEY]: savedOptions({ earlyBlend: false }) } });
  h.play(makeTrack("a"), 0);
  h.advance(10000);
  await h.api.setOptions({ earlyBlend: true });
  h.advance(45000); // 55s -> 5s remaining
  assert.equal(h.nextCalls.length, 1);
  assert.equal(h.nextCalls[0].remainingMs, 5000);
});

test("disabling crossfade stops early blending immediately", async () => {
  const h = await bootEngine({});
  h.play(makeTrack("a"), 0);
  h.advance(10000);
  h.nativeCalls.length = 0;
  await h.api.setOptions({ enabled: false });
  assert.deepEqual(h.nativeCalls, [{ field: "crossfade", value: false }]);
  h.advance(60000);
  assert.equal(h.nextCalls.length, 0);
  const st = plain(await h.api.getState());
  assert.equal(st.lastResult, "disabled");
});

test("scrubbing back to replay the same track re-arms the blend", async () => {
  const h = await bootEngine({ autoAdvance: false });
  h.play(makeTrack("a"), 0);
  h.advance(55000);
  assert.equal(h.nextCalls.length, 1);
  h.advance(1000);
  assert.equal(h.nextCalls.length, 1);
  let st = plain(await h.api.getState());
  assert.equal(st.lastResult, "already-handled");

  h.seekTo(10000); // user restarts the song from earlier
  h.advance(400);
  st = plain(await h.api.getState());
  assert.equal(st.track.triggered, false);
  assert.equal(st.lastResult, "waiting");

  h.advance(44600); // 55.0s -> 5s remaining again
  assert.equal(h.nextCalls.length, 2);
  assert.equal(h.nextCalls[1].remainingMs, 5000);
  assert.equal(h.nextCalls[1].fromUri, "spotify:track:a");
});

test("a failed Player.next() is reported and retried on the next tick", async () => {
  const h = await bootEngine({ nextThrows: 1 });
  h.play(makeTrack("a"), 0);
  h.advance(55000); // tick at 55s: next() throws
  assert.equal(h.nextAttempts.count, 1);
  assert.equal(h.nextCalls.length, 0);
  let st = plain(await h.api.getState());
  assert.equal(st.lastResult, "next-failed");
  assert.equal(st.track.triggered, false, "failure must leave the blend armed");
  assert.ok(
    h.logs.some((l) => /Player\.next\(\) failed: next boom/.test(l)),
    "expected next() failure to be logged"
  );

  h.advance(200); // next tick: retry succeeds
  assert.equal(h.nextAttempts.count, 2);
  assert.equal(h.nextCalls.length, 1);
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "triggered");
  assert.equal(h.ps.item.uri, "spotify:track:b");
});

test("a transient Player error while polling is logged readably and polling recovers", async () => {
  const h = await bootEngine({});
  h.throwIsPlaying(2);
  h.advance(200);
  h.advance(200);
  let st = plain(await h.api.getState());
  const pollErrors = st.logs.filter((l) => l.indexOf("poll error") >= 0);
  assert.deepEqual(pollErrors, [
    "[Spiceify Crossfade] poll error player state not ready",
    "[Spiceify Crossfade] poll error player state not ready",
  ]);

  h.play(makeTrack("a"), 0);
  h.advance(200);
  st = plain(await h.api.getState());
  assert.equal(st.lastResult, "waiting");
  assert.equal(h.nextCalls.length, 0);
  assert.equal(
    st.logs.filter((l) => l.indexOf("poll error") >= 0).length,
    2,
    "no further poll errors once the player is ready"
  );
});

// ===========================================================================
// 4. Playbar button + panel (tiny DOM stub)
// ===========================================================================

test("playbar button reflects state and opens the settings panel", async () => {
  const h = await boot({ dom: true, native: { enabled: false, durationMs: 5000 } });
  assert.equal(h.buttons.length, 1);
  const btn = h.buttons[0];
  assert.equal(btn.label, "Spiceify Crossfade — on · 5 s");
  assert.equal(btn.active, true);
  assert.equal(btn.registered, true);
  assert.equal(btn.element.getAttribute("aria-label"), "Spiceify Crossfade — on · 5 s");
  assert.match(btn.icon, /^<svg[\s\S]*<\/svg>$/);

  await btn.onClick();
  assert.equal(h.popupCalls.length, 1);
  const cfg = h.popupCalls[0];
  assert.equal(cfg.title, "Spiceify Crossfade");
  assert.equal(cfg.isLarge, false);
  const root = cfg.content;
  assert.equal(root.className, "scf-wrap");

  const styleEl = h.document.getElementById("spiceify-crossfade-styles");
  assert.ok(styleEl, "panel stylesheet injected");
  assert.ok(styleEl.textContent.includes(".scf-switch.on"));
  assert.equal(h.document.head.children.filter((c) => c.tagName === "STYLE").length, 1);

  const status = root.querySelector("[data-scf-status]");
  const statusText = root.querySelector("[data-scf-status-text]");
  assert.equal(status.className, "scf-status");
  assert.equal(statusText.textContent, "Native crossfade is active · 5 s overlap · early blend on");

  const enabledBtn = root.querySelector('[data-scf-toggle="enabled"]');
  const earlyBtn = root.querySelector('[data-scf-toggle="earlyBlend"]');
  const gaplessBtn = root.querySelector('[data-scf-toggle="smartGapless"]');
  assert.equal(enabledBtn.classList.contains("on"), true);
  assert.equal(enabledBtn.getAttribute("aria-checked"), "true");
  assert.equal(enabledBtn.disabled, false);
  assert.equal(earlyBtn.classList.contains("on"), true);
  assert.equal(gaplessBtn.classList.contains("on"), true);

  const range = root.querySelector("[data-scf-duration]");
  const durationValue = root.querySelector("[data-scf-duration-value]");
  const durationSection = root.querySelector("[data-scf-duration-section]");
  const earlyRow = root.querySelector('[data-scf-row="earlyBlend"]');
  assert.equal(range.value, "5");
  assert.equal(range.disabled, false);
  assert.ok(range.style.background.includes("linear-gradient"));
  assert.equal(durationValue.textContent, "5");
  assert.equal(durationSection.classList.contains("scf-muted"), false);
  assert.equal(earlyRow.classList.contains("scf-muted"), false);

  // Turn crossfade off through the panel toggle.
  h.nativeCalls.length = 0;
  enabledBtn.dispatch("click");
  await h.settle();
  assert.deepEqual(h.nativeCalls, [{ field: "crossfade", value: false }]);
  assert.equal(h.api.getOptions().enabled, false);
  assert.equal(h.saved().enabled, false);
  assert.equal(enabledBtn.classList.contains("on"), false);
  assert.equal(enabledBtn.getAttribute("aria-checked"), "false");
  assert.match(statusText.textContent, /^Crossfade is off/);
  assert.equal(status.className, "scf-status off");
  assert.equal(durationSection.classList.contains("scf-muted"), true);
  assert.equal(earlyRow.classList.contains("scf-muted"), true);
  assert.equal(root.querySelector('[data-scf-row="smartGapless"]').classList.contains("scf-muted"), true);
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
  assert.equal(statusText.textContent, "Native crossfade is active · 5 s overlap · early blend on");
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
  assert.equal(h.saved().durationSec, 9);
  assert.equal(durationValue.textContent, "9");
  assert.equal(btn.label, "Spiceify Crossfade — on · 9 s");
  assert.equal(range.value, "9");

  // Early blend + gapless toggles.
  earlyBtn.dispatch("click");
  await h.settle();
  assert.equal(h.api.getOptions().earlyBlend, false);
  assert.equal(earlyBtn.classList.contains("on"), false);
  assert.equal(h.saved().earlyBlend, false);
  assert.match(statusText.textContent, /Spotify blends at track end/);

  gaplessBtn.dispatch("click");
  await h.settle();
  assert.equal(h.api.getOptions().smartGapless, false);
  assert.equal(gaplessBtn.classList.contains("on"), false);
  assert.equal(h.saved().smartGapless, false);

  // Reopening builds a fresh panel from current options and reuses the stylesheet.
  await h.api.openPanel();
  assert.equal(h.popupCalls.length, 2);
  assert.equal(h.document.head.children.filter((c) => c.tagName === "STYLE").length, 1);
  const root2 = h.popupCalls[1].content;
  assert.equal(root2.querySelector("[data-scf-duration-value]").textContent, "9");
  assert.equal(root2.querySelector('[data-scf-toggle="earlyBlend"]').classList.contains("on"), false);
  assert.equal(root2.querySelector('[data-scf-toggle="smartGapless"]').classList.contains("on"), false);
  assert.match(root2.querySelector("[data-scf-status-text]").textContent, /9 s overlap · Spotify blends at track end/);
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
  assert.equal(root.querySelector('[data-scf-toggle="earlyBlend"]').disabled, true);
  assert.equal(root.querySelector('[data-scf-toggle="smartGapless"]').disabled, true);
  assert.equal(range.disabled, true);

  h.nativeCalls.length = 0;
  enabledBtn.dispatch("click");
  await h.settle();
  assert.equal(h.api.getOptions().enabled, true, "clicks are ignored while unavailable");
  assert.equal(h.nativeCalls.length, 0);
});

test("panel reports apply failures with the error and the real native state", async () => {
  const h = await boot({ dom: true, native: { enabled: false, durationMs: 5000 }, writeError: "RPC rejected" });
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

test("panel flags crossfade turned off outside Spiceify (e.g. Spotify's own settings)", async () => {
  const h = await boot({ dom: true, native: { enabled: true, durationMs: 5000 } });
  h.mutateNative({ crossfade: false }); // user flipped the native toggle elsewhere
  await h.api.openPanel();
  const root = h.popupCalls[0].content;
  const status = root.querySelector("[data-scf-status]");
  const text = root.querySelector("[data-scf-status-text]");
  assert.match(status.className, /err/);
  assert.match(text.textContent, /currently off even though Spiceify Crossfade is enabled/);
});

// ===========================================================================
// 5. Lifecycle
// ===========================================================================

test("stop() clears timers and listeners, frees the double-load guard and stops blending", async () => {
  const h = await bootEngine({});
  assert.equal(h.playerListenerCount("onprogress"), 1);
  h.play(makeTrack("a"), 0);
  h.api.stop();
  assert.equal(h.sandbox.__spiceifyCrossfadeActive, false);
  assert.equal(h.playerListenerCount("onprogress"), 0);
  h.advance(60000);
  assert.equal(h.nextCalls.length, 0);
  assert.equal(h.api.checkNow(), "stopped");
  assert.equal(h.saved().durationSec, 5, "saved options survive stop()");
});

test("loading the script twice in the same window does not double the engine", async () => {
  const h = await bootEngine({});
  h.play(makeTrack("a"), 0);
  vm.runInContext(EXT_SRC, h.sandbox, { filename: EXT_REL });
  await h.settle();
  h.advance(55000);
  assert.equal(h.nextCalls.length, 1);
});

test("waits for Spicetify.Player to appear before starting, then initializes", async () => {
  const h = createHarness({ noPlayerInitially: true, native: { enabled: false, durationMs: 5000 } });
  await h.settle();
  assert.equal(h.nativeCalls.length, 0, "engine must not start before Spicetify.Player exists");
  assert.equal(typeof h.api.getState, "function");

  h.Spicetify.Player = h.Player;
  h.advance(200); // waitForSpicetify poll fires
  await h.settle();

  assert.deepEqual(h.nativeCalls, [
    { field: "ms", value: 5000 },
    { field: "crossfade", value: true },
  ]);
  const st = plain(await h.api.getState());
  assert.equal(st.ready, true);
  assert.equal(st.native.crossfade, true);

  h.play(makeTrack("a"), 0);
  h.advance(55000);
  assert.equal(h.nextCalls.length, 1);
});

test("never throws when Spicetify is present but queues and settings keep changing mid-window", async () => {
  const h = await bootEngine({ next: [makeTrack("b", { durationMs: 60000 })] });
  h.play(makeTrack("a", { durationMs: 60000 }), 0);
  h.advance(54000);
  h.queue.nextUp.length = 0; // queue empties while inside the window
  h.advance(1000);
  assert.equal(h.nextCalls.length, 0);
  assert.equal(plain(await h.api.getState()).lastResult, "no-next");
  // A track later queued manually does not resurrect the already-handled track.
  h.queue.nextUp.push(makeTrack("c", { durationMs: 60000 }));
  h.advance(2000);
  assert.equal(h.nextCalls.length, 0);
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
