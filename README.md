# Spiceify Stats 🎧📊

**Spotify-Wrapped-style listening statistics for the official Spotify desktop client — powered by [Spicetify](https://spicetify.app).**

Spiceify Stats is a tiny, local-only **Spicetify extension + Custom App** that counts how many times you listen to every song, album and artist, then turns those counts into a dashboard with wrapped-style highlights.

The repo also ships a second, standalone extension — **[Spiceify Crossfade](#spiceify-crossfade-)** — which controls Spotify's own native crossfade setting (on/off + 1–12 s length) from the playbar and reports honestly when your account tier won't engage Spotify's engine.

- 🔁 **Automatic listen counting** in the background — no buttons to press while you listen.
- 🎵 **Counts per song, per album and per artist** (plus plays, skips and completed listens).
- 📈 **Wrapped-style dashboard**: top songs / albums / artists, monthly activity chart, hour-of-day rhythm, weekday breakdown, streaks, best day, recent listens and a “personality” card you can copy and share.
- 🖱️ **Right-click query**: right-click any track, album or artist → *“Spiceify Stats: how many times have I listened?”*
- 📤 **Export / import JSON** backup, and a two-step **reset**.
- 🔒 **100% local**: no account, no server, no network requests — everything lives in `localStorage` on your computer.
- ⚡ **Spiceify Crossfade** (bonus extension): controls Spotify's native crossfade setting from the playbar — on/off, 1–12 s length, honest Spotify Free/Premium status, and it never skips tracks.
- 🧪 **Tested** with zero-dependency Node tests covering both extensions plus server-rendered dashboard smoke tests (19 counting + 41 crossfade + 8 render tests).

> Not affiliated with Spotify or Spicetify. For personal use with the official Spotify desktop app on Windows, macOS and Linux.

---

## Table of contents

- [Preview](#preview)
- [How counting works](#how-counting-works)
- [Requirements](#requirements)
- [Installation](#installation)
- [Usage](#usage)
- [Spiceify Crossfade](#spiceify-crossfade-)
- [Data & privacy](#data--privacy)
- [Project structure](#project-structure)
- [How it works](#how-it-works)
- [Development & testing](#development--testing)
- [Troubleshooting](#troubleshooting)
- [Uninstall](#uninstall)
- [Roadmap](#roadmap)
- [Publishing to the Spicetify Marketplace](#publishing-to-the-spicetify-marketplace)
- [Contributing](#contributing)
- [License](#license)

---

## Preview

![Spiceify Stats dashboard preview](preview.png)

*The real dashboard rendered with demo data — `preview.png` is also the Marketplace card image.*

The custom app adds **Spiceify Stats** to Spotify's left sidebar and renders this layout:

```
┌──────────────────────────────────────────────────────────────────────────┐
│ SPICEIFY STATS                             Period: [ All time ▾ ]         │
│ Your listening, by the numbers                                           │
│ Spotify Wrapped-style statistics, counted live on this device.          │
│                                                                          │
│ Overview │ Songs │ Albums │ Artists │ Data                               │
├──────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────────────────────────────────────────────────────────┐ │
│ │ SPICEIFY WRAPPED • ALL TIME                                          │ │
│ │ 🦉 Night Owl                                                         │ │
│ │ 41% of your listens happen between 9pm and 5am…                      │ │
│ │ ┌────────────┐ ┌────────────┐ ┌────────────┐ ┌────────────┐          │ │
│ │ │ 68         │ │ 3h 59m     │ │ Midnight   │ │ After      │          │ │
│ │ │COUNTED     │ │LISTENING   │ │ Drive      │ │ Hours      │          │ │
│ │ │PLAYS       │ │TIME        │ │42 plays    │ │59 plays    │          │ │
│ │ └────────────┘ └────────────┘ └────────────┘ └────────────┘          │ │
│ │ [ Copy Wrapped summary ]  [ ▶ Play top song ]                        │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│                                                                          │
│ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ …            │
│ │ Counted │ │ Listening│ │ Unique  │ │ Unique  │ │ Unique  │              │
│ │ plays   │ │ time    │ │ songs   │ │ albums  │ │ artists │              │
│ │ 68      │ │ 3h 59m  │ │ 3       │ │ 2       │ │ 2       │              │
│ └─────────┘ └─────────┘ └─────────┘ └─────────┘ └─────────┘              │
│                                                                          │
│ ┌───────────────────────┐ ┌───────────────────────┐ ┌──────────────────┐ │
│ │ Top songs             │ │ Top albums            │ │ Top artists      │ │
│ │ 1 Midnight Drive ████ │ │ 1 After Hours  ██████ │ │ 1 Neon Waves ███ │ │
│ │ 2 Sunrise Run   ██    │ │ 2 Low Orbit    ██     │ │ 2 Paper Planes █ │ │
│ └───────────────────────┘ └───────────────────────┘ └──────────────────┘ │
│ ┌───────────────────────┐ ┌───────────────────────┐ ┌──────────────────┐ │
│ │ Monthly activity ▁▃█▅ │ │ Listening by hour ▁▂▅ │ │ Day of the week  │ │
│ └───────────────────────┘ └───────────────────────┘ └──────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```

Tabs:

| Tab | What it shows |
| --- | --- |
| **Overview** | Wrapped hero card + KPI cards + Top songs / albums / artists + monthly, hourly and weekday charts + recent counted listens. |
| **Songs** | Searchable table of every counted song with plays, listening time, last played, and a ▶ button to play it. Sort by plays, time (all-time), recency or name. |
| **Albums** | Album artwork grid with total plays, listening time and last played. |
| **Artists** | Ranked artist table with plays, listening time and last played. |
| **Data** | Export/import JSON backup, reset all stats, counting-rule summary and a storage snapshot. |

Use the **Period** selector in the header to switch between **All time** and any year with recorded plays.

### Spiceify Crossfade

![Spiceify Crossfade preview](crossfade/preview.png)

*`crossfade/preview.png` — the standalone Crossfade extension: native crossfade overview, settings panel and playbar button.*

---

## How counting works

The background listener (`extension/spiceify-stats.js`) polls Spotify's playback state once per second and only counts **actual listening time**:

| Situation | Behaviour |
| --- | --- |
| Normal track | A **play** is counted once playback reaches **30 seconds** — or **50% of the track** for songs shorter than a minute (floor 1.5s). |
| Pauses / buffering | Not counted. Listening time accumulates across pauses. |
| Seeking forward | Skipped time is **not** counted as listening; the seek itself doesn't create plays. |
| Repeat-one loops | Each pass counts again once its own threshold is reached. |
| Skipping a track early | Listened 3s+ but never reached the threshold → counted as a **skip**, never as a play. Under 3s is ignored. |
| Ads, podcasts/episodes, videos | Ignored — only `spotify:track:*` and local files (`spotify:local:*`) are counted. |
| Completed listens | A completion is recorded separately once you've listened to 90% of the track. |
| Multi-artist tracks | Each credited artist gets the play. |
| Restart mid-track | Listening time carries over (restarting before the threshold doesn't reset progress). |

What gets recorded per counted play:

- **Track**: name, artists, album, cover, duration, plays, total listening ms, completions, first/last played.
- **Album**: name, artist, cover, plays, listening ms, first/last played.
- **Artist**: name, cover, plays, listening ms, first/last played.
- **Time buckets**: daily (`YYYY-MM-DD`), monthly (`YYYY-MM`), hourly (24), weekday (7) — plays and/or listening ms.
- **Per year**: plays, ms, plays per track / album / artist, daily & monthly buckets, hourly & weekday histograms.
- **Recent events**: newest-first list (capped at 300) with timestamp, track, artist, album, cover and listened ms.

> Thresholds and caps are constants at the top of `extension/spiceify-stats.js` if you want to tune them.

---

## Requirements

- The **official Spotify desktop client** on Windows, macOS or Linux (Stats tested with Spotify 1.3.14.3042 + Spicetify CLI 2.46.7 on macOS).
- The **Spicetify CLI** installed and working (`spicetify backup apply` works). See the [Spicetify getting-started guide](https://spicetify.app/docs/getting-started).
- For the install scripts: nothing else.
- For development/tests: **Node.js 18+** (only needed to run the repo checks/tests).
- **Spiceify Crossfade** needs a Spotify build that exposes the native playback crossfade settings; if yours doesn't, the panel says so and the extension stays dormant. Audible overlap from Spotify's engine requires a supported (Premium) account — on Spotify Free the setting is still saved, but the panel and playbar tell you Spotify won't overlap songs.

---

## Installation

### Option A — one-command installers

**macOS / Linux:**

```bash
git clone https://github.com/kvinixy-design67/spiceify-stats.git
cd spiceify-stats
./install.sh                 # Spiceify Stats + Spiceify Crossfade
./install.sh --stats-only    # only Spiceify Stats
./install.sh --crossfade-only # only the Crossfade extension
```

The script copies the listener extension to `~/.config/spicetify/Extensions/spiceify-stats.js`, copies the custom app to `~/.config/spicetify/CustomApps/spiceify-stats/`, registers both, and runs `spicetify apply`. By default it also copies `crossfade/spiceify-crossfade.js` to `~/.config/spicetify/Extensions/spiceify-crossfade.js` and registers it.

**Windows (PowerShell):**

```powershell
git clone https://github.com/kvinixy-design67/spiceify-stats.git
cd spiceify-stats
powershell -ExecutionPolicy Bypass -File .\install.ps1                  # both
powershell -ExecutionPolicy Bypass -File .\install.ps1 -StatsOnly       # only Stats
powershell -ExecutionPolicy Bypass -File .\install.ps1 -CrossfadeOnly   # only Crossfade
```

The script does the same using `%APPDATA%\spicetify`.

Both scripts respect `SPICETIFY_CONFIG` if you have set a custom Spicetify config folder (`install.ps1` also accepts `-ConfigDir`).

The scripts copy the files, register the components and run `spicetify apply`. `apply` patches Spotify's files while Spotify is running, so if it was already open, **quit and reopen Spotify** afterwards to load the new extension and app.

> On macOS, `spicetify apply` needs **App Management** permission for the app you run it from (System Settings → Privacy & Security → App Management). If your terminal isn't listed/allowed, Spicetify reports "Cannot write to Spotify's application files" — allow your terminal app there, reopen it and re-run `./install.sh`.

If you don't want to clone, download the repository ZIP, extract it and run the same script from the extracted folder.

### Option B — manual install

1. Copy the extension:

   ```bash
   # macOS / Linux
   cp extension/spiceify-stats.js ~/.config/spicetify/Extensions/spiceify-stats.js
   ```

   ```powershell
   # Windows (PowerShell)
   New-Item -ItemType Directory -Force "$env:APPDATA\spicetify\Extensions" | Out-Null
   Copy-Item extension\spiceify-stats.js "$env:APPDATA\spicetify\Extensions\spiceify-stats.js"
   ```

2. Copy the custom app folder:

   ```bash
   # macOS / Linux
   mkdir -p ~/.config/spicetify/CustomApps/spiceify-stats
   cp custom-app/* ~/.config/spicetify/CustomApps/spiceify-stats/
   ```

   ```powershell
   # Windows (PowerShell)
   $dst = "$env:APPDATA\spicetify\CustomApps\spiceify-stats"
   New-Item -ItemType Directory -Force $dst | Out-Null
   Copy-Item custom-app\* $dst -Recurse -Force
   ```

3. Register and apply:

   ```bash
   spicetify config extensions spiceify-stats.js
   spicetify config custom_apps spiceify-stats
   spicetify apply
   ```

4. Open Spotify → click **Spiceify Stats** in the left sidebar. Play a song for 30+ seconds and watch the numbers appear.

> The custom app folder must be named `spiceify-stats` — Spicetify uses the folder name as the route (`/spiceify-stats`). The `custom-app/` folder in this repo is copied to `CustomApps/spiceify-stats/`.

### Option C — Spicetify Marketplace (one click)

In **Marketplace → Extensions**, this repo lists **Spiceify Stats Listener** and **Spiceify Crossfade**; both have one-click *Install* buttons. Marketplace doesn't install custom apps yet, so for the dashboard use Option A or B.

### Option D — manual install of Spiceify Crossfade only

1. Copy the extension:

   ```bash
   # macOS / Linux
   cp crossfade/spiceify-crossfade.js ~/.config/spicetify/Extensions/spiceify-crossfade.js
   ```

   ```powershell
   # Windows (PowerShell)
   New-Item -ItemType Directory -Force "$env:APPDATA\spicetify\Extensions" | Out-Null
   Copy-Item crossfade\spiceify-crossfade.js "$env:APPDATA\spicetify\Extensions\spiceify-crossfade.js"
   ```

2. Register and apply:

   ```bash
   spicetify config extensions spiceify-crossfade.js
   spicetify apply
   ```

3. Restart Spotify → click **Spiceify Crossfade** in the playbar (right side). Full details are in [`crossfade/README.md`](crossfade/README.md).

---

## Usage

- **Dashboard**: sidebar → **Spiceify Stats**. Data updates live while the app is open (every time the listener saves, plus a 5-second polling fallback).
- **Period filter**: header dropdown → `All time` or a specific year (year views use per-year rankings and buckets).
- **Play from stats**: ▶ buttons on top songs/albums/artists, on song rows, and “Play top song” in the Wrapped card.
- **Copy Wrapped summary**: copies a text recap (personality, plays, time, top song/album/artist, best day, streaks) to your clipboard for sharing.
- **Context menu**: right-click a track, album or artist in Spotify → **“Spiceify Stats: how many times have I listened?”** → snackbar shows the count.
- **Backup / restore**: **Data** tab → *Export JSON* downloads `spiceify-stats-YYYY-MM-DD.json`; *Import JSON…* replaces the current stats with a normalized copy of that backup.
- **Reset**: **Data** tab → *Reset all stats* → *Click again to confirm reset*. This wipes everything stored, including history.
- **Today's plays**: from DevTools you can call `SpicetifyStats.getTodayPlays()`.

---

## Spiceify Crossfade ⚡

**Control Spotify's own native crossfade setting from your playbar — with an honest account-status readout and zero track skipping.** It lives in [`crossfade/`](crossfade/) and installs independently of the Stats extension.

> **What it does — and doesn't do:** Spiceify Crossfade switches Spotify's native, account-level crossfade setting on/off and sets its length (1–12 s) through `Spicetify.Platform.SettingsAPI.playback` — the same RPC-backed setting *Settings → Playback → Crossfade songs* edits. Audible overlap is produced by **Spotify's own engine**, not by this extension. It never touches playback: no `Player.next()`, no early skipping, no polling, no volume ramps. On a Spotify **Free** (ad-supported) account the native engine does not overlap tracks (engine logs showed `is_overlapping=false` even with crossfade saved at 12 s), so the extension detects `product: "free"` and tells you in the panel, the playbar and the logs.

- **Native crossfade control** — writes the account setting (`audioCrossfade` / `audioCrossfadeMs`) so it also applies on your phone.
- **Transition length 1–12 s**, default **5 s**. On first run it adopts whatever native duration your account already has.
- **Honest account-tier status** — reads `Spicetify.Platform.initialProductState` (`free`, `premium…`, or `unknown`) and surfaces `account-free` instead of pretending an overlap will happen. The setting is still saved on Free; it applies wherever Spotify's native engine runs.
- **Never skips tracks** — the v1.0.0 “early blend” (calling `Player.next()` inside the last seconds) was removed in v1.1.0: engine logs showed it is a hard mixer flush, not a crossfade. Every song plays to its natural end.
- **Playbar button + panel** — a button (`Spiceify Crossfade — on · 5 s`, or the amber Free notice) opens a panel built with `Spicetify.PopupModal` with the on/off switch, the length slider and a live status / error line.
- **Debug API** — `window.SpicetifyCrossfade` (`getState()`, `getOptions()`, `setOptions()`, `applyNative()`, `checkNow()`, `openPanel()`, `stop()`), logging under `[Spiceify Crossfade]`.

| Option | Default | What it does |
| --- | --- | --- |
| `enabled` | `true` | Master switch. Writes Spotify's native crossfade on/off. |
| `durationSec` | `5` (adopted on first run) | Overlap length in seconds, clamped to 1–12; written as `audioCrossfadeMs`. |

Options saved by v1.0.0 that no longer exist (`earlyBlend`, `smartGapless`) are ignored and dropped on the next save.

Read the full guide — behaviour table, panel, debug API, troubleshooting and uninstall — in **[`crossfade/README.md`](crossfade/README.md)**.

---

## Data & privacy

- Everything is stored **on your device** under the `localStorage` key **`spiceify:stats:v1`**, shared between the background extension and the custom app.
- Spiceify Crossfade keeps its options on your device too, under **`spiceify:crossfade:v1`**. Its only external effect is writing Spotify's own native crossfade setting (on/off + length) through Spotify's SettingsAPI — the same account setting *Settings → Playback* edits, which is therefore shared with your phone and other Spotify clients. On a Spotify Free account that setting is saved to the account but Spotify's engine doesn't overlap songs; the extension never fakes a transition by skipping.
- No analytics, no telemetry, no network requests, no account.
- The data is not synced between computers or Spotify accounts — use **Export / Import JSON** to move it.
- Spotify updates / `spicetify restore` and reinstalling Spicetify don't touch `localStorage`; clearing Spotify's app data or resetting the app's storage will remove the stats, so keep a backup via Export if it matters to you.
- The JSON schema is documented at the top of `extension/spiceify-stats.js`.

---

## Project structure

```
spiceify-stats/
├── extension/
│   └── spiceify-stats.js      # background listener: counts plays, context menu, debug API
├── custom-app/
│   ├── index.js               # entry scope: constants, storage, analytics, formatting, Wrapped copy
│   ├── UI.js                  # presentational components (artwork, bar lists, charts, Wrapped hero…)
│   ├── Tabs.js                # Overview / Songs / Albums / Artists / Data tabs
│   ├── App.js                 # root component + `function render()` entry point
│   ├── manifest.json          # Spicetify runtime manifest (name, icons, subfiles)
│   └── style.css              # scoped styles using Spicetify theme variables
├── crossfade/
│   ├── spiceify-crossfade.js  # standalone Crossfade extension: native settings control + account-tier status + panel
│   ├── README.md              # standalone guide for the Crossfade extension
│   └── preview.png            # Marketplace card image for Spiceify Crossfade
├── test/
│   ├── counting.test.js       # zero-dependency playback simulation → counting rules + analytics
│   ├── crossfade.test.js      # zero-dependency mocked Spicetify runtime → native settings + account tier + UI
│   └── render.test.js         # React server-render smoke tests for every tab/state
├── scripts/
│   └── check.js               # static checks (JSON, syntax, crossfade source, manifests, bundle, CSS)
├── .github/workflows/ci.yml   # CI: checks + tests on Node 18 and 22
├── manifest.json              # Spicetify Marketplace listing (Apps + Extensions entries)
├── preview.png                # Spiceify Stats Marketplace card image (rendered from the real dashboard)
├── install.sh                 # macOS / Linux installer (Stats + Crossfade, with --stats-only / --crossfade-only)
├── install.ps1                # Windows installer (-StatsOnly / -CrossfadeOnly)
├── LICENSE                    # MIT
└── package.json
```

Spicetify builds a custom app by concatenating `index.js` followed by each file listed in `manifest.json → subfiles` (in order). All files share one scope, and Spicetify maps `default` to the top-level `function render()`. That's why `App.js` defines `render()` while the other files define helpers/components in the shared scope — no bundler or build step required.

---

## How it works

```
Spotify desktop (Spicetify)
│
├─ extension/spiceify-stats.js ── every 1s: read Player.data + getProgress()/isPlaying()
│     • accumulates real listening time per session (ignores pauses & seek jumps)
│     • counts a play at min(30s, 50% of track) (floor 1.5s)
│     • records completions at 90%, skips (3s+ but below threshold)
│     • writes aggregate state to localStorage["spiceify:stats:v1"]
│     • dispatches window event "spiceify:stats-updated" after each save
│     • registers the right-click context-menu item
│
└─ Custom App "Spiceify Stats" (React, no JSX/build)
      • reads + normalizes the same localStorage key
      • subscribes to "spiceify:stats-updated" (plus 5s polling)
      • computes views on the fly: rankings, KPIs, streaks, monthly series, Wrapped persona
      • writes import/reset back to localStorage and dispatches "spiceify:stats-reload"
        so the listener picks up the change immediately
```

- Uses `Spicetify.LocalStorage` (which wraps `window.localStorage`), `Spicetify.Player.data`, `getProgress()`, `getDuration()`, `isPlaying()`, `playUri()`, `Player` events (`songchange`, `onplaypause`), `Spicetify.ContextMenu.Item`, `Spicetify.showNotification` and `Spicetify.React` — all guarded/fallback-protected.
- The `getProgress()` polling formula mirrors Spicetify's own wrapper (`(isPaused ? 0 : Date.now() - timestamp) + positionAsOfTimestamp`), and the wall-clock check (`delta > wall * 1.6 + 800ms`) rejects forward seeks while still counting correctly when timers are throttled in the background.
- Tested against Spicetify's current source: the manifest keys (`subfiles`), the webpack wrapper template (`default: () => render`), the `ContextMenu.Item(name, onClick, shouldAdd, icon)` signature, `LocalStorage` wrapper, and the `Player`/`PlayerState` shapes.

### Spiceify Crossfade

```
Spotify desktop (Spicetify)
│
└─ crossfade/spiceify-crossfade.js
      • SettingsAPI.playback.audioCrossfade / .audioCrossfadeMs  ← getValue() / setValue()
          (same RPC-backed objects as Settings → Playback → Crossfade songs)
      • Platform.initialProductState → account tier (free / premium / unknown)
      • on/off + 1–12 s length persisted in localStorage["spiceify:crossfade:v1"]
      • never touches playback: no Player.next(), no polling, no volume ramps
      • playbar button + PopupModal panel + window.SpicetifyCrossfade debug API
```

- Native crossfade is **not** simulated with volume ramps: the extension flips Spotify's own account-level crossfade setting and lets the engine Spotify already ships decide whether to blend at the track boundary. `audioCrossfadeMs.setValue(ms)` runs before `audioCrossfade.setValue(true)`, and disabling writes only `audioCrossfade.setValue(false)`.
- **Why there is no early blend anymore:** calling `Player.next()` inside the last seconds is an engine-level skip — the mixer is flushed and the next track starts with a gap (`reason_end=fwdbtn`, `is_overlapping=false` in engine logs) — never an overlap. v1.1.0 removed that mechanism; the extension now only controls the native setting and reports account state.
- Account tier comes from `Spicetify.Platform.initialProductState` (`product`, `financial-product`). Only a tier positively recognized as Free is flagged (`restricted: true`, `checkNow() === "account-free"`); anything else stays `unknown`/`premium` and is never blocked.
- Availability is detected by the presence of the two playback settings objects (no undocumented feature flags), with retries at startup and clear error states in the panel.
- Native writes are queued in order, and an in-flight settings read that predates a write is discarded, so rapid toggling can't leave Spotify's state and the panel disagreeing.

---

## Development & testing

```bash
npm install     # only devDependencies: react + react-dom (for the render smoke test)
npm run check   # JSON, JS syntax, crossfade source, manifests, Spicetify-style concatenated bundle, CSS cross-check, installers
npm test        # counting engine + crossfade settings/account tests + dashboard SSR render tests
```

- `npm run test:counting` (19 tests) and `npm run test:crossfade` (41 tests) run **without any dependencies** and need no `npm install`.
- `npm run test:render` server-renders the real bundle with React 18 for every tab in populated / empty / year-view / listener-inactive states and fails on any React warning.
- The counting tests drive the actual extension source in a Node VM with a fake clock/timers and a mocked `Spicetify.Player` whose `getProgress()` uses the same formula as Spicetify, then feed the resulting state into the custom app's analytics to verify dashboard numbers end-to-end.
- The crossfade tests load the real `crossfade/spiceify-crossfade.js` into a VM with a mocked Spicetify runtime: a fake native playback-settings backend (call-order log, read/write failure injection, deferred reads and writes for race testing, unavailable mode), fake account product states (Free, Premium, absent), a Player spy that must never be called, a controlled clock/timer queue, and a tiny DOM stub for the playbar button and panel. They cover helper clamping/normalization, v1.0.0 option migration, account-tier classification and live re-reads, startup adoption/restore, native write ordering and in-flight read/write races, `setValue` failures (`lastError`, panel error states), Free vs Premium status in the panel/playbar/logs/`lastResult`, no-skip/no-polling guarantees, double-load guard, `stop()`, button labels/accessible names and every panel control.
- `scripts/check.js` also validates the crossfade extension: required headers, presence of the native settings APIs, account-tier read and debug API, a **no-skip guard** (`Player.next()`, `skipToNext`, `skipNext`, `earlyBlend`, `smartGapless`, `setInterval` must not appear), **no network APIs** (`fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`, `EventSource`, `CosmosAsync`), every `scf-*` UI class styled in its `STYLES` block, balanced braces, and that both installers mention `spiceify-crossfade.js`.

**Live-editing in Spotify:** edit the files in this repo, then re-run `./install.sh` (or symlink `custom-app/` to `~/.config/spicetify/CustomApps/spiceify-stats` and copy the extensions), run `spicetify apply`, and restart Spotify. For quick logic debugging, open Spotify DevTools and use `SpicetifyStats.getState()`, `SpicetifyStats.getTodayPlays()`, `SpicetifyStats.refresh()`, `SpicetifyStats.stop()`, or for crossfade: `SpicetifyCrossfade.getState()`, `SpicetifyCrossfade.checkNow()`, `SpicetifyCrossfade.openPanel()`, `SpicetifyCrossfade.stop()`.

To add UI code, remember: no JSX, use `Spicetify.React.createElement` (aliased to `h` in `index.js`), and list any new JS file in `custom-app/manifest.json → subfiles` before `App.js`.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| **“Spiceify Stats” isn't in the sidebar** | Make sure the folder is `CustomApps/spiceify-stats/` and contains `index.js`, `manifest.json`, `UI.js`, `Tabs.js`, `App.js`, `style.css`. Run `spicetify config custom_apps spiceify-stats` then `spicetify apply` and fully restart Spotify. |
| **Dashboard says the listener extension isn't active** (banner) | Enable the extension: `spicetify config extensions spiceify-stats.js && spicetify apply`, then restart Spotify. The banner can also show if Spotify was started before the extension was applied. |
| **Plays aren't increasing** | A play needs ~30 seconds of actual playback (pauses and seeks don't count). Ads, podcasts and videos are ignored on purpose. Check `SpicetifyStats.getState()` in DevTools. |
| **Stats disappeared** | They live in Spotify's local storage for this app. If you cleared Spotify's app data/reinstalled with a wiped profile they're gone — restore from an Export JSON on the Data tab. |
| **Custom app shows old code** | Run `spicetify apply` again (it rebuilds `xpui/spicetify-routes-spiceify-stats.js` from `CustomApps/spiceify-stats`). |
| **No Spiceify Crossfade button in the playbar** | Check `spiceify-crossfade.js` is in `Extensions/`, registered via `spicetify config extensions spiceify-crossfade.js`, applied, and Spotify fully restarted. The button retries for ~20 s after launch. |
| **Crossfade panel says native settings aren't available** | Your Spotify build doesn't expose the native crossfade playback settings — update Spotify/Spicetify. `await SpicetifyCrossfade.getState()` shows `native.available`. |
| **Crossfade is on but songs don't overlap** | Check the panel status line first. If it says **Spotify Free account**, Spotify's native engine does not overlap songs on Free accounts — the setting is saved to your account but won't be audible on desktop, and Spiceify won't fake it by skipping. On Premium (or an unknown tier), confirm Spotify → Settings → Playback → **Crossfade songs** is on and the status line says *Native crossfade is active*; whether the blend is audible is up to Spotify's engine. |
| **A song was skipped a few seconds before it ended** | That was the v1.0.0 early-blend experiment (`Player.next()` — a hard skip). It was removed in v1.1.0: update `spiceify-crossfade.js`, run `spicetify apply` and restart Spotify; `SpicetifyCrossfade.version` should be `"1.1.0"`. |
| **Crossfade status says it was turned off elsewhere** | Spotify's native toggle was flipped (e.g. from Settings or your phone). Toggle crossfade off and on in the panel to re-apply your options. |
| **`spicetify: command not found`** | Install the Spicetify CLI first: <https://spicetify.app/docs/getting-started>. On Windows use PowerShell and make sure `spicetify` is on `PATH`. |

---

## Uninstall

```bash
spicetify config extensions spiceify-stats.js- custom_apps spiceify-stats-
spicetify apply
rm -f ~/.config/spicetify/Extensions/spiceify-stats.js
rm -rf ~/.config/spicetify/CustomApps/spiceify-stats
```

On Windows (PowerShell):

```powershell
spicetify config extensions spiceify-stats.js- custom_apps spiceify-stats-
spicetify apply
Remove-Item -Force "$env:APPDATA\spicetify\Extensions\spiceify-stats.js"
Remove-Item -Recurse -Force "$env:APPDATA\spicetify\CustomApps\spiceify-stats"
```

To also remove Spiceify Crossfade:

```bash
spicetify config extensions spiceify-crossfade.js-
spicetify apply
rm -f ~/.config/spicetify/Extensions/spiceify-crossfade.js
```

```powershell
# Windows (PowerShell)
spicetify config extensions spiceify-crossfade.js-
spicetify apply
Remove-Item -Force "$env:APPDATA\spicetify\Extensions\spiceify-crossfade.js"
```

Uninstalling the extension doesn't change Spotify's native crossfade setting — turn **Crossfade songs** off in Spotify Settings if you don't want it left on. To delete saved options too, clear the `spiceify:crossfade:v1` key from Spotify's localStorage. To also delete the recorded statistics, clear the `spiceify:stats:v1` key from Spotify's localStorage (or use the **Reset all stats** button before uninstalling).

---

## Roadmap

- [ ] Per-track listening history over time (sparklines) and “on this day” recaps
- [ ] Genre / release-decade breakdowns (via Spotify metadata)
- [ ] Shareable Wrapped card image export
- [ ] Optional thresholds in a settings panel
- [ ] Playlist-level statistics
- [x] Publish to the Spicetify Marketplace — live at [kvinixy-design67/spiceify-stats](https://github.com/kvinixy-design67/spiceify-stats) with the `spicetify-apps` and `spicetify-extensions` topics (see [Publishing to the Spicetify Marketplace](#publishing-to-the-spicetify-marketplace))
- [x] Spiceify Crossfade v1.0.0 — native crossfade control, playbar panel
- [x] Spiceify Crossfade v1.1.0 — removed the early-blend skip (it was a hard cut, not a crossfade), added honest Spotify Free/Premium status
- [ ] Crossfade: per-context profiles (e.g. different length for playlists vs. albums)
- [ ] Crossfade: optional keyboard shortcut and profile-menu quick toggle

Ideas and PRs are welcome.

---

## Publishing to the Spicetify Marketplace

Spicetify Marketplace has **no submission form or pull request** for apps, extensions or themes. It queries GitHub for public repositories tagged with specific **topics** and reads a **`manifest.json` from the repository root**. This repo is already prepared for that:

| File | Purpose |
| --- | --- |
| `manifest.json` (repo root) | Marketplace listing metadata. **Not** the same as `custom-app/manifest.json`, which is the runtime manifest Spicetify uses when the app is installed. |
| `preview.png` | Stats card image, rendered from the real dashboard with demo data — replace it with your own screenshot if you like. |
| `crossfade/preview.png` | Crossfade card image (native crossfade overview, panel and playbar button). |

The root manifest has three entries:

- **“Spiceify Stats”** — has no `main`, so Marketplace treats it as a **custom app** and shows it in the **Apps** tab. Marketplace doesn't auto-install custom apps yet: the card's GitHub button opens this repo, where users follow the [installation steps](#installation).
- **“Spiceify Stats Listener”** — has `main: "extension/spiceify-stats.js"`, so it also appears in the **Extensions** tab with a one-click *Install* button (Marketplace loads the script from jsDelivr and enables it at runtime). The listener only records data, so Extensions-tab users still install the dashboard app from this repo.
- **“Spiceify Crossfade”** — has `main: "crossfade/spiceify-crossfade.js"`, appearing in the **Extensions** tab as a standalone one-click install. Its full documentation is `crossfade/README.md`.

### Listing checklist

1. **Public GitHub repository** (default branch `main`) — live at [github.com/kvinixy-design67/spiceify-stats](https://github.com/kvinixy-design67/spiceify-stats).
2. **Repository topics** — set from the repo page → **About** (gear icon) → **Topics**:
   - `spicetify-apps` → shows the dashboard in **Marketplace → Apps**
   - `spicetify-extensions` → shows the extension entries (**Spiceify Stats Listener** and **Spiceify Crossfade**) in **Marketplace → Extensions**

   Topics are lowercase, one per entry. If you only want the Apps-tab card, `spicetify-apps` alone is enough (the second manifest entry is then simply ignored).
3. **Wait for GitHub search to index the repo** (usually a few minutes), then open Marketplace → **Apps** (or **Extensions**) and sort by **Newest** or **Last Updated** — new repos with few stars rank low under the default *Stars* sort. Sorting A–Z or searching “Spiceify” also finds it. If Marketplace cached an empty list, restart Spotify.

To publish a fork under your own account, set the same two topics on the fork — the manifest paths are relative, so the listing works as-is (you may want to point the README clone links and `package.json` repository URL at your own handle).

### Notes

- `authors` is intentionally omitted in `manifest.json`; Marketplace then shows the repository owner. To display a different name, add `"authors": [{ "name": "Your Name", "url": "https://github.com/you" }]` to either entry.
- `preview`, `readme` and `main` are resolved relative to the repo root (they may also be `http(s)` URLs). If you move the extension file, update `main`.
- Keep the repo **public** and unarchived — archived repos are hidden by default. CSS snippets are the exception that needs a pull request to the Marketplace repo; apps, extensions and themes don't.
- `npm run check` validates the root manifest (required fields, preview PNG signature, readme/main files exist), so CI catches listing mistakes before you push.

---

## Contributing

1. Fork and clone the repo.
2. Make your change (keep the no-build-step setup: plain JS, `React.createElement`, shared scope across `index.js` + `subfiles`).
3. Add/adjust tests in `test/`, list any new subfile in `custom-app/manifest.json`.
4. Run `npm run check && npm test` (Node 18+).
5. Open a pull request describing what you changed.

---

## License

[MIT](LICENSE) © Spiceify Stats contributors

Spotify is a trademark of Spotify AB. Spicetify is an independent open-source project. This project is not affiliated with, endorsed by, or sponsored by Spotify or the Spicetify team.
