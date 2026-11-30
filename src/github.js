import { parseVersion, compareVersions, truncate } from "./util.js";

export class GitHubError extends Error {
  constructor(message, { status, code, retryAfterMs, details } = {}) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
    this.details = details;
  }
}

function rateLimitFromHeaders(headers) {
  const remaining = Number(headers.get("x-ratelimit-remaining"));
  const limit = Number(headers.get("x-ratelimit-limit"));
  const reset = Number(headers.get("x-ratelimit-reset"));
  if (!Number.isFinite(remaining)) return null;
  return {
    limit: Number.isFinite(limit) ? limit : null,
    remaining,
    resetAt: Number.isFinite(reset) ? new Date(reset * 1000).toISOString() : null,
  };
}

export function normalizeRelease(raw) {
  const parsed = parseVersion(raw.tag_name);
  if (!parsed) return null;
  return {
    tag: raw.tag_name,
    version: parsed.version,
    name: raw.name || raw.tag_name,
    url: raw.html_url || "",
    publishedAt: raw.published_at || raw.created_at || null,
    draft: Boolean(raw.draft),
    prerelease: Boolean(raw.prerelease),
    notes: truncate(raw.body || "", 4000),
    assets: Array.isArray(raw.assets)
      ? raw.assets.map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url }))
      : [],
  };
}

export class GitHubClient {
  constructor({ token, repo, apiBase = "https://api.github.com", timeoutMs = 20000, fetchImpl = fetch, logger } = {}) {
    this.token = token || "";
    this.repo = repo;
    this.apiBase = apiBase.replace(/\/+$/, "");
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl;
    this.logger = logger;
  }

  headers(extra = {}) {
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "magpie-rainyun/0.1",
      ...extra,
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  async request(pathname, { etag, query } = {}) {
    const url = new URL(`${this.apiBase}${pathname}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const headers = this.headers(etag ? { "If-None-Match": etag } : {});
    let response;
    try {
      response = await this.fetch(url, {
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new GitHubError(`GitHub 请求失败: ${error.message}`, { details: { url: url.href } });
    }

    const rateLimit = rateLimitFromHeaders(response.headers);
    if (response.status === 304) {
      return { notModified: true, rateLimit, etag: response.headers.get("etag") || etag };
    }
    if (response.status === 404) {
      throw new GitHubError(`GitHub 仓库不存在或无权访问: ${this.repo}`, { status: 404 });
    }
    if (response.status === 403 || response.status === 429) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const reset = Number(response.headers.get("x-ratelimit-reset"));
      const retryAfterMs = Number.isFinite(retryAfter)
        ? retryAfter * 1000
        : Number.isFinite(reset)
          ? Math.max(0, reset * 1000 - Date.now())
          : 60_000;
      const text = await response.text().catch(() => "");
      throw new GitHubError(
        rateLimit?.remaining === 0
          ? `GitHub API 速率限制已用尽，将在 ${Math.ceil(retryAfterMs / 1000)} 秒后恢复。请配置 GITHUB_TOKEN。`
          : `GitHub 拒绝请求 (${response.status}): ${truncate(text, 300)}`,
        { status: response.status, retryAfterMs, details: { rateLimit } },
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new GitHubError(`GitHub 请求失败 (${response.status}): ${truncate(text, 300)}`, {
        status: response.status,
      });
    }
    const payload = await response.json();
    return { payload, rateLimit, etag: response.headers.get("etag") || null };
  }

  async listReleases({ perPage = 100, page = 1, etag } = {}) {
    const result = await this.request(`/repos/${this.repo}/releases`, {
      query: { per_page: perPage, page },
      etag,
    });
    if (result.notModified) return result;
    if (!Array.isArray(result.payload)) {
      throw new GitHubError("GitHub releases 响应格式异常（预期数组）");
    }
    const releases = [];
    const seen = new Set();
    for (const raw of result.payload) {
      const release = normalizeRelease(raw);
      if (!release || release.draft) continue;
      if (seen.has(release.version)) continue;
      seen.add(release.version);
      releases.push(release);
    }
    releases.sort((a, b) => compareVersions(b.version, a.version));
    return { ...result, releases };
  }

  async backfill({ pages = 1, perPage = 100 } = {}) {
    const all = new Map();
    for (let page = 1; page <= pages; page += 1) {
      const { releases } = await this.listReleases({ perPage, page });
      for (const release of releases) all.set(release.version, release);
      if (releases.length < perPage) break;
    }
    return [...all.values()].sort((a, b) => compareVersions(b.version, a.version));
  }

  async getRateLimit() {
    const result = await this.request("/rate_limit");
    return result.payload?.resources?.core || null;
  }
}

export function latestStable(releases, { includePrerelease = false } = {}) {
  const eligible = releases.filter((r) => !r.draft && (includePrerelease || !r.prerelease));
  if (eligible.length === 0) return null;
  return eligible.reduce((best, current) =>
    !best || compareVersions(current.version, best.version) > 0 ? current : best,
  );
}
