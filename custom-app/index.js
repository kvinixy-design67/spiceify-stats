/**
 * Spiceify Stats — Custom App (dashboard), entry + analytics
 * ----------------------------------------------------------
 * A Spicetify Custom App (React, no build step) that visualises the listening
 * statistics collected by `spiceify-stats.js` (extension).
 *
 * Spicetify mounts the component returned by `render()` into the main view.
 * Data is read from localStorage key `spiceify:stats:v1`.
 *
 * Files are concatenated by Spicetify in this order: index.js, UI.js, Tabs.js, App.js
 */

/* global Spicetify */

const React = Spicetify.React;
const h = React.createElement;
const { useState, useEffect, useMemo, useRef } = React;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SS_KEY = "spiceify:stats:v1";
const SS_EVT_UPDATED = "spiceify:stats-updated";
const SS_EVT_RELOAD = "spiceify:stats-reload";
const SS_APP_VERSION = "1.0.0";

const SS_MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SS_MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];
const SS_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ---------------------------------------------------------------------------
// Storage + schema (mirrors extension/spiceify-stats.js)
// ---------------------------------------------------------------------------

function ssPad2(n) {
  return n < 10 ? "0" + n : String(n);
}

function ssDayKey(timestamp) {
  const d = new Date(timestamp);
  return d.getFullYear() + "-" + ssPad2(d.getMonth() + 1) + "-" + ssPad2(d.getDate());
}

function ssMonthKey(timestamp) {
  const d = new Date(timestamp);
  return d.getFullYear() + "-" + ssPad2(d.getMonth() + 1);
}

function ssNum(v) {
  return (Number(v) || 0).toLocaleString();
}

function ssIsObj(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function ssNumVal(v) {
  const n = Number(v);
  return isFinite(n) && n > 0 ? n : 0;
}

function ssNumericArray(value, length) {
  const out = new Array(length).fill(0);
  if (Array.isArray(value)) {
    for (let i = 0; i < length; i++) out[i] = ssNumVal(value[i]);
  }
  return out;
}

function ssFreshState() {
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

function ssNormalize(raw) {
  const state = ssFreshState();
  if (!ssIsObj(raw)) return state;

  state.createdAt = ssNumVal(raw.createdAt) || state.createdAt;
  state.updatedAt = ssNumVal(raw.updatedAt);

  const totals = ssIsObj(raw.totals) ? raw.totals : {};
  state.totals = {
    plays: ssNumVal(totals.plays),
    msListened: ssNumVal(totals.msListened),
    skips: ssNumVal(totals.skips),
    completions: ssNumVal(totals.completions)
  };

  for (const key of ["tracks", "albums", "artists", "daily", "monthly"]) {
    state[key] = {};
    if (ssIsObj(raw[key])) {
      for (const [k, v] of Object.entries(raw[key])) {
        if (ssIsObj(v)) state[key][k] = v;
      }
    }
  }

  state.hourly = ssNumericArray(raw.hourly, 24);
  state.weekday = ssNumericArray(raw.weekday, 7);

  state.years = {};
  if (ssIsObj(raw.years)) {
    for (const [year, yv] of Object.entries(raw.years)) {
      if (!/^\d{4}$/.test(year) || !ssIsObj(yv)) continue;
      const clean = {
        plays: ssNumVal(yv.plays),
        ms: ssNumVal(yv.ms),
        tracks: {},
        albums: {},
        artists: {},
        daily: {},
        monthly: {},
        hourly: ssNumericArray(yv.hourly, 24),
        weekday: ssNumericArray(yv.weekday, 7)
      };
      for (const mapKey of ["tracks", "albums", "artists"]) {
        if (ssIsObj(yv[mapKey])) {
          for (const [k, v] of Object.entries(yv[mapKey])) {
            const n = ssNumVal(v);
            if (n > 0) clean[mapKey][k] = n;
          }
        }
      }
      for (const mapKey of ["daily", "monthly"]) {
        if (ssIsObj(yv[mapKey])) {
          for (const [k, v] of Object.entries(yv[mapKey])) {
            if (ssIsObj(v)) clean[mapKey][k] = { plays: ssNumVal(v.plays), ms: ssNumVal(v.ms) };
          }
        }
      }
      state.years[year] = clean;
    }
  }

  state.recent = [];
  if (Array.isArray(raw.recent)) {
    for (const ev of raw.recent) {
      if (ssIsObj(ev) && typeof ev.uri === "string" && ev.uri) {
        state.recent.push(ev);
        if (state.recent.length >= 300) break;
      }
    }
  }

  return state;
}

function ssReadRaw() {
  try {
    if (Spicetify.LocalStorage && typeof Spicetify.LocalStorage.get === "function") {
      return Spicetify.LocalStorage.get(SS_KEY);
    }
    return window.localStorage.getItem(SS_KEY);
  } catch (e) {
    return null;
  }
}

function ssWriteRaw(value) {
  try {
    if (Spicetify.LocalStorage && typeof Spicetify.LocalStorage.set === "function") {
      Spicetify.LocalStorage.set(SS_KEY, value);
    } else {
      window.localStorage.setItem(SS_KEY, value);
    }
    return true;
  } catch (e) {
    console.error("[Spiceify Stats] Could not write storage:", e);
    return false;
  }
}

function ssLoadState() {
  const raw = ssReadRaw();
  if (!raw) return ssFreshState();
  try {
    return ssNormalize(JSON.parse(raw));
  } catch (e) {
    return ssFreshState();
  }
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function ssFmtMs(ms) {
  const v = Number(ms) || 0;
  if (v < 1000) return "0s";
  if (v < 60000) return Math.round(v / 1000) + "s";
  const totalMin = Math.round(v / 60000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours < 1) return totalMin + "m";
  return hours.toLocaleString() + "h" + (mins ? " " + mins + "m" : "");
}

function ssFmtDate(ts) {
  if (!ts) return "—";
  try {
    return new Date(ts).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  } catch (e) {
    return "—";
  }
}

function ssFmtRelative(ts) {
  if (!ts) return "—";
  const diff = Date.now() - Number(ts);
  if (diff < 0) return "just now";
  if (diff < 60000) return "just now";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return mins + "m ago";
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + "h ago";
  const days = Math.floor(hours / 24);
  if (days < 30) return days + "d ago";
  return ssFmtDate(ts);
}

function ssDayKeyLabel(key) {
  const parts = String(key).split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !isFinite(n))) return String(key);
  try {
    return new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString(undefined, {
      year: "numeric", month: "short", day: "numeric"
    });
  } catch (e) {
    return String(key);
  }
}

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

function ssDayNumber(key) {
  const parts = String(key).split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !isFinite(n))) return NaN;
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86400000);
}

