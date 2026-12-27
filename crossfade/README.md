# Spiceify Crossfade ⚡🎧

**Native Spotify crossfade control for the official Spotify desktop client — powered by [Spicetify](https://spicetify.app).**

Spiceify Crossfade is a tiny, local-only **Spicetify extension** that puts Spotify's own crossfade setting — the same account-level switch as *Settings → Playback → Crossfade songs* — in your playbar: on/off, a 1–12 s length slider, and a status line that tells you the truth about your account. No volume fades, no fake animations, no skipped tracks, no network requests.

> **What it does — and doesn't do**
>
> - **Real audio overlap comes from Spotify's native crossfade engine, not from this extension.** Spiceify Crossfade switches that setting on and configures its length. It never touches playback: no `Player.next()`, no skipping, no polling, no volume ramps. Every song plays to its natural end and Spotify's own engine decides whether the next track blends at the boundary.
> - **It is verified with Spotify desktop 1.3.14.3042 + Spicetify 2.46.7 on macOS** that: the native crossfade setting reads and writes correctly (and shows up in Settings → Playback), the playbar button/panel/slider/error states work, and the account tier is read from `Spicetify.Platform.initialProductState`.
> - **On a Spotify Free (ad-supported) account, Spotify's native engine does not engage.** Engine logs on a Free account showed a normal track transition with `is_overlapping=false` and no blend, even though the crossfade setting read back as on at 12 s. The extension detects `product: "free"` and warns you in the panel and playbar instead of pretending an overlap will happen.
> - **Crossfade is a Spotify Premium feature.** On an account/tier where Spotify enables its native crossfade, the setting this extension writes is what makes songs overlap. Audible overlap itself was not verified by ear in the automated tests — it depends on Spotify's engine and your account, not on this extension.

- 🎚️ **Native crossfade control** — on/off + **1–12 s transition length**, written through `Spicetify.Platform.SettingsAPI.playback` (the same RPC-backed objects Settings → Playback uses). The value is your Spotify account setting, so it also applies on your phone.
- 🧭 **Honest account-tier status** — reads `Spicetify.Platform.initialProductState`, recognizes Free vs Premium (anything else stays “unknown”), and clearly warns when you're on Free: the setting is saved to your account, but Spotify's engine doesn't overlap songs there.
- 🚫 **Never skips, never polls** — no early track changes, no `Player.next()`, no playback listeners, no timers watching your music. Songs always play to their natural end. (v1.0.0's “early blend” called `Player.next()` a few seconds early; engine logs showed that is a hard skip, not a crossfade, so it was removed in v1.1.0.)
- 🎛️ **Playbar button + panel** — click the crossfade button in the playbar (right side) to turn native crossfade on/off, drag the length slider and see live status.
- 🔒 **100% local**: no account, no server, no network requests — options live in `localStorage` under `spiceify:crossfade:v1`.
- 🧪 **41 headless tests**, zero dependencies, a static self-check (including a guard that the extension never calls `Player.next()` or polls playback) and CI on Node 18 + 22.

> Not affiliated with Spotify, Spicetify or Apple. For personal use with the official Spotify desktop app on Windows, macOS and Linux.

---

## Requirements

- The **official Spotify desktop client** with the native crossfade settings (tested with Spotify **1.3.14.3042**, Spicetify **2.46.7** on macOS). The panel shows a clear message and the extension stays dormant if your build doesn't expose them.
- A **Spotify account where native crossfade is available** (Spotify Premium). On a Spotify **Free** account the extension still works and saves the account setting, but Spotify's engine doesn't overlap songs there — the panel and playbar say so.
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
>
> Updating from v1.0.0? Copy the new file over the old one and run `spicetify apply` again. Your saved length and on/off choice are kept; the old early-blend settings are dropped automatically.

---

## Usage

- **Playbar button** — the icon's tooltip / accessible name shows the current state:
  - `Spiceify Crossfade — on · 5 s` — highlighted; the native setting is applied.
  - `Spiceify Crossfade — on · 12 s · Spotify Free won't overlap` — not highlighted; the setting is saved, but Spotify's engine doesn't overlap on Free accounts.
  - `Spiceify Crossfade — not applied · open panel` — Spotify's native crossfade is off or a write failed; open the panel to retry.
  - `Spiceify Crossfade — off` — Spiceify turned native crossfade off.
  - `Spiceify Crossfade — native engine unavailable` — this Spotify build doesn't expose the settings.
- **Enable crossfade** — the only switch. Turning it off writes Spotify's native crossfade setting to *off*; turning it back on writes the duration and enables native crossfade again.
- **Transition length** — slider from **1 to 12 seconds** (default 5 s). On first run the extension adopts whatever length your Spotify account already uses. Dragging previews the number; releasing applies it.
- **Status line** — shows one of:
  - `Native crossfade is active · 5 s overlap` (adds `· Spotify Premium` when the account is recognized as Premium)
  - `Spotify Free account — native crossfade is saved (5 s), but Spotify's engine doesn't overlap songs on Free accounts, so tracks change at their normal end. Spiceify never skips tracks early.`
  - `Crossfade is off — songs transition normally.`
  - an error explaining when Spotify's native crossfade was turned off elsewhere or a read/write failed.

Settings are saved immediately in `localStorage` (`spiceify:crossfade:v1`) and restored on startup. If you had saved options, the extension re-applies them to Spotify's native settings at launch; with no saved options it adopts your account's current native duration.

### When it overlaps and when it doesn't

| Situation | What happens |
| --- | --- |
| Account recognized as Premium (or tier unknown) + crossfade on | The native account setting is on; Spotify's own engine blends at the track boundary. |
| Spotify Free account + crossfade on | The setting is saved to your Spotify account, but Spotify's engine doesn't overlap songs on Free accounts — tracks change at their normal end. The panel warns; nothing is skipped to fake a blend. |
| Crossfade off in Spiceify | Spotify's native crossfade setting is turned off; songs transition normally. |
| Spotify turned crossfade off elsewhere (phone, Settings → Playback) | The panel flags it; toggle crossfade off and on to re-apply. |
| Native settings unavailable in your Spotify build | The panel says so and the controls are disabled. |
| A read or write to Spotify's settings fails | The error is shown with Spotify's real on/off state; toggle off and on to retry. |
| Any track, any time | Songs always play to their natural end. The extension never calls `Player.next()`, never skips and never polls playback. |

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
  ├─ reads Platform.initialProductState → account tier (free / premium / unknown)
  ├─ never touches playback: no skips, no polling, no Player listeners
  └─ playbar button + PopupModal panel  →  window.SpicetifyCrossfade debug API
```

- Uses `Spicetify.Platform.SettingsAPI.playback.audioCrossfade` and `.audioCrossfadeMs` (`getValue()` / `setValue()`), the same RPC-backed objects the desktop client's Settings → Playback screen uses. `setValue` writes the account-level native crossfade setting; `getValue` reads it back. `audioCrossfadeMs.setValue(ms)` runs before `audioCrossfade.setValue(true)`, and disabling writes only `audioCrossfade.setValue(false)`.
- Reads `Spicetify.Platform.initialProductState` (read-only) for `product` / `financial-product`: `free` → restricted, `premium…` → premium, anything else → unknown. A Free account is flagged in the status line, the playbar button label, the logs and `getState().account` / `checkNow() === "account-free"`. Nothing is ever blocked or faked based on tier — the native setting is still saved to the account.
- **Why there is no early blend:** Spotify's `Player.next()` is an engine-level skip: it flushes the mixer and starts the next track with a gap (`reason_end=fwdbtn`), not an overlap. In engine logs on this build, both a natural track end and an early `Player.next()` produced `is_overlapping=false`. The v1.0.0 early-blend logic was therefore removed in v1.1.0; the extension controls Spotify's native crossfade setting only and leaves all playback decisions to Spotify.
- If Spotify's native playback settings aren't ready at startup, the extension retries every 1.5 s (up to 20 times) and reports the state in the panel. If the playbar isn't ready yet, it retries attaching the button every 0.5 s (up to 40 times).
- Native writes are queued in the order you make them, and a settings read that was already in flight can't overwrite a newer toggle — so fast clicking through the panel never leaves Spotify's real state and the panel disagreeing. The playbar button also carries an `aria-label` matching its current state.
- If a native write fails, the error is shown in the panel and `lastResult` / the playbar button report `native-off` / “not applied” until a write succeeds.

### Debug API

Open Spotify's DevTools (console) and use `SpicetifyCrossfade`:

| Call | What it does |
| --- | --- |
| `SpicetifyCrossfade.version` | `"1.1.0"` |
| `SpicetifyCrossfade.storageKey` | `"spiceify:crossfade:v1"` |
| `await SpicetifyCrossfade.getState()` | Version, ready flag, options, native snapshot (`available`, `backend`, `crossfade`, `durationMs`, `lastError`, `errorSource`), `account` snapshot (`known`, `product`, `tier`, `restricted`), `lastResult`, `lastAppliedAt`, recent logs |
| `SpicetifyCrossfade.getOptions()` | Current normalized options (`{ enabled, durationSec }`) |
| `await SpicetifyCrossfade.setOptions({ enabled, durationSec })` | Merge, clamp, persist and apply options. Unknown keys (including the removed v1.0.0 settings) are ignored. |
| `await SpicetifyCrossfade.applyNative()` | Re-write the native crossfade settings now (`true` on success) |
| `SpicetifyCrossfade.checkNow()` | Re-read the account tier and return the current outcome string (without a native settings round-trip) |
| `await SpicetifyCrossfade.openPanel()` | Open the settings panel |
| `SpicetifyCrossfade.stop()` | Deregister the playbar button and stop the extension |

`lastResult` / `checkNow()` values (in priority order): `stopped`, `not-ready`, `disabled`, `native-unavailable`, `native-off` (Spotify's toggle is off or a write failed), `account-free` (native crossfade is on, but the account is Spotify Free so Spotify's engine won't overlap), `active`. `idle` appears before the first check.

---

## Data & privacy

- Options are stored on your device under `localStorage["spiceify:crossfade:v1"]` (via `Spicetify.LocalStorage`). The schema is `{ v: 1, enabled, durationSec }`. Extra keys from v1.0.0 are ignored and dropped on the next save.
- The extension makes **no network requests** (the repo check enforces it), has no analytics and no account of its own.
- The only thing that leaves your machine is Spotify's own account setting sync when the extension calls Spotify's native crossfade setters — the same thing the Settings screen does. The native on/off state is therefore shared with your phone and other Spotify clients.
- **Uninstalling:** removing the extension writes nothing on uninstall — Spotify's native crossfade setting stays as you left it. Turn it off in Spotify Settings (or toggle the panel off before uninstalling) if you don't want it left on. Remove the `spiceify:crossfade:v1` key from localStorage to clear the saved options.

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
| **Crossfade is on but songs change at their ends without overlapping** | Check the panel status line first. If it says **Spotify Free account**, Spotify's native engine does not overlap songs on Free accounts — the setting is saved to your account but won't be audible on desktop, and Spiceify will not fake it by skipping. On Premium (or an unknown tier), confirm Spotify → Settings → Playback → **Crossfade songs** is on and the status line says *Native crossfade is active*. |
| **A song got skipped a few seconds before it ended** | That was the v1.0.0 early-blend experiment, which called `Player.next()` (a hard skip). It was removed in v1.1.0 — update `spiceify-crossfade.js`, run `spicetify apply` and restart Spotify. Check `SpicetifyCrossfade.version` is `"1.1.0"`. |
| **Playbar button says “not applied · open panel”** | Spotify's native crossfade is off (turned off in Settings or on your phone) or a write failed. Open the panel and toggle crossfade off and on to re-apply it. |
| **Status says crossfade is currently off even though Spiceify is enabled** | Something (Spotify Settings on your phone or desktop) turned the native toggle off. Toggle crossfade off and on in the panel to re-apply it. |
| **Error applying settings** | The panel shows the error text; toggle crossfade off and on to retry. Until a write succeeds, `lastResult` is `native-off` and the button shows “not applied”. |

---

## Development & testing

From the repo root:

```bash
npm run check          # JSON, syntax, crossfade extension, manifest, bundle checks
npm run test:crossfade # 41 headless tests for this extension (no dependencies)
npm test               # counting + crossfade + dashboard render tests
```

`test/crossfade.test.js` loads the real `crossfade/spiceify-crossfade.js` in a Node VM with a mocked Spicetify runtime — a fake native playback-settings backend with call-order logging, write/read failure injection and deferred reads/writes for race testing, fake account product states (Free, Premium, absent), a Player spy that must never be called, a controlled clock/timer queue, and a tiny DOM stub for the playbar button and panel. `scripts/check.js` verifies the extension headers, native settings references, account-tier detection, that no track-skipping or playback-polling APIs are used (`Player.next()`, `skipToNext`, `setInterval`…), that no network APIs are used, and that every `scf-*` class in the UI is styled.

Spicetify runs the file as an extension script: no build step, plain ES2020 JavaScript, single IIFE. When editing live, copy the file to `~/.config/spicetify/Extensions/spiceify-crossfade.js`, run `spicetify apply` and restart Spotify.

---

## License

[MIT](../LICENSE) © Spiceify Stats contributors

Spotify is a trademark of Spotify AB. Spicetify is an independent open-source project. This project is not affiliated with, endorsed by, or sponsored by Spotify or the Spicetify team.
