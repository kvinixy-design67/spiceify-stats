// NAME: Spiceify Stats
// AUTHOR: Spiceify Stats contributors
// VERSION: 1.0.0
// DESCRIPTION: Counts how many times you listen to songs, albums and artists and powers the Spiceify Stats custom app.

/**
 * Spiceify Stats — background listener
 * ------------------------------------
 * Runs inside the official Spotify desktop client (via Spicetify) and keeps
 * local play-count statistics in localStorage.
 *
 * Counting rules
 *  - A listen is counted once playback of the current track reaches
 *    `min(30s, 50% of the track)` of *actual* listening time (floor 1.5s).
 *  - Pauses do not count, but accumulated listening time carries across pauses.
 *  - Seeking forward does not count skipped time as listening.
 *  - Repeat-one loops count each pass.
 *  - Tracks listened to for 3s+ but never reaching the threshold are counted as skips.
 *  - Only music tracks are counted (`spotify:track:` and local files); ads,
 *    podcasts/episodes and other media are ignored.
 *
 * Data format (localStorage key `spiceify:stats:v1`, shared with the custom app)
 *  {
 *    version: 1, createdAt, updatedAt,
 *    totals: { plays, msListened, skips, completions },
 *    tracks:  { [uri]: { uri, name, artist, artists?, album, albumUri, albumKey, cover,
 *                        durationMs, plays, ms, completions, firstPlayed, lastPlayed } },
 *    albums:  { [albumKey]: { uri, name, artist, artistUri, cover, plays, ms, firstPlayed, lastPlayed } },
 *    artists: { [artistKey]: { uri, name, cover, plays, ms, firstPlayed, lastPlayed } },
 *    daily:   { "YYYY-MM-DD": { plays, ms } },
 *    monthly: { "YYYY-MM": { plays, ms } },
 *    hourly:  number[24], weekday: number[7],
 *    years:   { "YYYY": { plays, ms, tracks:{uri:plays}, albums:{key:plays}, artists:{key:plays},
 *                         daily, monthly, hourly[24], weekday[7] } },
 *    recent:  [{ t, uri, name, artist, album, albumKey, cover, ms }]  // newest first, max 300
 *  }
 */