function ssComputeStreaks(daily) {
  const nums = Array.from(
    new Set(
      Object.keys(daily || {})
        .filter((k) => (Number(daily[k] && daily[k].plays) || 0) > 0)
        .map(ssDayNumber)
        .filter((n) => isFinite(n))
    )
  ).sort((a, b) => a - b);

  if (!nums.length) return { current: 0, longest: 0 };

  let longest = 1;
  let run = 1;
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] === nums[i - 1] + 1) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }

  const set = new Set(nums);
  const now = new Date();
  const todayNum = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000);
  let anchor = null;
  if (set.has(todayNum)) anchor = todayNum;
  else if (set.has(todayNum - 1)) anchor = todayNum - 1;

  let current = 0;
  if (anchor !== null) {
    while (set.has(anchor)) {
      current += 1;
      anchor -= 1;
    }
  }

  return { current, longest };
}

function ssMonthlySeries(monthly, year, isYear) {
  const map = monthly || {};
  if (isYear && year) {
    const out = [];
    for (let m = 1; m <= 12; m++) {
      const key = year + "-" + ssPad2(m);
      const entry = map[key] || {};
      out.push({
        key,
        label: SS_MONTHS_SHORT[m - 1],
        full: SS_MONTHS_LONG[m - 1] + " " + year,
        count: Number(entry.plays) || 0,
        ms: Number(entry.ms) || 0
      });
    }
    return out;
  }
  const keys = Object.keys(map)
    .filter((k) => /^\d{4}-\d{2}$/.test(k))
    .sort()
    .slice(-12);
  return keys.map((key) => {
    const [yy, mm] = key.split("-");
    const entry = map[key] || {};
    return {
      key,
      label: SS_MONTHS_SHORT[Number(mm) - 1] + " ’" + yy.slice(2),
      full: SS_MONTHS_LONG[Number(mm) - 1] + " " + yy,
      count: Number(entry.plays) || 0,
      ms: Number(entry.ms) || 0
    };
  });
}

/**
 * Build the view-model for the dashboard. `year` is either "all" or "YYYY".
 * Year-scoped rankings come from `state.years[year]`; metadata from the
 * all-time track/album/artist records.
 */
