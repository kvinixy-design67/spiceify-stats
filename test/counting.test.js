#!/usr/bin/env node
/**
 * Spiceify Stats — headless tests (zero dependencies).
 *
 * Loads the real extension source in a Node VM with a mocked Spicetify.Player
 * (same getProgress() formula as Spicetify's wrapper), a fake clock and fake
 * timers, then simulates listening sessions and checks the counted statistics.
 *
 * Also loads the concatenated custom app bundle and feeds the extension's
 * output into its analytics (`ssComputeView`, `ssPersonality`, `ssWrappedText`)
 * to verify the dashboard numbers end-to-end.
 */

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const EXT_SRC = fs.readFileSync(path.join(ROOT, "extension", "spiceify-stats.js"), "utf8");
const STORAGE_KEY = "spiceify:stats:v1";

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ok    " + name);
  } catch (e) {
    failures.push({ name, error: e });
    const stack = e && e.stack ? e.stack.split("\n").slice(0, 5).join("\n          ") : String(e);
    console.error("  FAIL  " + name + "\n          " + stack);
  }
}

function localDayKey(ts) {
  const d = new Date(ts);
  const p = (n) => (n < 10 ? "0" + n : String(n));
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function localMonthKey(ts) {
  const d = new Date(ts);
  const p = (n) => (n < 10 ? "0" + n : String(n));
  return d.getFullYear() + "-" + p(d.getMonth() + 1);
}

// ---------------------------------------------------------------------------
// Mock player item factory
// ---------------------------------------------------------------------------

function makeTrack(id, name, opts = {}) {
  const albumId = opts.albumId !== undefined ? opts.albumId : "alb-" + id;
  const albumName = opts.albumName || "Album " + albumId;
  const artists = opts.artists || [{ uri: "spotify:artist:" + (opts.artistId || "art-" + id), name: opts.artistName || "Artist " + id }];
  const durationMs = opts.durationMs !== undefined ? opts.durationMs : 210000;
  const cover = opts.cover || "https://example.test/cover-" + albumId + ".jpg";
  const item = {
    type: "track",
    uri: opts.uri || "spotify:track:" + id,
    name,
    duration: { milliseconds: durationMs },
    album: { type: "album", uri: albumId ? "spotify:album:" + albumId : "", name: albumName, images: cover ? [{ url: cover, label: "cover" }] : [] },
    artists,
    metadata: Object.assign(
      {
        title: name,
        artist_name: artists.map((a) => a.name).join(", "),
        artist_uri: artists[0] ? artists[0].uri : "",
        album_title: albumName,
        album_uri: albumId ? "spotify:album:" + albumId : "",
        album_artist_name: artists[0] ? artists[0].name : "",
        image_url: cover,
        duration: String(durationMs)
      },
      opts.metadata || {}
    )
  };
  if (opts.noArtistsArray) delete item.artists;
  return item;
}

// ---------------------------------------------------------------------------
// Extension harness
// ---------------------------------------------------------------------------

function createHarness(options = {}) {
  // Local time, so hour-of-day / date buckets are deterministic across TZs.
  const startAt = options.startAt !== undefined ? options.startAt : new Date(2026, 5, 15, 20, 0, 0).getTime();
  const clock = { now: startAt };

  const storageMap = new Map(Object.entries(options.storage || {}));
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k) => {
      storageMap.delete(k);
    },
    clear: () => storageMap.clear()
  };

  const listeners = new Map();
  const addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  };
  const removeEventListener = (type, fn) => {
    const arr = listeners.get(type) || [];
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  };
  const dispatchEvent = (evt) => {
    for (const fn of (listeners.get(evt.type) || []).slice()) fn(evt);
    return true;
  };

  // Fake timers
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
  function runDue() {
    for (const [id, t] of [...timeouts]) {
      if (t.due <= clock.now) {
        timeouts.delete(id);
        t.fn();
      }
    }
    for (const t of [...intervals.values()]) {
      if (t.due <= clock.now) {
        t.due += t.every;
        t.fn();
      }
    }
  }
  function advance(ms) {
    assert.equal(ms % 1000, 0, "tests advance time in whole seconds");
    let remaining = ms;
    while (remaining > 0) {
      const step = Math.min(1000, remaining);
      clock.now += step;
      remaining -= step;
      runDue();
    }
  }

  // Date replacement: `new Date(ts)` works, `Date.now()` follows the fake clock.
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(clock.now);
      else super(...args);
    }
    static now() {
      return clock.now;
    }
  }

  // Player mock: same getProgress() formula as Spicetify's wrapper.
  const playerState = { isPaused: true, timestamp: clock.now, positionAsOfTimestamp: 0, item: null };
  const playerListeners = new Map();
  const player = {
    get data() {
      return playerState.item ? { item: playerState.item } : null;
    },
    getProgress: () => (playerState.isPaused ? 0 : clock.now - playerState.timestamp) + playerState.positionAsOfTimestamp,
    getDuration: () => (playerState.item && playerState.item.duration && playerState.item.duration.milliseconds) || 0,
    isPlaying: () => !playerState.isPaused,
    playUri: async () => {},
    addEventListener: (type, fn) => {
      if (!playerListeners.has(type)) playerListeners.set(type, []);
      playerListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const arr = playerListeners.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    }
  };
  function firePlayerEvent(type) {
    for (const fn of (playerListeners.get(type) || []).slice()) fn({ type });
  }

  const contextMenuItems = [];
  class ContextMenuItem {
    constructor(name, onClick, shouldAdd, icon, trailingIcon, disabled) {
      this.name = name;
      this.onClick = onClick;
      this.shouldAdd = shouldAdd;
      this.icon = icon;
      this.registered = false;
    }
    register() {
      this.registered = true;
      contextMenuItems.push(this);
    }
    deregister() {
      this.registered = false;
    }
  }

  const notifications = [];
  const logs = [];
  const consoleMock = {
    log: (...a) => logs.push(a.join(" ")),
    warn: (...a) => logs.push("WARN " + a.join(" ")),
    error: (...a) => logs.push("ERROR " + a.join(" "))
  };

  const Spicetify = {
    Player: player,
    LocalStorage: {
      get: (k) => storage.getItem(k),
      set: (k, v) => storage.setItem(k, v),
      remove: (k) => storage.removeItem(k),
      clear: () => storage.clear()
    },
    ContextMenu: { Item: ContextMenuItem },
    showNotification: (message, isError, msTimeout) => notifications.push({ message, isError, msTimeout }),
    Config: { extensions: ["spiceify-stats.js"] }
  };

  const sandbox = {
    console: consoleMock,
    Spicetify,
    localStorage: storage,
    Date: FakeDate,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init && init.detail;
      }
    },
    addEventListener,
    removeEventListener,
    dispatchEvent
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(EXT_SRC, sandbox, { filename: "extension/spiceify-stats.js" });

  function startTrack(item, opts = {}) {
    const { at = 0, fireSongchange = true, playing = true } = opts;
    playerState.item = item;
    playerState.positionAsOfTimestamp = at;
    playerState.timestamp = clock.now;
    playerState.isPaused = !playing;
    if (fireSongchange) firePlayerEvent("songchange");
  }
  function pause() {
    if (playerState.isPaused) return;
    playerState.positionAsOfTimestamp = player.getProgress();
    playerState.timestamp = clock.now;
    playerState.isPaused = true;
    firePlayerEvent("onplaypause");
  }
  function resume() {
    if (!playerState.isPaused) return;
    playerState.timestamp = clock.now;
    playerState.isPaused = false;
    firePlayerEvent("onplaypause");
  }
  function seekTo(position) {
    playerState.positionAsOfTimestamp = position;
    playerState.timestamp = clock.now;
  }
  function loopToStart() {
    // Repeat-one boundary: progress wraps to 0 while playback continues.
    playerState.positionAsOfTimestamp = 0;
    playerState.timestamp = clock.now;
  }
  function stopPlayback() {
    playerState.item = null;
    playerState.isPaused = true;
    firePlayerEvent("songchange");
  }
  function setItem(item) {
    playerState.item = item;
    firePlayerEvent("songchange");
  }

  return {
    sandbox,
    Spicetify,
    player,
    playerState,
    clock,
    storage,
    storageMap,
    notifications,
    contextMenuItems,
    logs,
    advance,
    startTrack,
    pause,
    resume,
    seekTo,
    loopToStart,
    stopPlayback,
    setItem,
    firePlayerEvent,
    dispatchWindowEvent: (type) => dispatchEvent({ type }),
    memState: () => sandbox.SpicetifyStats.getState(),
    storedState: () => JSON.parse(storage.getItem(STORAGE_KEY) || "null"),
    getTodayPlays: () => sandbox.SpicetifyStats.getTodayPlays()
  };
}

