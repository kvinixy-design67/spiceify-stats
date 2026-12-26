#!/usr/bin/env node
/**
 * Spiceify Stats — dashboard render smoke tests.
 *
 * Server-renders the real custom app bundle (index.js + manifest subfiles)
 * with React + ReactDOMServer for every tab, in populated / empty / year-view
 * / listener-inactive states, and fails on any React warning or exception.
 *
 * Requires devDependencies (`npm install`). If react / react-dom aren't
 * installed, the file prints a skip notice and exits 0 so the zero-install
 * counting tests still work on their own.
 */

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const STORAGE_KEY = "spiceify:stats:v1";

let React;
let ReactDOMServer;
try {
  React = require("react");
  ReactDOMServer = require("react-dom/server");
} catch (e) {
  console.log("  skip  react/react-dom are not installed — run `npm install` to enable render tests");
  process.exit(0);
}

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ok    " + name);
  } catch (e) {
    failures.push({ name, error: e });
    const stack = e && e.stack ? e.stack.split("\n").slice(0, 6).join("\n          ") : String(e);
    console.error("  FAIL  " + name + "\n          " + stack);
  }
}

// ---------------------------------------------------------------------------
// Bundle loader (mirrors how Spicetify concatenates index.js + manifest.subfiles)
// ---------------------------------------------------------------------------

function loadApp(storageObject, options = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "custom-app", "manifest.json"), "utf8"));
  let code = fs.readFileSync(path.join(ROOT, "custom-app", "index.js"), "utf8");
  for (const sub of manifest.subfiles) {
    code += "\n" + fs.readFileSync(path.join(ROOT, "custom-app", sub), "utf8");
  }

  const store = new Map(Object.entries(storageObject || {}));
  const localStorageMock = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
  const listenerActive = options.listenerActive !== false;

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Spicetify: {
      React,
      LocalStorage: {
        get: localStorageMock.getItem,
        set: localStorageMock.setItem,
        remove: localStorageMock.removeItem,
        clear: () => store.clear()
      },
      Config: { extensions: listenerActive ? ["spiceify-stats.js"] : ["bookmark.js"] },
      Player: { playUri: async () => {} }
    },
    window: {
      __spiceifyStatsActive: listenerActive,
      localStorage: localStorageMock,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {}
    },
    localStorage: localStorageMock
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "spicetify-stats-bundle.js" });
  return sandbox;
}

function render(element, label) {
  const logged = [];
  const origError = console.error;
  const origWarn = console.warn;
  console.error = (...args) => logged.push(args.map(String).join(" "));
  console.warn = (...args) => logged.push("WARN " + args.map(String).join(" "));
  let html;
  try {
    html = ReactDOMServer.renderToString(element);
  } finally {
    console.error = origError;
    console.warn = origWarn;
  }
  assert.equal(logged.length, 0, label + " produced React warnings:\n        " + logged.join("\n        "));
  assert.ok(typeof html === "string" && html.length > 100, label + " rendered no HTML");
  return html;
}

function mustInclude(html, needles, label) {
  for (const needle of needles) {
    assert.ok(html.includes(needle), label + " HTML should include: " + needle);
  }
}

// ---------------------------------------------------------------------------
// Fixtures (same schema the extension writes to localStorage)
// ---------------------------------------------------------------------------

