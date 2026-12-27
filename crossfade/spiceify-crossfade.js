// NAME: Spiceify Crossfade
// AUTHOR: Spiceify Stats
// VERSION: 1.1.0
// DESCRIPTION: Controls Spotify's native crossfade setting (on/off, 1–12 s) from the playbar, with honest account-tier status and no track skipping.

/**
 * Spiceify Crossfade — a standalone Spicetify extension.
 *
 * Spotify desktop (1.3+) ships a native crossfade engine with the same
 * account-level setting as the mobile app (`audio.crossfade_v2` +
 * `audio.crossfade.time_v2`, exposed through the SettingsAPI
 * "PlaybackSettings" objects `playback.audioCrossfade` / `.audioCrossfadeMs`).
 *
 * This extension:
 *   1. Controls that native setting: on/off + overlap length (1–12 s),
 *      writing through `Spicetify.Platform.SettingsAPI.playback` (the same
 *      setters Settings → Playback uses), not a volume hack.
 *   2. Never touches playback: no skips, no early next() call, no polling.
 *      Every song plays to its natural end; Spotify's own engine handles any
 *      blend at the track boundary — when it engages for your account.
 *   3. Reads the account product from `Spicetify.Platform.initialProductState`
 *      and reports it honestly: on a Spotify Free account the desktop engine
 *      does not overlap tracks, so the panel and the playbar say so instead
 *      of pretending a crossfade will be audible.
 *   4. Offers a playbar button + panel for everything, persisted in
 *      localStorage under `spiceify:crossfade:v1`.
 *
 * No network requests, no dependencies beyond Spicetify's APIs.
 */