// ---------------------------------------------------------------------------
// Custom app bundle loader (as Spicetify concatenates index.js + subfiles)
// ---------------------------------------------------------------------------

function loadCustomApp(storageSnapshot, extensions = ["spiceify-stats.js"]) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "custom-app", "manifest.json"), "utf8"));
  let code = fs.readFileSync(path.join(ROOT, "custom-app", "index.js"), "utf8");
  for (const sub of manifest.subfiles) {
    code += "\n" + fs.readFileSync(path.join(ROOT, "custom-app", sub), "utf8");
  }
  const store = new Map(Object.entries(storageSnapshot || {}));
  const localStorageMock = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    }
  };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Spicetify: {
      React: {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
        useState: (init) => [typeof init === "function" ? init() : init, () => {}],
        useEffect: () => {},
        useMemo: (fn) => fn(),
        useRef: (v) => ({ current: v })
      },
      LocalStorage: {
        get: localStorageMock.getItem,
        set: localStorageMock.setItem,
        remove: localStorageMock.removeItem,
        clear: () => store.clear()
      },
      Config: { extensions },
      Player: { playUri: async () => {} }
    },
    localStorage: localStorageMock
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "spicetify-stats-bundle.js" });
  return { app: sandbox, store };
}

// ---------------------------------------------------------------------------
// Tests: listener / counting rules
// ---------------------------------------------------------------------------