function buildFixture() {
  const HOUR = 3600000;
  const DAY = 86400000;
  const now = Date.UTC(2026, 5, 15, 20, 0, 0);
  const totalMs = 42 * 210000 + 17 * 210000 + 9 * 220000; // 14,370,000
  const hourly = [0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 6, 5, 4, 3, 2, 6, 3, 2, 1, 0]; // sum 68
  const weekday = [5, 12, 14, 13, 11, 9, 4]; // Sun..Sat, sum 68
  const daily = {
    "2026-06-13": { plays: 23, ms: 4860000 },
    "2026-06-14": { plays: 25, ms: 5270000 },
    "2026-06-15": { plays: 20, ms: 4240000 }
  };
  const monthly = { "2026-06": { plays: 68, ms: totalMs } };

  return {
    version: 1,
    createdAt: now - 40 * DAY,
    updatedAt: now - HOUR,
    totals: { plays: 68, msListened: totalMs, skips: 5, completions: 23 },
    tracks: {
      "spotify:track:t1": {
        uri: "spotify:track:t1",
        name: "Midnight Drive",
        artist: "Neon Waves",
        artists: [{ key: "spotify:artist:a1", name: "Neon Waves", uri: "spotify:artist:a1" }],
        album: "After Hours",
        albumUri: "spotify:album:al1",
        albumKey: "spotify:album:al1",
        cover: "https://example.test/cover1.jpg",
        durationMs: 210000,
        plays: 42,
        ms: 8820000,
        completions: 12,
        firstPlayed: now - 40 * DAY,
        lastPlayed: now - HOUR
      },
      "spotify:track:t2": {
        uri: "spotify:track:t2",
        name: "Sunrise Run",
        artist: "Neon Waves",
        artists: [{ key: "spotify:artist:a1", name: "Neon Waves", uri: "spotify:artist:a1" }],
        album: "After Hours",
        albumUri: "spotify:album:al1",
        albumKey: "spotify:album:al1",
        cover: "https://example.test/cover1.jpg",
        durationMs: 210000,
        plays: 17,
        ms: 3570000,
        completions: 5,
        firstPlayed: now - 35 * DAY,
        lastPlayed: now - 2 * HOUR
      },
      "spotify:track:t3": {
        uri: "spotify:track:t3",
        name: "Quiet Static",
        artist: "Paper Planes",
        artists: [{ key: "spotify:artist:a2", name: "Paper Planes", uri: "spotify:artist:a2" }],
        album: "Low Orbit",
        albumUri: "spotify:album:al2",
        albumKey: "spotify:album:al2",
        cover: "",
        durationMs: 220000,
        plays: 9,
        ms: 1980000,
        completions: 3,
        firstPlayed: now - 20 * DAY,
        lastPlayed: now - 3 * HOUR
      }
    },
    albums: {
      "spotify:album:al1": {
        uri: "spotify:album:al1",
        name: "After Hours",
        artist: "Neon Waves",
        artistUri: "spotify:artist:a1",
        cover: "https://example.test/cover1.jpg",
        plays: 59,
        ms: 12390000,
        firstPlayed: now - 40 * DAY,
        lastPlayed: now - HOUR
      },
      "spotify:album:al2": {
        uri: "spotify:album:al2",
        name: "Low Orbit",
        artist: "Paper Planes",
        artistUri: "spotify:artist:a2",
        cover: "",
        plays: 9,
        ms: 1980000,
        firstPlayed: now - 20 * DAY,
        lastPlayed: now - 3 * HOUR
      }
    },
    artists: {
      "spotify:artist:a1": {
        uri: "spotify:artist:a1",
        name: "Neon Waves",
        cover: "https://example.test/cover1.jpg",
        plays: 59,
        ms: 12390000,
        firstPlayed: now - 40 * DAY,
        lastPlayed: now - HOUR
      },
      "spotify:artist:a2": {
        uri: "spotify:artist:a2",
        name: "Paper Planes",
        cover: "",
        plays: 9,
        ms: 1980000,
        firstPlayed: now - 20 * DAY,
        lastPlayed: now - 3 * HOUR
      }
    },
    daily,
    monthly,
    hourly,
    weekday,
    years: {
      2026: {
        plays: 68,
        ms: totalMs,
        tracks: { "spotify:track:t1": 42, "spotify:track:t2": 17, "spotify:track:t3": 9 },
        albums: { "spotify:album:al1": 59, "spotify:album:al2": 9 },
        artists: { "spotify:artist:a1": 59, "spotify:artist:a2": 9 },
        daily,
        monthly,
        hourly: hourly.slice(),
        weekday: weekday.slice()
      }
    },
    recent: [
      { t: now - HOUR, uri: "spotify:track:t1", name: "Midnight Drive", artist: "Neon Waves", album: "After Hours", albumKey: "spotify:album:al1", cover: "https://example.test/cover1.jpg", ms: 30000 },
      { t: now - 2 * HOUR, uri: "spotify:track:t2", name: "Sunrise Run", artist: "Neon Waves", album: "After Hours", albumKey: "spotify:album:al1", cover: "https://example.test/cover1.jpg", ms: 31000 },
      { t: now - 3 * HOUR, uri: "spotify:track:t3", name: "Quiet Static", artist: "Paper Planes", album: "Low Orbit", albumKey: "spotify:album:al2", cover: "", ms: 45000 }
    ]
  };
}

