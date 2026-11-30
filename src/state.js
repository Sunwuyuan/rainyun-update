import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureDir, isoNow, readJson, writeJsonAtomic } from "./util.js";

export function defaultState() {
  return {
    schema: 1,
    createdAt: isoNow(),
    updatedAt: isoNow(),
    github: {
      etag: null,
      lastCheckedAt: null,
      lastSuccessAt: null,
      lastError: null,
      rateLimit: null,
      releases: [],
    },
    rainyun: {
      templateId: null,
      templateName: null,
      lastSyncAt: null,
      lastError: null,
    },
    published: {},
    apps: {},
    stats: {
      syncs: 0,
      releasesPublished: 0,
      lastPublishedVersion: null,
    },
  };
}

export class LockError extends Error {
  constructor(message) {
    super(message);
    this.name = "LockError";
  }
}

export class StateStore {
  constructor(file, lockFile, { staleMs = 15 * 60 * 1000 } = {}) {
    this.file = file;
    this.lockFile = lockFile;
    this.staleMs = staleMs;
  }

  async load() {
    const state = await readJson(this.file, null);
    if (!state) return defaultState();
    return mergeDefaults(defaultState(), state);
  }

  async save(state) {
    state.updatedAt = isoNow();
    await writeJsonAtomic(this.file, state, { mode: 0o600 });
  }

  /**
   * Run fn while holding an exclusive lock. The lock is released even when fn
   * throws. A crashed process leaves a lock file that is reclaimed after
   * staleMs, so the daemon can recover on its own.
   */
  async withLock(fn, { waitMs = 0 } = {}) {
    await ensureDir(path.dirname(this.lockFile));
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        await this.acquire();
        break;
      } catch (error) {
        if (!(error instanceof LockError) || Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    try {
      return await fn();
    } finally {
      await this.release();
    }
  }

  async acquire() {
    try {
      const handle = await fs.open(this.lockFile, "wx", 0o600);
      await handle.writeFile(
        JSON.stringify({ pid: process.pid, host: os.hostname(), at: isoNow() }),
        "utf8",
      );
      await handle.close();
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }

    let stale = false;
    try {
      const stat = await fs.stat(this.lockFile);
      stale = Date.now() - stat.mtimeMs > this.staleMs;
    } catch {
      stale = true;
    }
    if (stale) {
      await fs.rm(this.lockFile, { force: true });
      return this.acquire();
    }
    const owner = await readJson(this.lockFile, null);
    throw new LockError(
      `另一个进程正在运行（pid=${owner?.pid ?? "?"}，host=${owner?.host ?? "?"}）。` +
        `如确认没有进程在跑，请删除 ${this.lockFile}`,
    );
  }

  async release() {
    await fs.rm(this.lockFile, { force: true });
  }
}

function mergeDefaults(defaults, loaded) {
  const out = { ...defaults, ...loaded };
  out.github = { ...defaults.github, ...(loaded.github || {}) };
  out.rainyun = { ...defaults.rainyun, ...(loaded.rainyun || {}) };
  out.stats = { ...defaults.stats, ...(loaded.stats || {}) };
  out.published = loaded.published || {};
  out.apps = loaded.apps || {};
  return out;
}