test("counts one play after 30s of playback and updates track, album, artist, year, daily, monthly, hourly", () => {
  const h = createHarness();
  const start = h.clock.now;
  const track = makeTrack("a1", "Track A1", {
    albumId: "ALB1",
    albumName: "Album One",
    artists: [
      { uri: "spotify:artist:x1", name: "Artist X" },
      { uri: "spotify:artist:y1", name: "Artist Y" }
    ],
    durationMs: 210000
  });
  h.startTrack(track);
  assert.equal(h.memState().totals.plays, 0);

  h.advance(29000);
  assert.equal(h.memState().totals.plays, 0, "must not count before 30s");
  h.advance(1000);

  const s = h.memState();
  assert.equal(s.totals.plays, 1);
  assert.equal(s.totals.msListened, 30000);
  assert.equal(s.tracks[track.uri].plays, 1);
  assert.equal(s.tracks[track.uri].name, "Track A1");
  assert.equal(s.albums["spotify:album:ALB1"].plays, 1);
  assert.equal(s.albums["spotify:album:ALB1"].name, "Album One");
  assert.equal(s.artists["spotify:artist:x1"].plays, 1);
  assert.equal(s.artists["spotify:artist:y1"].plays, 1);

  const year = String(new Date(start).getFullYear());
  assert.equal(s.years[year].plays, 1);
  assert.equal(s.years[year].ms, 30000);
  assert.equal(s.years[year].tracks[track.uri], 1);
  assert.equal(s.years[year].albums["spotify:album:ALB1"], 1);
  assert.equal(s.years[year].artists["spotify:artist:x1"], 1);
  assert.equal(s.years[year].artists["spotify:artist:y1"], 1);

  const dayKey = localDayKey(start);
  const monthKey = localMonthKey(start);
  const hour = new Date(start).getHours();
  const weekday = new Date(start).getDay();
  assert.equal(s.daily[dayKey].plays, 1);
  assert.equal(s.daily[dayKey].ms, 30000);
  assert.equal(s.monthly[monthKey].plays, 1);
  assert.equal(s.hourly[hour], 1);
  assert.equal(s.weekday[weekday], 1);
  assert.equal(s.years[year].daily[dayKey].plays, 1);
  assert.equal(s.years[year].monthly[monthKey].plays, 1);
  assert.equal(s.years[year].hourly[hour], 1);

  assert.equal(s.recent.length, 1);
  assert.equal(s.recent[0].uri, track.uri);
  assert.equal(s.recent[0].name, "Track A1");
  assert.equal(s.recent[0].artist, "Artist X, Artist Y");
  assert.equal(s.recent[0].album, "Album One");
  assert.equal(s.recent[0].cover, "https://example.test/cover-ALB1.jpg");

  // Persisted to localStorage through Spicetify.LocalStorage
  const stored = h.storedState();
  assert.equal(stored.totals.plays, 1);
  assert.ok(stored.updatedAt > 0);
  assert.equal(h.getTodayPlays(), 1);

  // Completion recorded once the track passes 90%
  h.advance(160000);
  const s2 = h.memState();
  assert.equal(s2.totals.plays, 1, "continuous playback must not double count");
  assert.equal(s2.totals.completions, 1);
  assert.equal(s2.totals.msListened, 190000);
});