const FIXTURE = buildFixture();

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("render() returns the dashboard element and the populated overview renders completely", () => {
  const app = loadApp({ [STORAGE_KEY]: JSON.stringify(FIXTURE) });
  const element = app.render();
  assert.equal(element.type, app.StatsApp);
  const html = render(element, "StatsApp(populated)");
  mustInclude(
    html,
    [
      "Spiceify Stats",
      "Your listening, by the numbers",
      "Spiceify Wrapped",
      "Repeat Offender",
      "Copy Wrapped summary",
      "Counted plays",
      "Listening time",
      "Unique songs",
      "Unique albums",
      "Unique artists",
      "Active days",
      "Current streak",
      "Best day",
      "Top songs",
      "Top albums",
      "Top artists",
      "Monthly activity",
      "Listening by hour",
      "Day of the week",
      "Recent counted listens",
      "Midnight Drive",
      "Neon Waves",
      "After Hours",
      "Low Orbit",
      "Paper Planes",
      "Quiet Static",
      "Spiceify Stats v1.0.0"
    ],
    "StatsApp(populated)"
  );
  assert.ok(!html.includes("Your listening story starts with one song"), "populated dashboard must not show onboarding");
  assert.ok(!html.includes("listener extension isn"), "active listener must not show the inactive banner");
  // Bar widths should reflect the 42 / 59 / 59 leaders (100%)
  assert.ok(html.includes("width:100%"), "top bar should be rendered at 100% width");
});

test("empty stats render the onboarding hero, zeroed KPIs and the inactive-listener banner", () => {
  const app = loadApp({}, { listenerActive: false });
  const html = render(React.createElement(app.StatsApp), "StatsApp(empty)");
  mustInclude(
    html,
    [
      "Your listening story starts with one song",
      "All time",
      "no counted plays yet",
      "keep listening",
      "listener extension isn"
    ],
    "StatsApp(empty)"
  );
  assert.ok(!html.includes("Copy Wrapped summary"), "empty state must not render the Wrapped hero");
  assert.ok(!html.includes("Top songs"), "charts are hidden until there is activity");
  assert.ok(html.includes("0"), "KPIs render zero values");
});

test("inactive listener shows the enable banner even when stats exist", () => {
  const app = loadApp({ [STORAGE_KEY]: JSON.stringify(FIXTURE) }, { listenerActive: false });
  const html = render(React.createElement(app.StatsApp), "StatsApp(inactive)");
  mustInclude(html, ["listener extension isn", "spicetify config extensions spiceify-stats.js &amp;&amp; spicetify apply", "Midnight Drive"], "StatsApp(inactive)");
});

test("OverviewTab renders a selected year view and the copied state", () => {
  const app = loadApp({ [STORAGE_KEY]: JSON.stringify(FIXTURE) });
  const state = app.ssNormalize(FIXTURE);
  const view = app.ssComputeView(state, "2026");
  const personality = app.ssPersonality(view);
  const html = render(
    React.createElement(app.OverviewTab, {
      view,
      state,
      personality,
      onCopy() {},
      copied: true,
      play() {},
      extActive: true
    }),
    "OverviewTab(2026)"
  );
  mustInclude(html, ["Spiceify Wrapped • 2026", "✓ Copied!", "Top songs", "Midnight Drive"], "OverviewTab(2026)");
  assert.ok(html.includes("2026") && !html.includes("Spiceify Wrapped • All time"));
});

test("SongsTab renders all-time rows, sort options, search and play buttons; empty state works", () => {
  const app = loadApp({ [STORAGE_KEY]: JSON.stringify(FIXTURE) });
  const state = app.ssNormalize(FIXTURE);
  const viewAll = app.ssComputeView(state, "all");
  const html = render(React.createElement(app.SongsTab, { view: viewAll, play() {} }), "SongsTab(all)");
  mustInclude(
    html,
    [
      "Search songs, artists, albums",
      "Most played",
      "Most time listened (all-time)",
      "Recently played",
      "Name A",
      "3 songs",
      "All time",
      "Midnight Drive",
      "Sunrise Run",
      "Quiet Static",
      'aria-label="Play Midnight Drive"',
      "2h 27m",
      ">1h<"
    ],
    "SongsTab(all)"
  );

  const viewYear = app.ssComputeView(state, "2026");
  const htmlYear = render(React.createElement(app.SongsTab, { view: viewYear, play() {} }), "SongsTab(2026)");
  mustInclude(htmlYear, ["3 songs", "2026", "Midnight Drive"], "SongsTab(2026)");
  assert.ok(!htmlYear.includes("Most time listened (all-time)"), "time sort is hidden in year view (no per-year ms)");

  const emptyState = app.ssNormalize(null);
  const emptyView = app.ssComputeView(emptyState, "all");
  const htmlEmpty = render(React.createElement(app.SongsTab, { view: emptyView, play() {} }), "SongsTab(empty)");
  mustInclude(htmlEmpty, ["0 songs", "No counted plays in this period yet."], "SongsTab(empty)");
});

