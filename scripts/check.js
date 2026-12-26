#!/usr/bin/env node
/**
 * Spiceify Stats — repository sanity checks (zero dependencies).
 *
 *  - validates JSON files
 *  - syntax-checks every JS file with `node --check`
 *  - validates the custom app manifest (required keys, subfiles exist)
 *  - validates the Marketplace listing manifest (root manifest.json) and
 *    that its preview / readme / main files exist
 *  - syntax-checks the concatenated custom app bundle exactly as Spicetify
 *    builds it (index.js + manifest subfiles in order), including that a
 *    top-level `function render()` exists
 *  - cross-checks that every `ss-*` CSS class used by the app exists in
 *    custom-app/style.css (catches typos), and that style.css braces balance
 */

"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
let failed = false;

function ok(msg) {
  console.log("  ok    " + msg);
}
function fail(msg) {
  failed = true;
  console.error("  FAIL  " + msg);
}
function warn(msg) {
  console.warn("  warn  " + msg);
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function checkJson(rel) {
  try {
    return JSON.parse(read(rel));
  } catch (e) {
    fail(rel + ": invalid JSON — " + e.message);
    return null;
  }
}

function checkSyntax(rel) {
  const file = path.join(ROOT, rel);
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    ok(rel + " parses");
  } catch (e) {
    fail(rel + " has a syntax error:\n" + String(e.stderr || e.message));
  }
}

console.log("\n[1/6] JSON files");
for (const rel of ["package.json", "custom-app/manifest.json", "manifest.json"]) {
  const parsed = checkJson(rel);
  if (parsed) ok(rel + " is valid JSON");
}

console.log("\n[2/6] Source files");
const jsFiles = [
  "extension/spiceify-stats.js",
  "custom-app/index.js",
  "custom-app/UI.js",
  "custom-app/Tabs.js",
  "custom-app/App.js",
  "scripts/check.js"
];
for (const dir of ["test"]) {
  const full = path.join(ROOT, dir);
  if (fs.existsSync(full)) {
    for (const f of fs.readdirSync(full).filter((f) => f.endsWith(".js")).sort()) {
      jsFiles.push(dir + "/" + f);
    }
  }
}
for (const rel of jsFiles) checkSyntax(rel);

console.log("\n[3/6] Custom app manifest (Spicetify runtime)");
const manifest = checkJson("custom-app/manifest.json");
if (manifest) {
  for (const key of ["name", "icon", "active-icon"]) {
    if (typeof manifest[key] === "string" && manifest[key].trim()) ok("manifest." + key + " present");
    else fail("manifest." + key + " is missing or empty");
  }
  for (const key of ["icon", "active-icon"]) {
    const svg = String(manifest[key] || "");
    if (svg.trim().startsWith("<svg") && svg.includes("currentColor")) ok("manifest." + key + " is an inline SVG using currentColor");
    else fail("manifest." + key + " should be an inline <svg> using currentColor");
  }
  const subfiles = Array.isArray(manifest.subfiles) ? manifest.subfiles : [];
  if (subfiles.length) ok("manifest.subfiles lists " + subfiles.length + " file(s)");
  else fail("manifest.subfiles is missing or empty");
  for (const sub of subfiles) {
    if (!fs.existsSync(path.join(ROOT, "custom-app", sub))) fail("manifest subfile missing: custom-app/" + sub);
    else ok("subfile exists: custom-app/" + sub);
  }
}