test("pauses are not counted and listened time accumulates across pauses", () => {
  const h = createHarness();
  const track = makeTrack("b1", "Pause Test", { durationMs: 200000 });
  h.startTrack(track);

  h.advance(15000);
  h.pause();
  h.advance(60000);
  assert.equal(h.memState().totals.plays, 0);
  assert.equal(h.memState().totals.msListened, 15000, "paused time must not count");

  h.resume();
  h.advance(14000);
  assert.equal(h.memState().totals.plays, 0);
  assert.equal(h.memState().totals.msListened, 29000);

  h.advance(1000);
  assert.equal(h.memState().totals.plays, 1);
  assert.equal(h.memState().totals.msListened, 30000);
  assert.equal(h.memState().tracks[track.uri].plays, 1);
});

test("seeking forward does not count skipped time as listening", () => {
  const h = createHarness();
  const track = makeTrack("c1", "Seek Test", { durationMs: 300000 });
  h.startTrack(track);

  h.advance(5000);
  h.seekTo(125000);
  h.advance(1000);
  assert.equal(h.memState().totals.plays, 0);
  assert.equal(h.memState().totals.msListened, 5000, "seek jump must be ignored");

  h.advance(25000);
  assert.equal(h.memState().totals.plays, 1);
  assert.equal(h.memState().totals.msListened, 30000);
  assert.equal(h.memState().tracks[track.uri].plays, 1);
});

test("short tracks use a 50% threshold (30s track -> 15s, 2s track -> counted at end)", () => {
  const h1 = createHarness();
  const short = makeTrack("d1", "Shorty", { durationMs: 30000 });
  h1.startTrack(short);
  h1.advance(14000);
  assert.equal(h1.memState().totals.plays, 0);
  h1.advance(1000);
  assert.equal(h1.memState().totals.plays, 1);

  const h2 = createHarness();
  const tiny = makeTrack("d2", "Intro", { durationMs: 2000 });
  h2.startTrack(tiny);
  h2.advance(1000);
  assert.equal(h2.memState().totals.plays, 0);
  h2.advance(1000);
  assert.equal(h2.memState().totals.plays, 1);
});

test("repeat-one loops (progress wraps without songchange) count each pass", () => {
  const h = createHarness();
  const track = makeTrack("e1", "Loop Song", { durationMs: 60000 });
  h.startTrack(track);

  h.advance(60000);
  assert.equal(h.memState().totals.plays, 1);
  assert.equal(h.memState().totals.completions, 1);

  h.loopToStart();
  h.advance(31000);
  const s = h.memState();
  assert.equal(s.totals.plays, 2, "second pass must be counted");
  assert.equal(s.tracks[track.uri].plays, 2);
  assert.equal(s.albums[track.album.uri].plays, 2);
  assert.equal(s.artists[track.artists[0].uri].plays, 2);

  h.loopToStart();
  h.advance(31000);
  assert.equal(h.memState().totals.plays, 3);
});

test("ads, podcast episodes and silence are ignored", () => {
  const h = createHarness();
  const song = makeTrack("f1", "Real Song", { durationMs: 200000 });
  h.startTrack(song);
  h.advance(31000);
  assert.equal(h.memState().totals.plays, 1);

  h.startTrack({ type: "ad", uri: "spotify:ad:123", name: "Advert", duration: { milliseconds: 30000 }, metadata: {} });
  h.advance(30000);
  assert.equal(h.memState().totals.plays, 1);
  assert.equal(h.memState().tracks["spotify:ad:123"], undefined);

  h.startTrack({ type: "episode", uri: "spotify:episode:xyz", name: "Podcast ep", duration: { milliseconds: 60000 }, metadata: {} });
  h.advance(45000);
  assert.equal(h.memState().totals.plays, 1);
  assert.equal(h.memState().tracks["spotify:episode:xyz"], undefined);

  h.stopPlayback();
  h.advance(40000);
  assert.equal(h.memState().totals.plays, 1);

  const song2 = makeTrack("f2", "Song Two", { durationMs: 200000 });
  h.startTrack(song2);
  h.advance(30000);
  assert.equal(h.memState().totals.plays, 2);
  assert.equal(h.memState().tracks[song2.uri].plays, 1);
});

