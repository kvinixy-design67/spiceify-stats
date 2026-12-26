# Spiceify Crossfade ⚡🎧

**Apple Music-style overlapping music transitions for the official Spotify desktop client — powered by [Spicetify](https://spicetify.app).**

Spiceify Crossfade is a tiny, local-only **Spicetify extension** that gives Spotify on your computer the smooth, overlapping song transitions you get on Apple Music and on the Spotify mobile app. It drives **Spotify's own native crossfade engine** (the same account-level setting from *Settings → Playback → Crossfade songs*) — no volume fades, no fake animations, no network requests.

- 🎚️ **Real overlap** — songs blend into each other using Spotify's built-in crossfade audio engine.
- ⏱️ **1–12 s transition length** with a slider. The value is written to your Spotify account setting, so it also applies on your phone.
- 🍎 **Early blend** — like Apple Music, it starts the next song a few seconds before the current one ends, so the outgoing and incoming songs overlap. Turn it off to let Spotify blend at the natural end of each song instead.
- 💿 **Smart gapless albums** — consecutive songs from the same album skip the early blend, so concept albums and live records play seamlessly. Shuffle and playlists still blend.
- ⏭️ **Queue-aware** — stops cleanly at the end of the queue, leaves repeat-one alone, ignores podcasts/ads, and never skips if you scrub into the final seconds of a song.
- 🎛️ **Playbar button + panel** — click the crossfade button in the playbar (right side) to turn transitions on/off, drag the length slider and see live native status.
- 🔒 **100% local**: no account, no server, no network requests — settings live in `localStorage` under `spiceify:crossfade:v1`.
- 🧪 **51 headless tests**, zero dependencies, a static self-check and CI on Node 18 + 22.

> Not affiliated with Spotify, Spicetify or Apple. For personal use with the official Spotify desktop app on Windows, macOS and Linux.

---

## Requirements

- The **official Spotify desktop client** with the native crossfade settings (tested with Spotify **1.3.14.3042**, Spicetify **2.46.7** on macOS). The panel shows a clear message and the extension stays dormant if your build doesn't expose them.
- The **Spicetify CLI** installed and working.
- Node.js 18+ only if you want to run the repo checks/tests.

---

## Installation

### From the Spicetify Marketplace (one click)

Open **Marketplace → Extensions**, search for **Spiceify Crossfade** and click **Install**. The repo root `manifest.json` lists the extension under `crossfade/spiceify-crossfade.js`.

### With the repo installer (installs Spiceify Stats + Spiceify Crossfade)

```bash
git clone https://github.com/kvinixy-design67/spiceify-stats.git
cd spiceify-stats
./install.sh --crossfade-only     # macOS / Linux — only the Crossfade extension
```

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -CrossfadeOnly   # Windows
```

Without the flag, the installer sets up both Spicetify Stats and Spiceify Crossfade (`--stats-only` installs just Stats).

### Manual install

1. Copy the extension file:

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

3. Restart Spotify, then click the **Spiceify Crossfade** button in the playbar (right side).

> On macOS, `spicetify apply` needs **App Management** permission (System Settings → Privacy & Security → App Management). `apply` doesn't restart Spotify for you.

---

## Usage

- **Playbar button** — shows `Spiceify Crossfade — on · 5 s` (or `off` / `native engine unavailable`) and is highlighted while crossfade is active. Click it to open the settings panel.
- **Enable crossfade** — master switch. Turning it off writes Spotify's native crossfade setting to *off* and stops early blending; turning it back on writes the duration and enables native crossfade again.
- **Transition length** — slider from **1 to 12 seconds** (default 5 s). On first run the extension adopts whatever length your Spotify account already uses. Dragging previews the number; releasing applies it.
- **Start blending early** (default on) — calls Spotify's *next* a few seconds before the song ends, so the songs overlap Apple Music-style. Turn it off to let Spotify's native engine blend at the natural end of each track.
- **Keep albums gapless** (default on) — when the next song is on the same album as the current one, the early blend is skipped so albums flow seamlessly.
- **Status line** — shows one of:
  - `Native crossfade is active · 5 s overlap · early blend on`
  - `Native crossfade is active · 5 s overlap · Spotify blends at track end`
  - an error explaining when Spotify's native crossfade was turned off elsewhere or a write failed.

Settings are saved immediately in `localStorage` (`spiceify:crossfade:v1`) and restored on startup. If you had saved options, the extension re-applies them to Spotify's native settings at launch; with no saved options it adopts your account's current native duration.

### When it blends and when it doesn't

| Situation | Behaviour |
| --- | --- |
| Normal track with more than `2 × length` left | Before the last `length` seconds it calls `Player.next()` once, so Spotify mixes the two songs. |
| Next song is on the **same album** (smart gapless on) | No early call — the album plays gaplessly. |
| Repeat-one (loop track) | No early call. Repeat-all still blends while tracks follow. |
| End of the queue (nothing follows) | No early call; the song finishes naturally. |
| Track shorter than `2 × length` (interludes, stingers) | No early call. |
| Paused | Never triggers. |
| Scrub/jump into the last seconds | Guarded — no skip; scrubbing back out re-arms the blend. Replaying a track from earlier also re-arms it. |
| Podcasts, ads, local/unsupported items | Only `spotify:track:*` and `spotify:local:*` items are blended. |
| Queue information unavailable | It still blends (smart gapless simply can't be checked). |

---

## Settings panel

Built as plain DOM inside Spicetify's own `PopupModal` (`Spicetify.PopupModal.display`) and styled with your current Spicetify theme variables (`--spice-button`, `--spice-text`, `--spice-subtext`). The stylesheet is injected once under the id `spiceify-crossfade-styles`.

---

## How it works

```
Settings → Playback  ⇄  Spicetify.Platform.SettingsAPI.playback
                           ├─ audioCrossfade    (on/off, account setting audio.crossfade_v2)
                           └─ audioCrossfadeMs  (length ms, account setting audio.crossfade.time_v2)

Spiceify Crossfade
  ├─ applies your chosen on/off + length with those setters
  ├─ watches Player (200 ms poll + onprogress events)
  ├─ when remaining ≤ length seconds (and queue, repeat, album checks pass):
  │     Spicetify.Player.next()  →  Spotify's native engine overlaps the songs
  └─ playbar button + PopupModal panel  →  window.SpicetifyCrossfade debug API
```

- Uses `Spicetify.Platform.SettingsAPI.playback.audioCrossfade` and `.audioCrossfadeMs` (`getValue()` / `setValue()`), which are the same RPC-backed objects the desktop client's own Settings → Playback screen uses. `setValue` writes the account-level native crossfade setting; `getValue` reads it back.
- Queue lookahead uses `Spicetify.Platform.PlayerAPI.getQueue()` → `{ current, queued, nextUp }` (user-queued tracks first, then the context queue), with a legacy `Spicetify.Queue.nextTracks` fallback. Album matching compares the current item's album URI with the next item's album URI.
- If Spotify's native playback settings aren't ready at startup, the extension retries every 1.5 s (up to 20 times) and reports the state in the panel. If the playbar isn't ready yet, it retries attaching the button every 0.5 s (up to 40 times).
- If a native write fails, the error is shown in the panel and early blending is held off (the native setting isn't actually on) until a write succeeds.
- Native writes are queued in the order you make them, and a settings read that was already in flight can't overwrite a newer toggle — so fast clicking through the panel never leaves Spotify's real state and the panel disagreeing. The playbar button also carries an `aria-label` matching its current state.

### Debug API

Open Spotify's DevTools (console) and use `SpicetifyCrossfade`:

| Call | What it does |
| --- | --- |
| `SpicetifyCrossfade.version` | `"1.0.0"` |
| `SpicetifyCrossfade.storageKey` | `"spiceify:crossfade:v1"` |
| `await SpicetifyCrossfade.getState()` | Version, ready flag, options, native snapshot (`available`, `backend`, `crossfade`, `durationMs`, `lastError`), current track state, `lastResult`, `lastAction`, `windowMs`, recent logs |
| `SpicetifyCrossfade.getOptions()` | Current normalized options |
| `await SpicetifyCrossfade.setOptions({ enabled, durationSec, earlyBlend, smartGapless })` | Merge, clamp, persist and apply options |
| `await SpicetifyCrossfade.applyNative()` | Re-write the native crossfade settings now (`true` on success) |
| `SpicetifyCrossfade.checkNow()` | Run one transition-engine evaluation immediately; returns the result string |
| `await SpicetifyCrossfade.openPanel()` | Open the settings panel |
| `SpicetifyCrossfade.stop()` | Stop timers/listeners and deregister the playbar button |

Useful `lastResult` values: `waiting`, `triggered`, `paused`, `seek-guard`, `already-handled`, `gapless-album`, `repeat-one`, `no-next`, `too-short`, `unsupported`, `early-blend-off`, `native-off`, `native-unavailable`, `next-failed`, `disabled`, `stopped`.

---

## Data & privacy

- Options are stored on your device under `localStorage["spiceify:crossfade:v1"]` (via `Spicetify.LocalStorage`). The schema is `{ v: 1, enabled, durationSec, earlyBlend, smartGapless }`.
- The extension makes **no network requests** (the repo check enforces it), has no analytics and no account of its own.
- The only thing that leaves your machine is Spotify's own account setting sync when the extension calls Spotify's native crossfade setters — the same thing the Settings screen does. The native on/off state is therefore shared with your phone and other Spotify clients.
- **Uninstalling:** removing the extension stops early blending, but it doesn't write any settings on uninstall — Spotify's native crossfade setting stays as you left it. Turn it off in Spotify Settings (or toggle the panel off before uninstalling) if you don't want it left on. Remove the `spiceify:crossfade:v1` key from localStorage to clear the saved options.

---

## Uninstall

```bash
spicetify config extensions spiceify-crossfade.js-
spicetify apply
rm -f ~/.config/spicetify/Extensions/spiceify-crossfade.js
```

On Windows (PowerShell):

```powershell
spicetify config extensions spiceify-crossfade.js-
spicetify apply
Remove-Item -Force "$env:APPDATA\spicetify\Extensions\spiceify-crossfade.js"
```

Quit and reopen Spotify afterwards. Optionally turn **Crossfade songs** off in Spotify Settings if you don't want the native setting left on.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| **No crossfade button in the playbar** | Make sure `spiceify-crossfade.js` is in `~/.config/spicetify/Extensions/`, registered with `spicetify config extensions spiceify-crossfade.js` and applied; fully restart Spotify. The button is added after the playbar loads (it retries for ~20 s). |
| **Panel says native crossfade settings aren't available** | Your Spotify build doesn't expose the crossfade playback settings. Update Spotify / Spicetify. Run `await SpicetifyCrossfade.getState()` to check `native.available`. |
| **Nothing overlaps, songs just change** | Open Spotify → Settings → Playback and check **Crossfade songs** is on; open the panel and confirm the status line says *Native crossfade is active*. Also make sure the songs aren't consecutive tracks of the same album (smart gapless) and that **Start blending early** is on. |
| **Albums blend when I don't want them to** | Turn off **Keep albums gapless** in the panel. |
| **A song got skipped early that I wanted to hear** | Scrub back into the song: seeking backward out of the last seconds re-arms the blend, and the extension never skips after a seek into the final seconds. |
| **Status says crossfade is currently off even though Spiceify is enabled** | Something (Spotify Settings on your phone or desktop) turned the native toggle off. Toggle crossfade off and on in the panel to re-apply it. |
| **Error applying settings** | The panel shows the error text; toggle crossfade off and on to retry. The early blend is paused while Spotify's native toggle isn't actually on. |

---

## Development & testing

From the repo root:

```bash
npm run check          # JSON, syntax, crossfade extension, manifest, bundle checks
npm run test:crossfade # 51 headless tests for this extension (no dependencies)
npm test               # counting + crossfade + dashboard render tests
```

`test/crossfade.test.js` loads the real `crossfade/spiceify-crossfade.js` in a Node VM with a mocked Spicetify runtime — a fake native playback-settings backend with call-order logging, write/read failure injection and deferred reads/writes for race testing, a fake player/queue with a controllable clock and timers, and a tiny DOM stub for the playbar button and panel. `scripts/check.js` verifies the extension headers, native settings references, that no network APIs are used, and that every `scf-*` class in the UI is styled.

Spicetify runs the file as an extension script: no build step, plain ES2020 JavaScript, single IIFE. When editing live, copy the file to `~/.config/spicetify/Extensions/spiceify-crossfade.js`, run `spicetify apply` and restart Spotify.

---

## License

[MIT](../LICENSE) © Spiceify Stats contributors

Spotify is a trademark of Spotify AB. Spicetify is an independent open-source project. This project is not affiliated with, endorsed by, or sponsored by Spotify or the Spicetify team.