console.log("\n[4/6] Marketplace listing (root manifest.json)");
const listing = checkJson("manifest.json");
if (listing) {
  const entries = Array.isArray(listing) ? listing : [listing];
  const appEntries = entries.filter((e) => e && !e.main && !e.usercss);
  const extEntries = entries.filter((e) => e && typeof e.main === "string" && e.main.trim());
  if (entries.length) ok("manifest.json lists " + entries.length + " entry(ies)");
  else fail("manifest.json is empty");
  if (appEntries.length) ok("Apps tab entry: " + appEntries.map((e) => e.name).join(", "));
  else fail("no custom app entry (Marketplace treats an entry without `main`/`usercss` as a custom app)");
  if (extEntries.length) ok("Extensions tab entry: " + extEntries.map((e) => e.name).join(", "));

  for (const [i, e] of entries.entries()) {
    const label = "manifest.json[" + i + "]" + (e && e.name ? " (" + e.name + ")" : "");
    if (!e || typeof e !== "object") {
      fail(label + " is not an object");
      continue;
    }
    if (typeof e.name === "string" && e.name.trim()) ok(label + " name present");
    else fail(label + " name is missing or empty");
    if (typeof e.description === "string" && e.description.trim()) ok(label + " description present");
    else fail(label + " description is missing or empty");

    for (const key of ["preview", "readme"]) {
      const v = e[key];
      if (typeof v !== "string" || !v.trim()) {
        fail(label + " " + key + " is missing");
        continue;
      }
      if (/^https?:\/\//.test(v)) {
        ok(label + " " + key + " -> " + v);
        continue;
      }
      const p = path.join(ROOT, v);
      if (!fs.existsSync(p)) {
        fail(label + " " + key + " file not found: " + v);
        continue;
      }
      ok(label + " " + key + " exists: " + v);
      if (key === "preview" && v.toLowerCase().endsWith(".png")) {
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        if (fs.readFileSync(p).subarray(0, 8).equals(png)) ok(label + " preview is a valid PNG");
        else fail(label + " preview is not a valid PNG: " + v);
      }
    }

    if (typeof e.main === "string" && e.main.trim()) {
      if (/^https?:\/\//.test(e.main)) ok(label + " main -> " + e.main);
      else if (!fs.existsSync(path.join(ROOT, e.main))) fail(label + " main file not found: " + e.main);
      else ok(label + " main exists: " + e.main);
    }
    if (e.tags !== undefined) {
      if (Array.isArray(e.tags) && e.tags.every((t) => typeof t === "string" && t.trim())) ok(label + " tags: " + e.tags.join(", "));
      else fail(label + " tags should be an array of non-empty strings");
    }
    if (e.authors !== undefined) {
      const good =
        Array.isArray(e.authors) &&
        e.authors.every((a) => a && typeof a.name === "string" && a.name.trim() && typeof a.url === "string" && /^https?:\/\//.test(a.url));
      if (good) ok(label + " authors: " + e.authors.map((a) => a.name).join(", "));
      else fail(label + " authors should be [{ name, url }] with http(s) URLs");
    }
  }
}

console.log("\n[5/6] Concatenated custom app bundle (as Spicetify builds it)");
try {
  const indexFile = path.join(ROOT, "custom-app", "index.js");
  if (!fs.existsSync(indexFile)) throw new Error("custom-app/index.js is missing");
  let bundle = fs.readFileSync(indexFile, "utf8");
  for (const sub of (manifest && manifest.subfiles) || []) {
    const p = path.join(ROOT, "custom-app", sub);
    if (!fs.existsSync(p)) throw new Error("manifest subfile missing: " + sub);
    bundle += "\n" + fs.readFileSync(p, "utf8");
  }
  const wrapperCheck =
    "((e)=>{const t=e.rspackChunk||[];e.rspackChunk=t;t.push([[\"spicetify-routes-spiceify-stats\"],{\"spicetify-routes-spiceify-stats\":(e,t,n)=>{" +
    "\"use strict\";n.r(t),n.d(t,{default:()=>render});\n" +
    bundle +
    "\n}}]);})(globalThis);";
  const tmp = path.join(os.tmpdir(), "spiceify-stats-bundle-check.js");
  fs.writeFileSync(tmp, wrapperCheck);
  try {
    execFileSync(process.execPath, ["--check", tmp], { stdio: "pipe" });
    ok("bundle (index.js + " + ((manifest && manifest.subfiles) || []).length + " subfiles) parses inside Spicetify's webpack wrapper");
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch (e) {
      /* ignore */
    }
  }
  if (/\bfunction\s+render\s*\(/.test(bundle)) ok("bundle defines a top-level function render()");
  else fail("bundle has no top-level `function render()` — Spicetify maps default => render");
} catch (e) {
  fail(e.message);
}

console.log("\n[6/6] CSS cross-check");
try {
  const css = read("custom-app/style.css");
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const opens = (cssNoComments.match(/\{/g) || []).length;
  const closes = (cssNoComments.match(/\}/g) || []).length;
  if (opens === closes) ok("style.css braces balance (" + opens + " blocks)");
  else fail("style.css braces do not balance: " + opens + " { vs " + closes + " }");

  const cssClasses = new Set();
  for (const m of cssNoComments.matchAll(/\.(ss-[a-z0-9]+(?:-[a-z0-9]+)*)/g)) cssClasses.add(m[1]);

  const jsText = ["index.js", "UI.js", "Tabs.js", "App.js"]
    .map((f) => read("custom-app/" + f))
    .join("\n");
  // strip comments + variable identifiers (camelCase) are not matched by ss- pattern
  const used = new Set();
  for (const m of jsText.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\bss-[a-z0-9]+(?:-[a-z0-9]+)*\b/g)) used.add(m[0]);

  const missing = [...used].filter((c) => !cssClasses.has(c)).sort();
  if (missing.length) fail("classes used in JS but missing from style.css: " + missing.join(", "));
  else ok("all " + used.size + " ss-* classes used by the app are defined in style.css");

  const unused = [...cssClasses].filter((c) => !used.has(c)).sort();
  if (unused.length) warn("classes in style.css not found in JS (may be intentional): " + unused.join(", "));
} catch (e) {
  fail("CSS check: " + e.message);
}

console.log("");
if (failed) {
  console.error("✗ check failed");
  process.exit(1);
}
console.log("✓ all checks passed");