test("tracks skipped before the threshold count as skips (3s+), never as plays", () => {
  const h = createHarness();
  const first = makeTrack("g1", "Skipped Soon", { durationMs: 200000 });
  h.startTrack(first);
  h.advance(5000);

  const second = makeTrack("g2", "Next Song", { durationMs: 200000 });
  h.startTrack(second);
  let s = h.memState();
  assert.equal(s.totals.skips, 1);
  assert.equal(s.totals.plays, 0);
  assert.equal(s.tracks[first.uri].plays, 0);
  assert.equal(s.recent.length, 0);

  // Quick skip under 3s is neither a play nor a skip
  h.advance(2000);
  h.startTrack(makeTrack("g3", "Third", { durationMs: 200000 }));
  s = h.memState();
  assert.equal(s.totals.skips, 1);
  assert.equal(s.totals.plays, 0);
});

test("multi-artist metadata fallback (no artists array) keeps distinct artist URIs", () => {
  const h = createHarness();
  const track = makeTrack("h1", "Feature Track", {
    durationMs: 100000,
    noArtistsArray: true,
    metadata: {
      artist_name: "Main Artist, Second Artist",
      artist_uri: "spotify:artist:main",
      "artist_name:1": "Second Artist",
      "artist_uri:1": "spotify:artist:second",
      "artist_name:2": "Third Artist",
      "artist_uri:2": "spotify:artist:third"
    }
  });
  h.startTrack(track);
  h.advance(31000);

  const s = h.memState();
  assert.equal(s.tracks[track.uri].artist, "Main Artist, Second Artist, Third Artist");
  assert.equal(s.artists["spotify:artist:main"].plays, 1);
  assert.equal(s.artists["spotify:artist:second"].plays, 1);
  assert.equal(s.artists["spotify:artist:third"].plays, 1);
  assert.equal(s.artists["artist:Second Artist"], undefined, "splitting must not lose explicit URIs");
});

test("local files (spotify:local:) are counted with name-based album/artist keys", () => {
  const h = createHarness();
  const local = {
    type: "local",
    uri: "spotify:local:Some+Artist:Local+Album:Local+Jam:180",
    name: "Local Jam",
    isLocal: true,
    duration: { milliseconds: 180000 },
    album: { type: "album", uri: "", name: "Local Album", images: [] },
    artists: [{ uri: "", name: "Some Artist" }],
    metadata: { artist_name: "Some Artist", album_title: "Local Album", image_url: "" }
  };
  h.startTrack(local);
  h.advance(30000);

  const s = h.memState();
  assert.equal(s.totals.plays, 1);
  assert.equal(s.tracks[local.uri].plays, 1);
  assert.equal(s.tracks[local.uri].albumKey, "album:Some Artist:Local Album");
  assert.equal(s.albums["album:Some Artist:Local Album"].plays, 1);
  assert.equal(s.artists["artist:Some Artist"].plays, 1);
});

test("state persists to localStorage and a fresh listener instance restores it", () => {
  const h1 = createHarness();
  const t1 = makeTrack("i1", "Persisted Song", { durationMs: 200000 });
  h1.startTrack(t1);
  h1.advance(30000);
  const snapshot = Object.fromEntries(h1.storageMap);
  assert.equal(JSON.parse(snapshot[STORAGE_KEY]).totals.plays, 1);

  const h2 = createHarness({ storage: snapshot, startAt: h1.clock.now + 60000 });
  assert.equal(h2.memState().totals.plays, 1);
  assert.equal(h2.memState().tracks[t1.uri].plays, 1);

  const t2 = makeTrack("i2", "Second Song", { durationMs: 200000 });
  h2.startTrack(t2);
  h2.advance(30000);
  assert.equal(h2.memState().totals.plays, 2);
  assert.equal(h2.memState().tracks[t1.uri].plays, 1);
  assert.equal(h2.storedState().totals.plays, 2);
});

