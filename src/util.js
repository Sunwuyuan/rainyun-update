/**
 * Formatting / filesystem / semver helpers. No third-party dependencies.
 */
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseJson(text, fallback = undefined) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

export async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    if (error instanceof SyntaxError) {
      throw new Error(`JSON 文件格式损坏: ${file}: ${error.message}`);
    }
    throw error;
  }
}

/**
 * Atomic JSON write: write to a temp file in the same directory, fsync, rename.
 * Avoids a truncated state file if the process dies mid-write.
 */
export async function writeJsonAtomic(file, value, { mode = 0o600 } = {}) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const handle = await fs.open(tmp, "w", mode);
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, file);
  try {
    await fs.chmod(file, mode);
  } catch {
    /* best effort on platforms without chmod */
  }
}

export async function writeFileAtomic(file, text, { mode = 0o644 } = {}) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const handle = await fs.open(tmp, "w", mode);
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, file);
  try {
    await fs.chmod(file, mode);
  } catch {
    /* ignore */
  }
}

export function randomHex(bytes = 16) {
  return crypto.randomBytes(bytes).toString("hex");
}

export function maskSecret(value, keep = 4) {
  if (!value) return "(未设置)";
  const s = String(value);
  if (s.length <= keep * 2) return "***";
  return `${s.slice(0, keep)}…${s.slice(-keep)}`;
}

export function parseVersion(tag) {
  if (typeof tag !== "string") return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(tag.trim());
  if (!match) return null;
  return {
    raw: tag.trim(),
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    version: `${match[1]}.${match[2]}.${match[3]}`,
  };
}

export function compareVersions(a, b) {
  const pa = typeof a === "string" ? parseVersion(a) : a;
  const pb = typeof b === "string" ? parseVersion(b) : b;
  if (!pa || !pb) return 0;
  return pa.major - pb.major || pa.minor - pb.minor || pa.patch - pb.patch;
}

export function sortVersionsDesc(versions) {
  return [...versions].sort((a, b) => compareVersions(b, a));
}

export function isStableVersion(tag) {
  return parseVersion(tag) !== null;
}

/** Keep only the last N entries of a map, newest first by a sortable field. */
export function pruneMap(map, limit, getKey = (v) => v) {
  const entries = Object.entries(map);
  if (entries.length <= limit) return map;
  const kept = entries
    .sort(([, a], [, b]) => String(getKey(b)).localeCompare(String(getKey(a))))
    .slice(0, limit);
  return Object.fromEntries(kept);
}

export function truncate(text, max = 80) {
  if (!text) return "";
  const single = String(text).replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

export function deepMerge(base, extra) {
  if (extra === null || extra === undefined) return base;
  if (Array.isArray(base) || Array.isArray(extra)) return extra;
  if (typeof base !== "object" || typeof extra !== "object") return extra;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    out[key] = key in out ? deepMerge(out[key], value) : value;
  }
  return out;
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return "?";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = n;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function isoNow() {
  return new Date().toISOString();
}