(function spiceifyStats() {
  "use strict";

  const W = typeof window !== "undefined" ? window : globalThis;

  // Avoid double injection (e.g. when Spotify reloads the bundle).
  if (W.__spiceifyStatsActive) return;

  // Wait until Spicetify's Player wrapper is ready.
  if (!W.Spicetify || !Spicetify.Player || typeof Spicetify.Player.getProgress !== "function") {
    setTimeout(spiceifyStats, 250);
    return;
  }

  // Claim the instance before doing any setup so a second pending instance
  // (which may be waiting on the same retry loop) exits on its next attempt.
  W.__spiceifyStatsActive = true;

  const VERSION = "1.0.0";
  const STORAGE_KEY = "spiceify:stats:v1";
  const TICK_MS = 1000;
  const SAVE_INTERVAL_MS = 2000;
  const MAX_RECENT = 300;
  const MIN_SKIP_MS = 3000;
  const EVT_UPDATED = "spiceify:stats-updated";
  const EVT_RELOAD = "spiceify:stats-reload";

  // -------------------------------------------------------------------------
  // Small utilities
  // -------------------------------------------------------------------------

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function dayKey(timestamp) {
    const d = new Date(timestamp);
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function monthKey(timestamp) {
    const d = new Date(timestamp);
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1);
  }

  function isFiniteNumber(v) {
    return typeof v === "number" && isFinite(v) && v > 0;
  }

  function num(v) {
    return isFiniteNumber(Number(v)) ? Number(v) : 0;
  }

  function isPlainObject(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  function dispatch(name) {
    try {
      W.dispatchEvent(new CustomEvent(name));
    } catch (e) {
      /* older environments without CustomEvent — ignore */
    }
  }

  // LocalStorage wrapper (Spicetify.LocalStorage is a thin wrapper around localStorage).
  function readRaw() {
    try {
      if (Spicetify.LocalStorage && typeof Spicetify.LocalStorage.get === "function") {
        return Spicetify.LocalStorage.get(STORAGE_KEY);
      }
      return W.localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      return null;
    }
  }

  function writeRaw(value) {
    try {
      if (Spicetify.LocalStorage && typeof Spicetify.LocalStorage.set === "function") {
        Spicetify.LocalStorage.set(STORAGE_KEY, value);
      } else {
        W.localStorage.setItem(STORAGE_KEY, value);
      }
    } catch (e) {
      console.error("[Spiceify Stats] Could not save stats to localStorage:", e);
    }
  }

  // -------------------------------------------------------------------------
  // State schema / loading
  // -------------------------------------------------------------------------

  function freshState() {
    return {
      version: 1,
      createdAt: Date.now(),
      updatedAt: 0,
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
  }

  function numericArray(value, length) {
    const out = new Array(length).fill(0);
    if (Array.isArray(value)) {
      for (let i = 0; i < length; i++) out[i] = num(value[i]);
    }
    return out;
  }

  function normalizeState(raw) {
    const state = freshState();
    if (!isPlainObject(raw)) return state;

    state.createdAt = num(raw.createdAt) || state.createdAt;
    state.updatedAt = num(raw.updatedAt);

    const totals = isPlainObject(raw.totals) ? raw.totals : {};
    state.totals = {
      plays: num(totals.plays),
      msListened: num(totals.msListened),
      skips: num(totals.skips),
      completions: num(totals.completions)
    };

    // Sanitize aggregate maps (drop non-object values).
    for (const key of ["tracks", "albums", "artists", "daily", "monthly"]) {
      state[key] = {};
      if (isPlainObject(raw[key])) {
        for (const [k, v] of Object.entries(raw[key])) {
          if (isPlainObject(v)) state[key][k] = v;
        }
      }
    }

    state.hourly = numericArray(raw.hourly, 24);
    state.weekday = numericArray(raw.weekday, 7);

    state.years = {};
    if (isPlainObject(raw.years)) {
      for (const [year, yv] of Object.entries(raw.years)) {
        if (!/^\d{4}$/.test(year) || !isPlainObject(yv)) continue;
        const clean = {
          plays: num(yv.plays),
          ms: num(yv.ms),
          tracks: {},
          albums: {},
          artists: {},
          daily: {},
          monthly: {},
          hourly: numericArray(yv.hourly, 24),
          weekday: numericArray(yv.weekday, 7)
        };
        for (const mapKey of ["tracks", "albums", "artists", "daily", "monthly"]) {
          if (isPlainObject(yv[mapKey])) {
            for (const [k, v] of Object.entries(yv[mapKey])) {
              if (mapKey === "tracks" || mapKey === "albums" || mapKey === "artists") {
                const n = num(v);
                if (n > 0) clean[mapKey][k] = n;
              } else if (isPlainObject(v)) {
                clean[mapKey][k] = { plays: num(v.plays), ms: num(v.ms) };
              }
            }
          }
        }
        state.years[year] = clean;
      }
    }

    state.recent = [];
    if (Array.isArray(raw.recent)) {
      for (const ev of raw.recent) {
        if (isPlainObject(ev) && typeof ev.uri === "string" && ev.uri) {
          state.recent.push(ev);
          if (state.recent.length >= MAX_RECENT) break;
        }
      }
    }

    return state;
  }

  let state = (() => {
    const raw = readRaw();
    if (!raw) return freshState();
    try {
      return normalizeState(JSON.parse(raw));
    } catch (e) {
      console.warn("[Spiceify Stats] Stored stats were corrupt; starting fresh.", e);
      return freshState();
    }
  })();

  // -------------------------------------------------------------------------
  // Counting engine
  // -------------------------------------------------------------------------

  let session = null;
  // session = { uri, meta, listenedMs, counted, completionCounted, lastProgress, lastTickAt }

  let dirty = false;
  let lastSaveAt = 0;

  function yearBucket(year) {
    let yb = state.years[year];
    if (!yb) {
      yb = state.years[year] = {
        plays: 0,
        ms: 0,
        tracks: {},
        albums: {},
        artists: {},
        daily: {},
        monthly: {},
        hourly: new Array(24).fill(0),
        weekday: new Array(7).fill(0)
      };
    }
    return yb;
  }

  function inc(map, key) {
    map[key] = (map[key] || 0) + 1;
  }

  function addDaily(map, key, field, amount) {
    if (!map[key]) map[key] = { plays: 0, ms: 0 };
    map[key][field] = num(map[key][field]) + amount;
  }

  function addMonthly(map, key, field, amount) {
    if (!map[key]) map[key] = { plays: 0, ms: 0 };
    map[key][field] = num(map[key][field]) + amount;
  }

  function ensureRecords(meta, now) {
    let track = state.tracks[meta.uri];
    if (!track) {
      track = state.tracks[meta.uri] = {
        uri: meta.uri,
        name: meta.name,
        artist: meta.artistStr,
        artists: meta.artists.map((a, i) => ({
          key: meta.artistKeys[i],
          name: a.name,
          uri: a.uri || ""
        })),
        album: meta.album,
        albumUri: meta.albumUri,
        albumKey: meta.albumKey,
        cover: meta.cover,
        durationMs: meta.durationMs,
        plays: 0,
        ms: 0,
        completions: 0,
        firstPlayed: now,
        lastPlayed: now
      };
    } else {
      if (meta.name && meta.name !== "Unknown track") track.name = meta.name;
      if (meta.artistStr && meta.artistStr !== "Unknown artist") track.artist = meta.artistStr;
      if (meta.album && meta.album !== "Unknown album") track.album = meta.album;
      if (meta.albumKey) track.albumKey = meta.albumKey;
      if (meta.cover) track.cover = meta.cover;
      if (meta.durationMs) track.durationMs = meta.durationMs;
    }

    let album = state.albums[meta.albumKey];
    if (!album) {
      album = state.albums[meta.albumKey] = {
        uri: meta.albumKey,
        name: meta.album,
        artist: meta.albumArtist,
        artistUri: (meta.artists[0] && meta.artists[0].uri) || "",
        cover: meta.cover,
        plays: 0,
        ms: 0,
        firstPlayed: now,
        lastPlayed: now
      };
    } else {
      if (meta.cover) album.cover = meta.cover;
      if (meta.albumArtist && meta.albumArtist !== "Unknown artist") album.artist = meta.albumArtist;
    }

    const artistRecords = meta.artistKeys.map((key, i) => {
      let a = state.artists[key];
      if (!a) {
        a = state.artists[key] = {
          uri: key,
          name: (meta.artists[i] && meta.artists[i].name) || "Unknown artist",
          cover: meta.cover,
          plays: 0,
          ms: 0,
          firstPlayed: now,
          lastPlayed: now
        };
      }
      return a;
    });

    return { track, album, artists: artistRecords };
  }

  function thresholdFor(meta) {
    if (!meta.durationMs || meta.durationMs <= 0) return 30000;
    return Math.max(1500, Math.min(30000, Math.round(meta.durationMs * 0.5)));
  }

  function startSession(meta, progress, now) {
    session = {
      uri: meta.uri,
      meta,
      listenedMs: 0,
      counted: false,
      completionCounted: false,
      lastProgress: progress,
      lastTickAt: now
    };
  }

  function finalizeSession() {
    if (!session) return;
    if (!session.counted && session.listenedMs >= MIN_SKIP_MS) {
      state.totals.skips += 1;
      dirty = true;
    }
    session = null;
  }

  function addListenedMs(meta, deltaMs, now) {
    const rec = ensureRecords(meta, now);
    const d = new Date(now);
    const year = String(d.getFullYear());
    const dk = dayKey(now);
    const mk = monthKey(now);
    const yb = yearBucket(year);

    state.totals.msListened += deltaMs;

    rec.track.ms = num(rec.track.ms) + deltaMs;
    rec.album.ms = num(rec.album.ms) + deltaMs;
    for (const a of rec.artists) a.ms = num(a.ms) + deltaMs;

    addDaily(state.daily, dk, "ms", deltaMs);
    addMonthly(state.monthly, mk, "ms", deltaMs);
    yb.ms += deltaMs;
    addDaily(yb.daily, dk, "ms", deltaMs);
    addMonthly(yb.monthly, mk, "ms", deltaMs);

    dirty = true;
  }

  function recordPlay(meta, now) {
    const rec = ensureRecords(meta, now);
    const d = new Date(now);
    const year = String(d.getFullYear());
    const dk = dayKey(now);
    const mk = monthKey(now);
    const hour = d.getHours();
    const weekday = d.getDay();
    const yb = yearBucket(year);

    state.totals.plays += 1;

    rec.track.plays = num(rec.track.plays) + 1;
    rec.track.lastPlayed = now;
    rec.album.plays = num(rec.album.plays) + 1;
    rec.album.lastPlayed = now;
    for (const a of rec.artists) {
      a.plays = num(a.plays) + 1;
      a.lastPlayed = now;
    }

    addDaily(state.daily, dk, "plays", 1);
    addMonthly(state.monthly, mk, "plays", 1);
    state.hourly[hour] = num(state.hourly[hour]) + 1;
    state.weekday[weekday] = num(state.weekday[weekday]) + 1;

    yb.plays += 1;
    addDaily(yb.daily, dk, "plays", 1);
    addMonthly(yb.monthly, mk, "plays", 1);
    yb.hourly[hour] = num(yb.hourly[hour]) + 1;
    yb.weekday[weekday] = num(yb.weekday[weekday]) + 1;
    inc(yb.tracks, meta.uri);
    inc(yb.albums, meta.albumKey);
    for (const key of meta.artistKeys) inc(yb.artists, key);

    state.recent.unshift({
      t: now,
      uri: meta.uri,
      name: meta.name,
      artist: meta.artistStr,
      album: meta.album,
      albumKey: meta.albumKey,
      cover: meta.cover,
      ms: session ? Math.round(session.listenedMs) : 0
    });
    if (state.recent.length > MAX_RECENT) state.recent.length = MAX_RECENT;

    dirty = true;
    // Persist a freshly counted play immediately instead of waiting for the
    // next periodic save window (protects against abrupt exits right after).
    lastSaveAt = 0;
  }

  function recordCompletion(meta, now) {
    const rec = ensureRecords(meta, now);
    state.totals.completions += 1;
    rec.track.completions = num(rec.track.completions) + 1;
    dirty = true;
  }

  function isCountableUri(uri) {
    return typeof uri === "string" && (uri.startsWith("spotify:track:") || uri.startsWith("spotify:local:"));
  }

  /**
   * Extract normalized track metadata from `Spicetify.Player.data.item`.
   * Supports both modern `artists`/`album` objects and legacy `metadata` keys.
   */
  function getTrackMeta() {
    let item = null;
    try {
      item = Spicetify.Player.data && Spicetify.Player.data.item;
    } catch (e) {
      item = null;
    }
    if (!item) return null;

    const md = isPlainObject(item.metadata) ? item.metadata : {};
    const uri = item.uri || md.uri || "";
    if (!isCountableUri(uri)) return null;

    const name = item.name || md.title || md.name || "Unknown track";

    let artists = [];
    if (Array.isArray(item.artists) && item.artists.length) {
      artists = item.artists
        .map((a) => ({
          uri: (a && a.uri) || "",
          name: (a && a.name) || "Unknown artist"
        }))
        .filter((a) => a.name);
    } else if (md.artist_name || md["artist_name:1"]) {
      // Legacy metadata fallback: `artist_name` ("A, B" or primary only) plus
      // optional indexed entries `artist_name:1..`, `artist_uri:1..`.
      const uriByName = new Map();
      const indexedNames = [];
      for (let i = 1; i < 8; i++) {
        const nm = md["artist_name:" + i];
        if (typeof nm !== "string" || !nm.trim()) continue;
        const clean = nm.trim();
        indexedNames.push(clean);
        if (md["artist_uri:" + i]) uriByName.set(clean.toLowerCase(), md["artist_uri:" + i]);
      }
      const parts = md.artist_name
        ? String(md.artist_name)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      if (parts.length && md.artist_uri) {
        const firstKey = parts[0].toLowerCase();
        if (!uriByName.has(firstKey)) uriByName.set(firstKey, md.artist_uri);
      }
      const lowerParts = parts.map((p) => p.toLowerCase());
      const names = parts.concat(indexedNames.filter((n) => !lowerParts.includes(n.toLowerCase())));
      const seen = new Set();
      for (const nm of names) {
        const lower = nm.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        artists.push({ uri: uriByName.get(lower) || "", name: nm });
      }
    }
    if (!artists.length) artists = [{ uri: "", name: "Unknown artist" }];
    const artistStr = artists.map((a) => a.name).join(", ");

    const album = (item.album && item.album.name) || md.album_title || md.album || "Unknown album";
    const albumUri = (item.album && item.album.uri) || md.album_uri || "";
    const albumArtist = md.album_artist_name || artistStr;

    let cover =
      md.image_large_url ||
      md.image_xlarge_url ||
      md.image_url ||
      (item.album && item.album.images && item.album.images[0] && item.album.images[0].url) ||
      (Array.isArray(item.images) && item.images[0] && item.images[0].url) ||
      md.image_small_url ||
      "";

    let durationMs = 0;
    if (item.duration && typeof item.duration === "object") {
      durationMs = Number(item.duration.milliseconds) || 0;
    } else if (typeof item.duration === "number") {
      durationMs = item.duration;
    }
    if (!durationMs) durationMs = Number(md.duration) || 0;
    if (!durationMs) {
      try {
        durationMs = Number(Spicetify.Player.getDuration()) || 0;
      } catch (e) {
        /* ignore */
      }
    }

    const albumKey = albumUri || "album:" + artistStr + ":" + album;
    const artistKeys = artists.map((a) => a.uri || "artist:" + a.name);

    return {
      uri,
      name,
      artists,
      artistStr,
      album,
      albumUri,
      albumKey,
      albumArtist,
      artistKeys,
      cover,
      durationMs
    };
  }

  function saveIfDirty(now, force) {
    if (!dirty) return;
    if (!force && now - lastSaveAt < SAVE_INTERVAL_MS) return;
    state.updatedAt = now;
    writeRaw(JSON.stringify(state));
    lastSaveAt = now;
    dirty = false;
    dispatch(EVT_UPDATED);
  }

  function tick() {
    const now = Date.now();

    const meta = getTrackMeta();
    if (!meta) {
      // Ads, podcasts, nothing playing, etc. End any active session.
      if (session) {
        finalizeSession();
        saveIfDirty(now, true);
      }
      return;
    }

    let progress = 0;
    let playing = false;
    try {
      progress = Number(Spicetify.Player.getProgress()) || 0;
      playing = typeof Spicetify.Player.isPlaying === "function" ? !!Spicetify.Player.isPlaying() : false;
    } catch (e) {
      return;
    }

    if (!session || session.uri !== meta.uri) {
      // New track (also fires after ads / silence).
      finalizeSession();
      startSession(meta, progress, now);
      saveIfDirty(now, true);
      return;
    }

    // Same track: refresh metadata reference (cover/name may resolve late).
    session.meta = meta;

    const prevProgress = session.lastProgress;
    const prevAt = session.lastTickAt;
    const delta = progress - prevProgress;
    const wall = Math.max(0, now - prevAt);
    session.lastProgress = progress;
    session.lastTickAt = now;

    // Paused/buffering: never count elapsed time as listening.
    if (!playing) return;

    if (delta < -1000) {
      // Seeked backwards, or a repeat-one loop restarted the track.
      if (session.counted) {
        finalizeSession();
        startSession(meta, progress, now);
        saveIfDirty(now, true);
      }
      return;
    }

    if (delta <= 0) return;

    // Large forward jump = seek; do not count skipped time as listening.
    if (delta > wall * 1.6 + 800) return;

    // Real listening elapsed.
    session.listenedMs += delta;
    addListenedMs(meta, delta, now);

    const threshold = thresholdFor(meta);
    if (!session.counted && session.listenedMs >= threshold) {
      session.counted = true;
      recordPlay(meta, now);
    }

    if (!session.completionCounted && meta.durationMs > 0 && session.listenedMs >= meta.durationMs * 0.9) {
      session.completionCounted = true;
      recordCompletion(meta, now);
    }

    saveIfDirty(now, false);
  }

  // -------------------------------------------------------------------------
  // Extension wiring
  // -------------------------------------------------------------------------

  // Reset in-memory state when the custom app modifies storage (reset/import).
  W.addEventListener &&
    W.addEventListener(EVT_RELOAD, () => {
      const raw = readRaw();
      try {
        state = raw ? normalizeState(JSON.parse(raw)) : freshState();
      } catch (e) {
        state = freshState();
      }
      dirty = false;
      lastSaveAt = 0;
      if (session) {
        session.listenedMs = 0;
        session.counted = false;
        session.completionCounted = false;
      }
    });

  // Flush pending time when Spotify closes / hides.
  W.addEventListener &&
    W.addEventListener("beforeunload", () => saveIfDirty(Date.now(), true));
  W.addEventListener &&
    W.addEventListener("pagehide", () => saveIfDirty(Date.now(), true));

  try {
    Spicetify.Player.addEventListener("songchange", () => tick());
    Spicetify.Player.addEventListener("onplaypause", () => {
      const now = Date.now();
      if (session) {
        // Keep progress tracking in sync across pause/resume.
        try {
          session.lastProgress = Number(Spicetify.Player.getProgress()) || session.lastProgress;
        } catch (e) {
          /* ignore */
        }
        session.lastTickAt = now;
      }
      saveIfDirty(now, true);
    });
  } catch (e) {
    console.warn("[Spiceify Stats] Could not subscribe to player events:", e);
  }

  const tickTimer = setInterval(tick, TICK_MS);

  // Context menu: "how many times have I listened to this?" (plain-text snackbar message)
  function describeListenCount(uri) {
    if (typeof uri !== "string") return "No listens recorded yet.";
    if (uri.startsWith("spotify:track:")) {
      const t = state.tracks[uri];
      if (!t || !num(t.plays)) return "No counted listens for this track yet.";
      return (
        "You have listened to \"" +
        (t.name || "this track") +
        "\" " +
        num(t.plays).toLocaleString() +
        " time" +
        (num(t.plays) === 1 ? "" : "s") +
        "."
      );
    }
    if (uri.startsWith("spotify:album:")) {
      const a = state.albums[uri];
      if (!a || !num(a.plays)) return "No counted listens for this album yet.";
      return (
        "You have listened to \"" +
        (a.name || "this album") +
        "\" " +
        num(a.plays).toLocaleString() +
        " time" +
        (num(a.plays) === 1 ? "" : "s") +
        "."
      );
    }
    if (uri.startsWith("spotify:artist:")) {
      const a = state.artists[uri];
      if (!a || !num(a.plays)) return "No counted listens for this artist yet.";
      return (
        "You have listened to " +
        (a.name || "this artist") +
        " " +
        num(a.plays).toLocaleString() +
        " time" +
        (num(a.plays) === 1 ? "" : "s") +
        "."
      );
    }
    return "No listens recorded yet.";
  }

  try {
    if (Spicetify.ContextMenu && typeof Spicetify.ContextMenu.Item === "function") {
      const menuIcon =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 13.5A1.5 1.5 0 0 1 4.5 12h2A1.5 1.5 0 0 1 8 13.5v6A1.5 1.5 0 0 1 6.5 21h-2A1.5 1.5 0 0 1 3 19.5v-6zm6.5-5A1.5 1.5 0 0 1 11 7h2a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5h-2a1.5 1.5 0 0 1-1.5-1.5v-11zm6.5-5A1.5 1.5 0 0 1 17.5 2h2A1.5 1.5 0 0 1 21 3.5v16a1.5 1.5 0 0 1-1.5 1.5h-2a1.5 1.5 0 0 1-1.5-1.5v-16z"/></svg>';
      new Spicetify.ContextMenu.Item(
        "Spiceify Stats: how many times have I listened?",
        (uris) => {
          const uri = Array.isArray(uris) ? uris[0] : uris;
          const msg = describeListenCount(uri);
          if (typeof Spicetify.showNotification === "function") {
            Spicetify.showNotification(msg, false, 4000);
          } else {
            console.log("[Spiceify Stats] " + msg);
          }
        },
        (uris) => {
          const list = Array.isArray(uris) ? uris : [uris];
          return list.length === 1 && /^spotify:(track|album|artist):/.test(String(list[0]));
        },
        menuIcon
      ).register();
    }
  } catch (e) {
    console.warn("[Spiceify Stats] Could not register context menu item:", e);
  }

  // Debug / integration API used by tests and handy from DevTools.
  W.SpicetifyStats = Object.freeze({
    version: VERSION,
    storageKey: STORAGE_KEY,
    getState: () => JSON.parse(JSON.stringify(state)),
    getTodayPlays: () => {
      const entry = state.daily[dayKey(Date.now())];
      return entry ? num(entry.plays) : 0;
    },
    refresh: () => {
      const raw = readRaw();
      try {
        state = raw ? normalizeState(JSON.parse(raw)) : freshState();
      } catch (e) {
        state = freshState();
      }
      dirty = false;
    },
    stop: () => clearInterval(tickTimer)
  });

  console.log("[Spiceify Stats] Listener active (v" + VERSION + ").");
})();