test("custom app reload event (reset/import) reloads the listener state from storage", () => {
  const h = createHarness();
  const t1 = makeTrack("j1", "Before Reset", { durationMs: 200000 });
  h.startTrack(t1);
  h.advance(30000);
  assert.equal(h.memState().totals.plays, 1);

  const fresh = {
    version: 1,
    createdAt: h.clock.now,
    updatedAt: h.clock.now,
    totals: { plays: 0, msListened: 0, skips: 0, completions: 0 },
    tracks: {},
    albums: {},
    artists: {},
    daily: {},
    monthly: {},
    hourly: new Array(24).fill(0),
    weekday: new Array(7).fill(0),
    years: {},
    recent: []
  };
  h.storage.setItem(STORAGE_KEY, JSON.stringify(fresh));
  h.dispatchWindowEvent("spiceify:stats-reload");
  assert.equal(h.memState().totals.plays, 0);
  assert.equal(h.memState().recent.length, 0);
});

test("corrupt stored JSON falls back to a fresh state without throwing", () => {
  const h = createHarness({ storage: { [STORAGE_KEY]: "{not json!!" } });
  const s = h.memState();
  assert.equal(s.totals.plays, 0);
  assert.ok(Array.isArray(s.recent));
});

test("context menu item registers and reports listen counts as a plain-text notification", () => {
  const h = createHarness();
  const track = makeTrack("m1", "Menu Song", { albumId: "MALB", durationMs: 200000 });
  h.startTrack(track);
  h.advance(30000);

  assert.equal(h.contextMenuItems.length, 1);
  const item = h.contextMenuItems[0];
  assert.equal(item.registered, true);
  assert.match(item.name, /how many times/i);
  assert.match(String(item.icon), /^<svg/);
  assert.equal(item.shouldAdd([track.uri]), true);
  assert.equal(item.shouldAdd(["spotify:album:MALB"]), true);
  assert.equal(item.shouldAdd(["spotify:artist:art-m1"]), true);
  assert.equal(item.shouldAdd(["spotify:playlist:abc"]), false);
  assert.equal(item.shouldAdd([track.uri, "spotify:track:other"]), false);

  item.onClick([track.uri]);
  assert.equal(h.notifications.length, 1);
  assert.equal(h.notifications[0].message, 'You have listened to "Menu Song" 1 time.');
  assert.equal(h.notifications[0].isError, false);
  assert.equal(h.notifications[0].msTimeout, 4000);

  item.onClick([track.album.uri]);
  assert.equal(h.notifications[1].message, 'You have listened to "Album MALB" 1 time.');

  item.onClick(["spotify:artist:art-m1"]);
  assert.equal(h.notifications[2].message, 'You have listened to Artist m1 1 time.');

  item.onClick(["spotify:album:unknown"]);
  assert.equal(h.notifications[3].message, "No counted listens for this album yet.");
});

test("debug API exposes version, storage key, state and stop()", () => {
  const h = createHarness();
  const api = h.sandbox.SpicetifyStats;
  assert.equal(api.storageKey, STORAGE_KEY);
  assert.match(api.version, /^\d+\.\d+\.\d+$/);
  assert.equal(h.sandbox.__spiceifyStatsActive, true);
  api.stop();
  const t = makeTrack("n1", "After Stop", { durationMs: 200000 });
  h.startTrack(t);
  h.advance(40000);
  assert.equal(h.memState().totals.plays, 0, "stopped listener must not count");
});

// ---------------------------------------------------------------------------
// Tests: custom app analytics (end-to-end with extension output)
// ---------------------------------------------------------------------------