test("AlbumsTab and ArtistsTab render grids/tables and empty states", () => {
  const app = loadApp({ [STORAGE_KEY]: JSON.stringify(FIXTURE) });
  const state = app.ssNormalize(FIXTURE);
  const view = app.ssComputeView(state, "all");

  const albumsHtml = render(React.createElement(app.AlbumsTab, { view, play() {} }), "AlbumsTab(all)");
  mustInclude(
    albumsHtml,
    ["2 albums with counted plays", "After Hours", "Neon Waves", "Low Orbit", "Paper Planes", "59 plays", "9 plays", "Last:", 'aria-label="Play After Hours"'],
    "AlbumsTab(all)"
  );

  const artistsHtml = render(React.createElement(app.ArtistsTab, { view, play() {} }), "ArtistsTab(all)");
  mustInclude(
    artistsHtml,
    ["2 artists with counted plays", "Neon Waves", "Paper Planes", "59", "9", 'aria-label="Play Neon Waves"', 'aria-label="Play Paper Planes"'],
    "ArtistsTab(all)"
  );

  const emptyView = app.ssComputeView(app.ssNormalize(null), "all");
  const albumsEmpty = render(React.createElement(app.AlbumsTab, { view: emptyView, play() {} }), "AlbumsTab(empty)");
  mustInclude(albumsEmpty, ["0 albums with counted plays", "No counted album plays in this period yet."], "AlbumsTab(empty)");
  const artistsEmpty = render(React.createElement(app.ArtistsTab, { view: emptyView, play() {} }), "ArtistsTab(empty)");
  mustInclude(artistsEmpty, ["0 artists with counted plays", "No counted artist plays in this period yet."], "ArtistsTab(empty)");
});

test("DataTab renders backup tools, rules, snapshot and armed/inactive variants", () => {
  const app = loadApp({ [STORAGE_KEY]: JSON.stringify(FIXTURE) });
  const state = app.ssNormalize(FIXTURE);
  const baseProps = {
    data: state,
    extActive: true,
    onExport() {},
    onImportClick() {},
    onReset() {},
    resetArmed: false,
    setResetArmed() {},
    message: "Backup exported (281.1 KB).",
    fileInputRef: { current: null },
    onFileChange() {}
  };

  const html = render(React.createElement(app.DataTab, baseProps), "DataTab");
  mustInclude(
    html,
    [
      "Backup",
      "restore",
      "spiceify:stats:v1",
      "Export JSON",
      "Import JSON",
      "Danger zone",
      "Reset all stats",
      "How counting works",
      "Storage snapshot",
      "Counted plays",
      "Songs with counted plays",
      "Recent events stored",
      "Storage used",
      "Listener extension: active",
      "Backup exported (281.1 KB).",
      "30 seconds",
      "localStorage only"
    ],
    "DataTab"
  );
  assert.ok(!html.includes("Click again to confirm reset"), "reset should require arming first");
  assert.ok(!html.includes("Listener extension: not detected"));

  const armed = render(React.createElement(app.DataTab, Object.assign({}, baseProps, { resetArmed: true })), "DataTab(armed)");
  mustInclude(armed, ["Click again to confirm reset", "Cancel"], "DataTab(armed)");

  const inactive = render(
    React.createElement(app.DataTab, Object.assign({}, baseProps, { extActive: false, data: app.ssNormalize(null), message: "" })),
    "DataTab(empty, inactive)"
  );
  mustInclude(inactive, ["Listener extension: not detected"], "DataTab(empty, inactive)");
});

test("custom app bundle evaluates with an empty storage and renders without a listener extension", () => {
  const app = loadApp({}, { listenerActive: false });
  const html = render(React.createElement(app.StatsApp), "StatsApp(no storage, no listener)");
  mustInclude(html, ["Spiceify Stats", "Your listening story starts with one song", "listener extension isn"], "StatsApp(no storage, no listener)");
});

// ---------------------------------------------------------------------------

console.log("");
if (failures.length) {
  console.error("✗ " + failures.length + " failed, " + passed + " passed");
  process.exit(1);
}
console.log("✓ all " + passed + " render tests passed");