(function SpiceifyCrossfade() {
  "use strict";

  const VERSION = "1.1.0";
  const STORAGE_KEY = "spiceify:crossfade:v1";
  const MIN_SEC = 1;
  const MAX_SEC = 12;
  const DEFAULT_SEC = 5;
  const STYLE_ID = "spiceify-crossfade-styles";

  const W = typeof window !== "undefined" ? window : globalThis;
  if (W.__spiceifyCrossfadeActive) return;
  W.__spiceifyCrossfadeActive = true;

  // ───────────────────────────────────────────────────────────────────────
  // Pure helpers
  // ───────────────────────────────────────────────────────────────────────

  function scfClampDuration(value, fallback) {
    const fb = fallback === undefined ? DEFAULT_SEC : fallback;
    const n = Number(value);
    if (!Number.isFinite(n)) return fb;
    return Math.min(MAX_SEC, Math.max(MIN_SEC, Math.round(n)));
  }

  function scfClampDurationStrict(value, fallback) {
    const fb = fallback === undefined ? DEFAULT_SEC : fallback;
    if (value === null || value === undefined || value === "") return fb;
    return scfClampDuration(value, fb);
  }

  function scfNormalizeOptions(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    // Only known options are kept; keys saved by older versions are dropped.
    return {
      enabled: typeof r.enabled === "boolean" ? r.enabled : true,
      durationSec: scfClampDurationStrict(r.durationSec, DEFAULT_SEC),
    };
  }

  function scfMsToSec(ms, fallback) {
    const fb = fallback === undefined ? DEFAULT_SEC : fallback;
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return fb;
    return scfClampDuration(n / 1000, fb);
  }

  /**
   * Classify the Spotify account tier from `Platform.initialProductState`.
   * Only a product we positively recognize as Free is flagged as restricted;
   * anything else stays "unknown" so the UI never claims a limitation it
   * can't actually see.
   */
  function scfAccountInfo(productState) {
    const ps = productState && typeof productState === "object" ? productState : null;
    if (!ps) return { known: false, product: "", tier: "unknown", restricted: false };
    const rawProduct = typeof ps.product === "string" ? ps.product : "";
    const product = rawProduct.trim().toLowerCase();
    const finRaw = typeof ps["financial-product"] === "string" ? ps["financial-product"] : "";
    const fin = finRaw.trim().toLowerCase();
    let tier = "unknown";
    if (product === "free" || product.indexOf("free-") === 0 || product.indexOf("free_") === 0 || /(^|[,:\s])pr:free\b/.test(fin)) {
      tier = "free";
    } else if (product.indexOf("premium") === 0 || /(^|[,:\s])pr:premium\b/.test(fin)) {
      tier = "premium";
    }
    return { known: true, product: product, tier: tier, restricted: tier === "free" };
  }

  // ───────────────────────────────────────────────────────────────────────
  // Logging + storage
  // ───────────────────────────────────────────────────────────────────────

  const debugLog = [];

  function safeJson(value) {
    try {
      return JSON.stringify(value);
    } catch (e) {
      return String(value);
    }
  }

  function formatArg(a) {
    if (typeof a === "string") return a;
    // Errors have no enumerable fields, so JSON.stringify would only show "{}".
    if (a && typeof a === "object" && typeof a.message === "string" && a.message) {
      return a.name && a.name !== "Error" ? a.name + ": " + a.message : a.message;
    }
    return safeJson(a);
  }

  function log() {
    const parts = [];
    for (let i = 0; i < arguments.length; i++) parts.push(formatArg(arguments[i]));
    const line = "[Spiceify Crossfade] " + parts.join(" ");
    debugLog.push(line);
    if (debugLog.length > 60) debugLog.shift();
    try {
      console.info(line);
    } catch (e) {
      /* ignore */
    }
  }

  function readRawOptions() {
    try {
      if (typeof Spicetify !== "undefined" && Spicetify.LocalStorage && typeof Spicetify.LocalStorage.get === "function") {
        return Spicetify.LocalStorage.get(STORAGE_KEY);
      }
      if (W.localStorage && typeof W.localStorage.getItem === "function") return W.localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      log("could not read saved options", e);
    }
    return null;
  }

  function writeRawOptions(value) {
    try {
      if (typeof Spicetify !== "undefined" && Spicetify.LocalStorage && typeof Spicetify.LocalStorage.set === "function") {
        Spicetify.LocalStorage.set(STORAGE_KEY, value);
      } else if (W.localStorage && typeof W.localStorage.setItem === "function") {
        W.localStorage.setItem(STORAGE_KEY, value);
      }
      return true;
    } catch (e) {
      log("could not save options", e);
      return false;
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  // Runtime state
  // ───────────────────────────────────────────────────────────────────────

  const rt = {
    ready: false,
    stopped: false,
    // True on a first run where the native settings weren't readable yet at
    // startup: keep the adopted duration open until the retry can read it.
    pendingAdopt: false,
    // True when a settings write was owed while the native settings weren't
    // available yet (e.g. restored options at startup). A read that sees the
    // settings appear early must not make the startup retry skip that write.
    pendingApply: false,
    options: scfNormalizeOptions(null),
    native: {
      available: false,
      backend: false,
      crossfade: null,
      durationMs: null,
      lastError: null,
      // "read" | "write" | null — which operation produced lastError.
      errorSource: null,
    },
    account: { known: false, product: "", tier: "unknown", restricted: false },
    lastResult: "idle",
    lastAppliedAt: 0,
    nextBtn: null,
    panel: null,
  };

  // Reads and writes to the native settings are asynchronous and can overlap
  // (e.g. a settings read while a toggle is still being written). Every local
  // write bumps nativeEpoch, and a read whose epoch is stale is discarded so an
  // older value can never overwrite a newer write. Writes are chained so they
  // reach Spotify in the order the user made them.
  let nativeEpoch = 0;
  let writeChain = Promise.resolve();

  // ───────────────────────────────────────────────────────────────────────
  // Account tier (read-only, from Spicetify.Platform.initialProductState)
  // ───────────────────────────────────────────────────────────────────────

  function readAccountState() {
    try {
      const platform = Spicetify.Platform;
      return scfAccountInfo(platform && platform.initialProductState);
    } catch (e) {
      return scfAccountInfo(null);
    }
  }

  function refreshAccount() {
    const before = rt.account;
    const info = readAccountState();
    rt.account = info;
    if (before.tier !== info.tier || before.restricted !== info.restricted) {
      if (info.restricted) {
        log(
          "Spotify account is Free — the native crossfade engine does not overlap songs on Free accounts; settings are still saved to the account, and Spiceify never skips tracks"
        );
      } else if (info.tier === "premium") {
        log("Spotify account is Premium — native crossfade can engage at the end of each track");
      }
      updatePlaybarButton();
    }
    return rt.account;
  }

  // ───────────────────────────────────────────────────────────────────────
  // Outcome + native playback settings (the same objects Settings → Playback uses)
  // ───────────────────────────────────────────────────────────────────────

  function computeOutcome() {
    refreshAccount();
    if (rt.stopped) return "stopped";
    if (!rt.ready) return "not-ready";
    if (!rt.options.enabled) return "disabled";
    if (!rt.native.available) return "native-unavailable";
    if (rt.native.crossfade !== true) return "native-off";
    if (rt.account.restricted) return "account-free";
    return "active";
  }

  function checkNow() {
    rt.lastResult = computeOutcome();
    return rt.lastResult;
  }

  function scfPlaybackSettings() {
    try {
      const settings = Spicetify.Platform && Spicetify.Platform.SettingsAPI;
      const pb = settings && settings.playback;
      if (
        pb &&
        pb.audioCrossfade &&
        typeof pb.audioCrossfade.getValue === "function" &&
        typeof pb.audioCrossfade.setValue === "function" &&
        pb.audioCrossfadeMs &&
        typeof pb.audioCrossfadeMs.getValue === "function" &&
        typeof pb.audioCrossfadeMs.setValue === "function"
      ) {
        return pb;
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function markUnavailable() {
    nativeEpoch++; // discard any read that was started while settings existed
    rt.native.available = false;
    rt.native.backend = false;
    rt.native.crossfade = null;
    rt.native.durationMs = null;
    // Availability has its own panel message; never keep a stale read error.
    if (rt.native.errorSource === "read") clearNativeError();
  }

  function clearNativeError() {
    rt.native.lastError = null;
    rt.native.errorSource = null;
  }

  async function syncNative() {
    const pb = scfPlaybackSettings();
    if (!pb) {
      markUnavailable();
      updatePlaybarButton();
      return rt.native;
    }
    const epoch = nativeEpoch;
    rt.native.available = true;
    rt.native.backend = !!pb.audioCrossfade.rpc;
    try {
      const values = await Promise.all([pb.audioCrossfade.getValue(), pb.audioCrossfadeMs.getValue()]);
      if (nativeEpoch !== epoch) return rt.native; // a newer write (or lost settings) won the race
      rt.native.crossfade = !!values[0];
      rt.native.durationMs = Number(values[1]) || 0;
      // A successful read clears a previous read error, but never hides a
      // failed write (the panel keeps showing it until a write succeeds).
      if (rt.native.errorSource === "read") clearNativeError();
      updatePlaybarButton();
    } catch (e) {
      if (nativeEpoch !== epoch) return rt.native;
      rt.native.errorSource = "read";
      rt.native.lastError = String((e && e.message) || e);
      log("could not read native crossfade settings", e);
    }
    return rt.native;
  }

  async function applyNativeNow() {
    const pb = scfPlaybackSettings();
    if (!pb) {
      markUnavailable();
      rt.pendingApply = true;
      updatePlaybarButton();
      syncPanel();
      checkNow();
      return false;
    }
    const epoch = ++nativeEpoch;
    rt.native.available = true;
    rt.native.backend = !!pb.audioCrossfade.rpc;
    const targetMs = rt.options.durationSec * 1000;
    // Options may have changed while this write was queued behind another.
    const enabled = rt.options.enabled;
    try {
      if (enabled) {
        // Duration first, then switch on (some builds reset duration when toggled).
        await pb.audioCrossfadeMs.setValue(targetMs);
        await pb.audioCrossfade.setValue(true);
        rt.native.crossfade = true;
        rt.native.durationMs = targetMs;
      } else {
        await pb.audioCrossfade.setValue(false);
        rt.native.crossfade = false;
      }
      clearNativeError();
      rt.pendingApply = false;
      rt.lastAppliedAt = Date.now();
      log("native crossfade " + (enabled ? "on" : "off") + (enabled ? " @ " + targetMs + "ms" : ""));
    } catch (e) {
      rt.native.errorSource = "write";
      rt.native.lastError = String((e && e.message) || e);
      log("could not apply native crossfade settings", e);
      updatePlaybarButton();
      syncPanel();
      checkNow();
      return false;
    }
    updatePlaybarButton();
    syncPanel();
    checkNow();
    return true;
  }

  function applyNative() {
    const run = writeChain.then(() => applyNativeNow());
    writeChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function retryNative(tries) {
    if (rt.native.available && !rt.pendingAdopt && !rt.pendingApply) return;
    if (rt.stopped || typeof setTimeout !== "function" || tries > 20) {
      rt.pendingApply = false;
      if (rt.pendingAdopt) {
        rt.pendingAdopt = false;
        if (!rt.stopped) saveOptions(); // persist default options even without a native engine
      }
      return;
    }
    setTimeout(async () => {
      if (rt.stopped) return;
      if (rt.native.available && !rt.pendingAdopt && !rt.pendingApply) return;
      const n = await syncNative();
      if (n.available) {
        if (rt.pendingAdopt) {
          // First run: the native settings arrived after init — adopt the
          // account's current duration before applying anything.
          rt.pendingAdopt = false;
          rt.options.durationSec = scfMsToSec(n.durationMs, rt.options.durationSec);
          saveOptions();
        }
        rt.pendingApply = false;
        if (rt.options.enabled) await applyNative();
        else {
          updatePlaybarButton();
          syncPanel();
          checkNow();
        }
      } else {
        retryNative(tries + 1);
      }
    }, 1500);
  }

  // ───────────────────────────────────────────────────────────────────────
  // Options
  // ───────────────────────────────────────────────────────────────────────

  function saveOptions() {
    writeRawOptions(
      JSON.stringify({
        v: 1,
        enabled: rt.options.enabled,
        durationSec: rt.options.durationSec,
      })
    );
  }

  async function setOptions(patch) {
    const merged = { enabled: rt.options.enabled, durationSec: rt.options.durationSec };
    if (patch && typeof patch === "object") {
      if (Object.prototype.hasOwnProperty.call(patch, "enabled")) merged.enabled = patch.enabled;
      if (Object.prototype.hasOwnProperty.call(patch, "durationSec")) merged.durationSec = patch.durationSec;
    }
    rt.pendingAdopt = false; // an explicit choice always wins over adoption
    rt.options = scfNormalizeOptions(merged);
    saveOptions();
    await applyNative();
    return Object.assign({}, rt.options);
  }

  function stop() {
    rt.stopped = true;
    if (rt.nextBtn && typeof rt.nextBtn.deregister === "function") {
      try {
        rt.nextBtn.deregister();
      } catch (e) {
        /* ignore */
      }
    }
    rt.nextBtn = null;
    W.__spiceifyCrossfadeActive = false;
  }

  // ───────────────────────────────────────────────────────────────────────
  // Playbar button
  // ───────────────────────────────────────────────────────────────────────

  const ICON_SVG =
    '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">' +
    '<path d="M1.5 4.5c3.1 0 3.4 7 6.5 7s3.4-7 6.5-7"/>' +
    '<path d="M1.5 11.5c3.1 0 3.4-7 6.5-7s3.4 7 6.5 7" opacity=".5"/>' +
    "</svg>";

  function buttonLabel() {
    if (!rt.options.enabled) return "Spiceify Crossfade — off";
    if (!rt.native.available) return "Spiceify Crossfade — native engine unavailable";
    if (rt.native.crossfade !== true) return "Spiceify Crossfade — not applied · open panel";
    if (rt.account.restricted) return "Spiceify Crossfade — on · " + rt.options.durationSec + " s · Spotify Free won't overlap";
    return "Spiceify Crossfade — on · " + rt.options.durationSec + " s";
  }

  function isEffectivelyActive() {
    return !!(rt.options.enabled && rt.native.available && rt.native.crossfade === true && !rt.account.restricted);
  }

  function attachPlaybarButton() {
    if (rt.nextBtn || typeof document === "undefined") return true;
    const Btn = typeof Spicetify !== "undefined" && Spicetify.Playbar && Spicetify.Playbar.Button;
    if (!Btn) return false; // playbar not ready yet — caller retries
    try {
      rt.nextBtn = new Btn(buttonLabel(), ICON_SVG, () => openPanel(), false, isEffectivelyActive(), true);
      // Spicetify's Button only sets `title` when Tippy isn't available, so
      // give the button an explicit accessible name in every build.
      const el = rt.nextBtn.element;
      if (el && typeof el.setAttribute === "function") el.setAttribute("aria-label", buttonLabel());
      return true;
    } catch (e) {
      log("could not create playbar button", e);
      return true; // don't spam retries on a constructor error
    }
  }

  function attachPlaybarButtonSoon(tries) {
    if (rt.stopped || attachPlaybarButton() || tries > 40 || typeof setTimeout !== "function") return;
    setTimeout(() => attachPlaybarButtonSoon(tries + 1), 500);
  }

  function updatePlaybarButton() {
    if (!rt.nextBtn) return;
    try {
      rt.nextBtn.label = buttonLabel();
      rt.nextBtn.active = isEffectivelyActive();
      const el = rt.nextBtn.element;
      if (el && typeof el.setAttribute === "function") el.setAttribute("aria-label", buttonLabel());
    } catch (e) {
      /* ignore */
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  // Settings panel (plain DOM inside Spicetify.PopupModal)
  // ───────────────────────────────────────────────────────────────────────

  const STYLES = `
.scf-wrap {
  --scf-green: var(--spice-button, #1ed760);
  --scf-text: var(--spice-text, #ffffff);
  --scf-sub: var(--spice-subtext, #b3b3b3);
  display: flex;
  flex-direction: column;
  width: 100%;
  padding-top: 2px;
  color: var(--scf-text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
  line-height: 1.4;
}
.scf-wrap * { box-sizing: border-box; }
.scf-lead { margin: 0 0 10px; font-size: 13px; line-height: 1.5; color: var(--scf-sub); }
.scf-row { display: flex; align-items: center; justify-content: space-between; gap: 18px; padding: 14px 0; border-top: 1px solid rgba(255, 255, 255, 0.08); }
.scf-lead + .scf-row { border-top: 0; }
.scf-row-text { min-width: 0; }
.scf-row-title { font-size: 14px; font-weight: 700; color: var(--scf-text); }
.scf-row-sub { margin-top: 3px; font-size: 12px; line-height: 1.45; color: var(--scf-sub); }
.scf-switch { position: relative; flex: 0 0 auto; width: 40px; height: 22px; padding: 0; border: 0; border-radius: 999px; background: rgba(255, 255, 255, 0.22); cursor: pointer; transition: background 0.18s ease; }
.scf-switch.on { background: var(--scf-green); }
.scf-switch:disabled { opacity: 0.45; cursor: not-allowed; }
.scf-switch:focus-visible { outline: 2px solid var(--scf-text); outline-offset: 2px; }
.scf-knob { position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #ffffff; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); transition: transform 0.18s ease; }
.scf-switch.on .scf-knob { transform: translateX(18px); }
.scf-section { padding: 14px 0 12px; border-top: 1px solid rgba(255, 255, 255, 0.08); }
.scf-row-top { padding: 0; border-top: 0; align-items: flex-start; }
.scf-duration { flex: 0 0 auto; color: var(--scf-green); font-size: 24px; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; }
.scf-duration-unit { margin-left: 2px; font-size: 13px; font-weight: 700; }
.scf-range { -webkit-appearance: none; appearance: none; display: block; width: 100%; height: 4px; margin: 18px 0 8px; border-radius: 999px; background: rgba(255, 255, 255, 0.22); outline: none; cursor: pointer; }
.scf-range::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 16px; height: 16px; border-radius: 50%; background: #ffffff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45); cursor: pointer; }
.scf-range:disabled { opacity: 0.45; cursor: not-allowed; }
.scf-range-ticks { display: flex; justify-content: space-between; padding: 0 1px; font-size: 11px; color: var(--scf-sub); opacity: 0.8; }
.scf-muted .scf-row-title, .scf-muted .scf-duration { opacity: 0.55; }
.scf-status { display: flex; align-items: flex-start; gap: 9px; margin-top: 4px; padding: 11px 13px; border-radius: 10px; background: rgba(255, 255, 255, 0.06); font-size: 12px; line-height: 1.45; color: var(--scf-sub); }
.scf-status::before { content: ""; flex: 0 0 auto; width: 8px; height: 8px; margin-top: 4px; border-radius: 50%; background: var(--scf-green); box-shadow: 0 0 0 3px rgba(30, 215, 96, 0.16); }
.scf-status.off::before { background: var(--scf-sub); box-shadow: none; }
.scf-status.warn { color: #ffd79a; }
.scf-status.warn::before { background: #f5a623; box-shadow: 0 0 0 3px rgba(245, 166, 35, 0.18); }
.scf-status.err { color: #ffb4b4; }
.scf-status.err::before { background: #e91429; box-shadow: 0 0 0 3px rgba(233, 20, 41, 0.18); }
`;

  function ensureStyles() {
    if (typeof document === "undefined") return;
    try {
      if (document.getElementById(STYLE_ID)) return;
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = STYLES;
      (document.head || document.documentElement).appendChild(style);
    } catch (e) {
      log("could not inject styles", e);
    }
  }

  function panelRow(key, title, sub) {
    return (
      '<div class="scf-row" data-scf-row="' + key + '">' +
      '<div class="scf-row-text"><div class="scf-row-title">' + title + '</div><div class="scf-row-sub">' + sub + "</div></div>" +
      '<button type="button" class="scf-switch" role="switch" aria-checked="false" aria-label="' + title + '" data-scf-toggle="' + key + '"><span class="scf-knob"></span></button>' +
      "</div>"
    );
  }

  function buildPanel() {
    const root = document.createElement("div");
    root.className = "scf-wrap";
    root.innerHTML =
      '<p class="scf-lead">Blend songs into each other with Spotify\'s native crossfade engine — the same account-level setting the mobile app uses. Every song plays to its end; Spiceify never skips tracks.</p>' +
      panelRow(
        "enabled",
        "Enable crossfade",
        "Turn native crossfade on or off. This writes your Spotify account setting, so it applies on the mobile app too."
      ) +
      '<div class="scf-section" data-scf-duration-section>' +
      '<div class="scf-row scf-row-top">' +
      '<div class="scf-row-text"><div class="scf-row-title">Transition length</div>' +
      '<div class="scf-row-sub">How long the two songs overlap when Spotify\'s engine blends them at the track boundary.</div></div>' +
      '<div class="scf-duration"><span data-scf-duration-value>' +
      rt.options.durationSec +
      '</span><span class="scf-duration-unit">s</span></div>' +
      "</div>" +
      '<input class="scf-range" type="range" min="' +
      MIN_SEC +
      '" max="' +
      MAX_SEC +
      '" step="1" value="' +
      rt.options.durationSec +
      '" data-scf-duration aria-label="Transition length in seconds">' +
      '<div class="scf-range-ticks"><span>' +
      MIN_SEC +
      " s</span><span>6 s</span><span>" +
      MAX_SEC +
      " s</span></div>" +
      "</div>" +
      '<div class="scf-status" data-scf-status><span data-scf-status-text></span></div>';
    return root;
  }

  function paintRange(range, valueSec) {
    if (!range || !range.style) return;
    const pct = ((valueSec - MIN_SEC) / (MAX_SEC - MIN_SEC)) * 100;
    range.style.background = "linear-gradient(to right, var(--scf-green) " + pct + "%, rgba(255, 255, 255, 0.22) " + pct + "%)";
  }

  async function openPanel() {
    if (typeof document === "undefined" || !(Spicetify.PopupModal && typeof Spicetify.PopupModal.display === "function")) return false;
    ensureStyles();
    await syncNative();
    refreshAccount();
    checkNow();
    const root = buildPanel();
    const toggles = {
      enabled: root.querySelector('[data-scf-toggle="enabled"]'),
    };
    const els = {
      toggles: toggles,
      range: root.querySelector("[data-scf-duration]"),
      durationValue: root.querySelector("[data-scf-duration-value]"),
      durationSection: root.querySelector("[data-scf-duration-section]"),
      status: root.querySelector("[data-scf-status]"),
      statusText: root.querySelector("[data-scf-status-text]"),
    };
    Object.keys(toggles).forEach((key) => {
      const btn = toggles[key];
      if (!btn) return;
      btn.addEventListener("click", () => {
        if (!rt.native.available) return;
        setOptions({ [key]: !rt.options[key] });
      });
    });
    if (els.range) {
      els.range.addEventListener("input", () => {
        const v = scfClampDurationStrict(els.range.value, rt.options.durationSec);
        if (els.durationValue) els.durationValue.textContent = String(v);
        paintRange(els.range, v);
      });
      els.range.addEventListener("change", () => {
        const v = scfClampDurationStrict(els.range.value, rt.options.durationSec);
        setOptions({ durationSec: v });
      });
    }
    rt.panel = { root: root, els: els };
    Spicetify.PopupModal.display({ title: "Spiceify Crossfade", content: root, isLarge: false });
    syncPanel();
    return true;
  }

  function syncPanel() {
    const panel = rt.panel;
    if (!panel || !panel.root || panel.root.isConnected === false) return;
    const els = panel.els;
    const o = rt.options;
    const n = rt.native;
    const a = refreshAccount();
    const toggle = els.toggles.enabled;
    if (toggle) {
      toggle.classList.toggle("on", !!o.enabled);
      toggle.setAttribute("aria-checked", String(!!o.enabled));
      toggle.disabled = !n.available;
    }
    if (els.durationValue) els.durationValue.textContent = String(o.durationSec);
    if (els.range) {
      let dragging = false;
      try {
        dragging = document.activeElement === els.range;
      } catch (e) {
        /* ignore */
      }
      if (!dragging) els.range.value = String(o.durationSec);
      els.range.disabled = !n.available;
      paintRange(els.range, o.durationSec);
    }
    if (els.durationSection) els.durationSection.classList.toggle("scf-muted", !o.enabled);

    let text = "";
    let cls = "scf-status";
    if (!n.available) {
      cls += " err";
      text = "Spotify's native crossfade settings aren't available in this Spotify build. Update Spotify to use Spiceify Crossfade.";
    } else if (o.enabled && n.lastError) {
      cls += " err";
      text =
        "Couldn't " +
        (n.errorSource === "read" ? "read" : "apply") +
        " Spotify's crossfade settings — " +
        n.lastError +
        ". Spotify's native crossfade is still " +
        (n.crossfade === true ? "on" : "off") +
        "; toggle crossfade off and on to retry.";
    } else if (o.enabled && n.crossfade !== true) {
      cls += " err";
      text = "Spotify's native crossfade is currently off even though Spiceify Crossfade is enabled. Toggle crossfade off and on to re-apply it.";
    } else if (o.enabled && a.restricted) {
      cls += " warn";
      text =
        "Spotify Free account — native crossfade is saved (" +
        o.durationSec +
        " s), but Spotify's engine doesn't overlap songs on Free accounts, so tracks change at their normal end. Spiceify never skips tracks early.";
    } else if (o.enabled) {
      text =
        "Native crossfade is active · " +
        o.durationSec +
        " s overlap" +
        (a.tier === "premium" ? " · Spotify Premium" : "") +
        (n.backend ? "" : " · local prefs mode");
    } else {
      cls += " off";
      text = "Crossfade is off — songs transition normally." + (n.lastError ? " (" + n.lastError + ")" : "");
      if (n.lastError) cls += " err";
    }
    if (els.status) els.status.className = cls;
    if (els.statusText) els.statusText.textContent = text;
  }

  // ───────────────────────────────────────────────────────────────────────
  // Init + public debug API
  // ───────────────────────────────────────────────────────────────────────

  async function getState() {
    refreshAccount();
    await syncNative();
    checkNow();
    return {
      version: VERSION,
      ready: rt.ready,
      pendingAdopt: rt.pendingAdopt,
      pendingApply: rt.pendingApply,
      options: Object.assign({}, rt.options),
      native: Object.assign({}, rt.native),
      account: Object.assign({}, rt.account),
      lastResult: rt.lastResult,
      lastAppliedAt: rt.lastAppliedAt,
      logs: debugLog.slice(-12),
    };
  }

  W.SpicetifyCrossfade = {
    version: VERSION,
    storageKey: STORAGE_KEY,
    getOptions: () => Object.assign({}, rt.options),
    getState: getState,
    setOptions: (patch) => setOptions(patch),
    applyNative: () => applyNative(),
    checkNow: () => checkNow(),
    openPanel: () => openPanel(),
    stop: () => stop(),
    _internals: {
      scfClampDuration: scfClampDuration,
      scfClampDurationStrict: scfClampDurationStrict,
      scfNormalizeOptions: scfNormalizeOptions,
      scfMsToSec: scfMsToSec,
      scfAccountInfo: scfAccountInfo,
    },
  };

  async function init() {
    refreshAccount();
    let saved = null;
    const raw = readRawOptions();
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") saved = parsed;
      } catch (e) {
        log("ignoring unreadable saved options", e);
      }
    }

    const native = await syncNative();
    if (saved) {
      rt.options = scfNormalizeOptions(saved);
    } else if (native.available) {
      rt.options = scfNormalizeOptions({
        enabled: true,
        durationSec: scfMsToSec(native.durationMs, DEFAULT_SEC),
      });
    } else {
      // Native settings usually arrive a moment after the extension loads.
      // Keep defaults for now, don't persist them yet, and adopt the
      // account's real duration when retryNative() can read it.
      rt.options = scfNormalizeOptions(null);
      rt.pendingAdopt = true;
    }
    rt.ready = true;
    if (!rt.pendingAdopt) saveOptions(); // also persists adopted defaults

    if (rt.options.enabled) {
      await applyNative();
    } else {
      updatePlaybarButton();
      syncPanel();
      checkNow();
    }
    if (!rt.native.available) {
      log("Spotify native crossfade settings unavailable at startup; will retry");
      retryNative(0);
    }
    attachPlaybarButtonSoon(0);
    updatePlaybarButton();
    log(
      "ready — " +
        (rt.options.enabled ? "on" : "off") +
        ", " +
        rt.options.durationSec +
        "s, native=" +
        rt.native.available +
        ", account=" +
        rt.account.tier
    );
  }

  function canStart() {
    return typeof Spicetify !== "undefined" && !!Spicetify.Platform;
  }

  function start() {
    init().catch((e) => log("init failed", e && e.stack ? e.stack : e));
  }

  if (canStart()) {
    start();
  } else {
    (function waitForSpicetify(tries) {
      if (rt.stopped || canStart()) {
        if (!rt.stopped) start();
        return;
      }
      if (tries > 300 || typeof setTimeout !== "function") return;
      setTimeout(() => waitForSpicetify(tries + 1), 100);
    })(0);
  }
})();