function ssComputeView(state, year) {
  const isYear = year !== "all" && !!(state.years && state.years[year]);
  const y = isYear ? state.years[year] : null;

  const daily = (isYear ? y.daily : state.daily) || {};
  const monthly = (isYear ? y.monthly : state.monthly) || {};
  const hourly = ((isYear ? y.hourly : state.hourly) || []).map((v) => Number(v) || 0);
  const weekday = ((isYear ? y.weekday : state.weekday) || []).map((v) => Number(v) || 0);
  const plays = Number(isYear ? y.plays : state.totals && state.totals.plays) || 0;
  const ms = Number(isYear ? y.ms : state.totals && state.totals.msListened) || 0;

  const trackItems = [];
  const albumItems = [];
  const artistItems = [];

  function pushTrack(uri, count, meta) {
    const m = meta || {};
    trackItems.push({
      key: uri,
      uri: /^spotify:(track|local):/.test(uri) ? uri : "",
      name: m.name || "Unknown track",
      artist: m.artist || "Unknown artist",
      album: m.album || "Unknown album",
      albumKey: m.albumKey || "",
      count: Number(count) || 0,
      ms: isYear ? null : Number(m.ms) || 0,
      cover: m.cover || "",
      firstPlayed: Number(m.firstPlayed) || 0,
      lastPlayed: Number(m.lastPlayed) || 0
    });
  }

  function pushAlbum(key, count, meta) {
    const m = meta || {};
    albumItems.push({
      key,
      uri: /^spotify:album:/.test(key) ? key : "",
      name: m.name || "Unknown album",
      artist: m.artist || "Unknown artist",
      count: Number(count) || 0,
      ms: isYear ? null : Number(m.ms) || 0,
      cover: m.cover || "",
      firstPlayed: Number(m.firstPlayed) || 0,
      lastPlayed: Number(m.lastPlayed) || 0
    });
  }

  function pushArtist(key, count, meta) {
    const m = meta || {};
    artistItems.push({
      key,
      uri: /^spotify:artist:/.test(key) ? key : "",
      name: m.name || "Unknown artist",
      count: Number(count) || 0,
      ms: isYear ? null : Number(m.ms) || 0,
      cover: m.cover || "",
      firstPlayed: Number(m.firstPlayed) || 0,
      lastPlayed: Number(m.lastPlayed) || 0
    });
  }

  if (isYear) {
    for (const [uri, count] of Object.entries(y.tracks || {})) {
      const c = Number(count) || 0;
      if (c > 0) pushTrack(uri, c, state.tracks[uri]);
    }
    for (const [key, count] of Object.entries(y.albums || {})) {
      const c = Number(count) || 0;
      if (c > 0) pushAlbum(key, c, state.albums[key]);
    }
    for (const [key, count] of Object.entries(y.artists || {})) {
      const c = Number(count) || 0;
      if (c > 0) pushArtist(key, c, state.artists[key]);
    }
  } else {
    for (const [uri, meta] of Object.entries(state.tracks || {})) {
      const c = Number(meta && meta.plays) || 0;
      if (c > 0) pushTrack(uri, c, meta);
    }
    for (const [key, meta] of Object.entries(state.albums || {})) {
      const c = Number(meta && meta.plays) || 0;
      if (c > 0) pushAlbum(key, c, meta);
    }
    for (const [key, meta] of Object.entries(state.artists || {})) {
      const c = Number(meta && meta.plays) || 0;
      if (c > 0) pushArtist(key, c, meta);
    }
  }

  const byCount = (a, b) => b.count - a.count || b.lastPlayed - a.lastPlayed;
  trackItems.sort(byCount);
  albumItems.sort(byCount);
  artistItems.sort(byCount);

  const playDays = Object.keys(daily)
    .filter((k) => (Number(daily[k] && daily[k].plays) || 0) > 0)
    .sort();
  const activeDays = playDays.length;

  let bestDay = null;
  for (const k of playDays) {
    const c = Number(daily[k].plays) || 0;
    if (!bestDay || c > bestDay.count) {
      bestDay = { key: k, count: c, ms: Number(daily[k].ms) || 0, label: ssDayKeyLabel(k) };
    }
  }

  const streaks = ssComputeStreaks(daily);
  const monthlySeries = ssMonthlySeries(monthly, isYear ? year : null, isYear);

  const recent = (Array.isArray(state.recent) ? state.recent : [])
    .filter((e) => {
      if (!e) return false;
      if (!isYear) return true;
      const ts = Number(e.t);
      return isFinite(ts) && new Date(ts).getFullYear() === Number(year);
    })
    .slice(0, 10)
    .map((e) => ({
      t: Number(e.t) || 0,
      uri: e.uri || "",
      name: e.name || "Unknown track",
      artist: e.artist || "",
      album: e.album || "",
      albumKey: e.albumKey || "",
      cover: e.cover || ""
    }));

  return {
    isYear,
    year: isYear ? year : "all",
    plays,
    ms,
    daily,
    monthly,
    hourly,
    weekday,
    uniqueSongs: trackItems.length,
    uniqueAlbums: albumItems.length,
    uniqueArtists: artistItems.length,
    activeDays,
    bestDay,
    currentStreak: streaks.current,
    longestStreak: streaks.longest,
    avgPerActiveDay: activeDays ? plays / activeDays : 0,
    topTracks: trackItems.slice(0, 5),
    topAlbums: albumItems.slice(0, 5),
    topArtists: artistItems.slice(0, 5),
    allTracks: trackItems,
    allAlbums: albumItems,
    allArtists: artistItems,
    monthlySeries,
    recent,
    firstDayLabel: playDays.length ? ssDayKeyLabel(playDays[0]) : null
  };
}