function buildDataset() {
  const h = createHarness();
  const P1 = { uri: "spotify:artist:P1", name: "Artist One" };
  const P2 = { uri: "spotify:artist:P2", name: "Artist Two" };
  const P3 = { uri: "spotify:artist:P3", name: "Artist Three" };
  const A1 = makeTrack("s1", "Song One", { albumId: "AL1", albumName: "Album One", artists: [P1], durationMs: 200000 });
  const A2 = makeTrack("s2", "Song Two", { albumId: "AL1", albumName: "Album One", artists: [P1], durationMs: 200000 });
  const B1 = makeTrack("s3", "Song Three", { albumId: "AL2", albumName: "Album Two", artists: [P2], durationMs: 200000 });
  const S4 = makeTrack("s4", "Skipped Song", { albumId: "AL3", albumName: "Album Three", artists: [P3], durationMs: 200000 });

  // A1 x3, A2 x1, B1 x2, S4 skipped after 4s
  h.startTrack(A1);
  h.advance(30000);
  h.startTrack(A2);
  h.advance(30000);
  h.startTrack(A1);
  h.advance(30000);
  h.startTrack(A1); // restart same track (negative progress delta -> new pass)
  h.advance(30000);
  h.startTrack(B1);
  h.advance(30000);
  h.startTrack(S4);
  h.advance(4000);
  h.startTrack(B1);
  h.advance(30000);

  return { h, A1, A2, B1, S4 };
}

test("dashboard analytics compute KPIs, rankings and Wrapped copy from listener data", () => {
  const { h, A1, A2, B1, S4 } = buildDataset();
  const state = h.storedState();
  const { app } = loadCustomApp(Object.fromEntries(h.storageMap));

  // sanity on the extension output feeding the dashboard
  assert.equal(state.totals.plays, 6);
  assert.equal(state.totals.skips, 1);
  assert.equal(state.totals.msListened, 184000);
  assert.equal(state.tracks[A1.uri].plays, 3);
  assert.equal(state.tracks[A2.uri].plays, 1);
  assert.equal(state.tracks[B1.uri].plays, 2);
  assert.equal(state.tracks[S4.uri].plays, 0);

  const view = app.ssComputeView(state, "all");
  assert.equal(view.isYear, false);
  assert.equal(view.year, "all");
  assert.equal(view.plays, 6);
  assert.equal(view.ms, 184000);
  assert.equal(view.uniqueSongs, 3, "songs with 0 plays are excluded");
  assert.equal(view.uniqueAlbums, 2);
  assert.equal(view.uniqueArtists, 2);
  assert.equal(view.activeDays, 1);
  assert.equal(view.bestDay.count, 6);
  assert.equal(view.avgPerActiveDay, 6);

  assert.equal(view.topTracks.length, 3);
  assert.equal(view.topTracks[0].name, "Song One");
  assert.equal(view.topTracks[0].count, 3);
  assert.equal(view.topTracks[0].artist, "Artist One");
  assert.equal(view.topTracks[0].uri, A1.uri);
  assert.equal(view.topAlbums[0].name, "Album One");
  assert.equal(view.topAlbums[0].count, 4);
  assert.equal(view.topArtists[0].name, "Artist One");
  assert.equal(view.topArtists[0].count, 4);

  assert.equal(view.hourly[20], 6);
  assert.equal(view.daily[localDayKey(h.clock.now)].plays, 6);
  assert.equal(view.monthlySeries.length, 1, "all-time monthly series only lists months with data");
  assert.equal(view.monthlySeries[0].count, 6);
  assert.equal(view.recent.length, 6);
  assert.equal(view.recent[0].uri, B1.uri);

  const year = "2026";
  const yv = app.ssComputeView(state, year);
  assert.equal(yv.isYear, true);
  assert.equal(yv.year, year);
  assert.equal(yv.plays, 6);
  assert.equal(yv.ms, 184000);
  assert.equal(yv.uniqueSongs, 3);
  assert.equal(yv.uniqueAlbums, 2);
  assert.equal(yv.topTracks[0].name, "Song One");
  assert.equal(yv.topTracks[0].count, 3);
  assert.equal(yv.topAlbums[0].count, 4);
  assert.equal(yv.topArtists[0].count, 4);
  assert.equal(yv.hourly[20], 6);
  assert.equal(yv.monthlySeries.length, 12);
  assert.equal(yv.monthlySeries[5].label, "Jun");
  assert.equal(yv.monthlySeries[5].count, 6);
  assert.equal(yv.monthlySeries[5].full, "June 2026");
  assert.equal(yv.monthlySeries[0].count, 0);
  assert.equal(yv.recent.length, 6);

  const personality = app.ssPersonality(view);
  assert.ok(personality.emoji && personality.title && personality.blurb);
  const text = app.ssWrappedText(view, "All time", personality);
  assert.match(text, /My Spiceify Stats — All time/);
  assert.match(text, /6 counted plays/);
  assert.match(text, /Top song: "Song One" — Artist One \(3 plays\)/);
  assert.match(text, /Top album: "Album One" — Artist One \(4 plays\)/);
  assert.match(text, /Top artist: Artist One \(4 plays\)/);
  assert.match(text, /#SpiceifyStats/);

  // Empty state wording
  const empty = app.ssPersonality(app.ssComputeView({ totals: {} }, "all"));
  assert.equal(empty.title, "Ready to listen");
});

test("dashboard analytics handle year filtering and fall back to all-time for unknown years", () => {
  const { h } = buildDataset();
  const state = h.storedState();
  const { app } = loadCustomApp(Object.fromEntries(h.storageMap));

  const other = app.ssComputeView(state, "1999");
  assert.equal(other.isYear, false, "unknown year falls back to all-time view");
  assert.equal(other.plays, 6);

  const yv = app.ssComputeView(state, "2026");
  assert.equal(yv.isYear, true);
});

test("streak calculation anchors on today / yesterday and finds the longest run", () => {
  const { app } = loadCustomApp({});
  const now = new Date();
  const keyFor = (offset) => localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime());

  const daily = {};
  for (const offset of [0, -1, -2, -10, -11, -12, -13, -20]) daily[keyFor(offset)] = { plays: 1, ms: 30000 };
  daily[keyFor(-30)] = { plays: 0, ms: 5000 };

  const streaks = app.ssComputeStreaks(daily);
  assert.equal(streaks.longest, 4);
  assert.equal(streaks.current >= 2, true, "run of today + 2 days must be detected (current=" + streaks.current + ")");

  const onlyOlder = {};
  onlyOlder[keyFor(-5)] = { plays: 2, ms: 60000 };
  onlyOlder[keyFor(-6)] = { plays: 1, ms: 30000 };
  const s2 = app.ssComputeStreaks(onlyOlder);
  assert.equal(s2.current, 0);
  assert.equal(s2.longest, 2);

  const none = app.ssComputeStreaks({});
  assert.equal(none.current, 0);
  assert.equal(none.longest, 0);
});

test("state normalization sanitizes imported/persisted data", () => {
  const { app } = loadCustomApp({});
  const norm = app.ssNormalize({
    totals: { plays: 3, msListened: 90000 },
    tracks: { "spotify:track:x": { uri: "spotify:track:x", name: "X", plays: 3 }, bad: "nope" },
    hourly: [1, 2, "3"],
    weekday: "not-an-array",
    years: {
      2026: { plays: 3, ms: 90000, tracks: { "spotify:track:x": 3 }, albums: { bad: -4 }, hourly: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3] },
      nope: { plays: 99 }
    },
    recent: [{ uri: "spotify:track:x", t: 1, name: "X" }, { bad: true }, null]
  });
  assert.equal(norm.totals.plays, 3);
  assert.equal(norm.totals.msListened, 90000);
  assert.equal(norm.tracks.bad, undefined);
  assert.equal(norm.hourly.length, 24);
  assert.equal(norm.hourly[2], 3);
  assert.equal(norm.weekday.length, 7);
  assert.equal(norm.weekday[0], 0);
  assert.equal(norm.years["2026"].plays, 3);
  assert.equal(norm.years["2026"].tracks["spotify:track:x"], 3);
  assert.equal(norm.years["2026"].albums.bad, undefined, "non-positive counts are dropped");
  assert.equal(norm.years.nope, undefined, "non-year keys are dropped");
  assert.equal(norm.recent.length, 1);
  assert.equal(norm.recent[0].uri, "spotify:track:x");

  const fresh = app.ssNormalize(null);
  assert.equal(fresh.totals.plays, 0);
  assert.equal(fresh.recent.length, 0);
  assert.equal(fresh.hourly.length, 24);
});

test("custom app entry render() returns the stats app element", () => {
  const { app } = loadCustomApp({});
  assert.equal(typeof app.render, "function");
  const el = app.render();
  assert.ok(el && typeof el === "object");
  assert.equal(el.type, app.StatsApp);
  assert.equal(typeof app.StatsApp, "function");
});

// ---------------------------------------------------------------------------

console.log("");
if (failures.length) {
  console.error("✗ " + failures.length + " failed, " + passed + " passed");
  process.exit(1);
}
console.log("✓ all " + passed + " tests passed");