function ssPersonality(view) {
  const plays = view.plays;
  if (!plays) {
    return {
      emoji: "🎧",
      title: "Ready to listen",
      blurb: "Press play in Spotify and your stats will start writing themselves."
    };
  }

  const hourly = view.hourly || [];
  const sumRange = (from, to) => {
    let s = 0;
    for (let i = from; i <= to; i++) s += Number(hourly[i]) || 0;
    return s;
  };
  const total = sumRange(0, 23) || 1;
  const nightShare = (sumRange(21, 23) + sumRange(0, 4)) / total;
  const morningShare = sumRange(5, 8) / total;
  const topTrack = view.topTracks && view.topTracks[0];
  const topAlbum = view.topAlbums && view.topAlbums[0];
  const topTrackShare = topTrack ? topTrack.count / plays : 0;
  const topAlbumShare = topAlbum ? topAlbum.count / plays : 0;
  const exploration = view.uniqueSongs / plays;

  if (nightShare >= 0.35) {
    return {
      emoji: "🦉",
      title: "Night Owl",
      blurb: Math.round(nightShare * 100) + "% of your listens happen between 9pm and 5am. The city sleeps, you shuffle."
    };
  }
  if (morningShare >= 0.35) {
    return {
      emoji: "🌅",
      title: "Early Bird",
      blurb: Math.round(morningShare * 100) + "% of your listens happen between 5am and 9am. First coffee, then bangers."
    };
  }
  if (topTrack && topTrackShare >= 0.08 && topTrack.count >= 5) {
    return {
      emoji: "🔁",
      title: "Repeat Offender",
      blurb: "\"" + topTrack.name + "\" alone accounts for " + Math.round(topTrackShare * 100) + "% of your plays. On repeat, and proud of it."
    };
  }
  if (topAlbum && topAlbumShare >= 0.22 && topAlbum.count >= 5) {
    return {
      emoji: "💿",
      title: "Album Devotee",
      blurb: "You keep coming back to \"" + topAlbum.name + "\" — " + Math.round(topAlbumShare * 100) + "% of all your plays live on that record."
    };
  }
  if (exploration >= 0.65 && plays >= 10) {
    return {
      emoji: "🧭",
      title: "Explorer",
      blurb: Math.round(exploration * 100) + "% of your plays are different songs. You rarely press repeat."
    };
  }
  return {
    emoji: "🎧",
    title: "Balanced Listener",
    blurb: "A bit of everything: comfort favourites, new discoveries and a healthy rotation."
  };
}

function ssWrappedText(view, yearLabel, personality) {
  const lines = [];
  lines.push("🎧 My Spiceify Stats — " + yearLabel);
  lines.push("Personality: " + personality.emoji + " " + personality.title);
  lines.push("");
  lines.push("▶ " + ssNum(view.plays) + " counted plays • " + ssFmtMs(view.ms) + " listened");
  lines.push(
    "▶ " + ssNum(view.uniqueSongs) + " songs • " + ssNum(view.uniqueAlbums) + " albums • " +
    ssNum(view.uniqueArtists) + " artists"
  );
  if (view.topTracks[0]) {
    lines.push("▶ Top song: \"" + view.topTracks[0].name + "\" — " + view.topTracks[0].artist + " (" + view.topTracks[0].count + " plays)");
  }
  if (view.topAlbums[0]) {
    lines.push("▶ Top album: \"" + view.topAlbums[0].name + "\" — " + view.topAlbums[0].artist + " (" + view.topAlbums[0].count + " plays)");
  }
  if (view.topArtists[0]) {
    lines.push("▶ Top artist: " + view.topArtists[0].name + " (" + view.topArtists[0].count + " plays)");
  }
  if (view.bestDay) {
    lines.push("▶ Best day: " + view.bestDay.count + " plays on " + view.bestDay.label);
  }
  lines.push(
    "▶ Longest streak: " + view.longestStreak + " day" + (view.longestStreak === 1 ? "" : "s") +
    " • Current streak: " + view.currentStreak
  );
  lines.push("");
  lines.push("#SpiceifyStats");
  return lines.join("\n");
}

function ssLegacyCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return !!ok;
  } catch (e) {
    return false;
  }
}

function ssCopyText(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).then(
        () => true,
        () => ssLegacyCopy(text)
      );
    }
  } catch (e) {
    /* fall through */
  }
  return Promise.resolve(ssLegacyCopy(text));
}
