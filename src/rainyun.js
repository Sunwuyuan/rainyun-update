import { sleep, truncate } from "./util.js";

export class RainyunError extends Error {
  constructor(message, { status, apiCode, retryAfterMs, details } = {}) {
    super(message);
    this.name = "RainyunError";
    this.status = status;
    this.apiCode = apiCode;
    this.retryAfterMs = retryAfterMs;
    this.details = details;
  }
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export class RainyunClient {
  constructor({
    apiKey,
    apiBase = "https://api.v2.rainyun.com",
    timeoutMs = 30000,
    retries = 3,
    fetchImpl = fetch,
    sleepImpl = sleep,
    logger,
  } = {}) {
    this.apiKey = apiKey;
    this.apiBase = apiBase.replace(/\/+$/, "");
    this.timeoutMs = timeoutMs;
    this.retries = retries;
    this.fetch = fetchImpl;
    this.sleep = sleepImpl;
    this.logger = logger;
  }

  buildUrl(pathname, query) {
    const url = new URL(`${this.apiBase}${pathname}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
    }
    return url;
  }

  async request(method, pathname, { query, body, retries = this.retries } = {}) {
    if (!this.apiKey) {
      throw new RainyunError("缺少雨云 API 密钥（RAINYUN_API_KEY）");
    }
    const url = this.buildUrl(pathname, query);
    let lastError;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const started = Date.now();
      let response;
      try {
        response = await this.fetch(url, {
          method,
          headers: {
            "X-Api-Key": this.apiKey,
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            "User-Agent": "magpie-rainyun/0.1",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        lastError = new RainyunError(`请求雨云 API 失败: ${error.message}`, {
          details: { method, path: pathname, reason: error.cause?.code || error.name },
        });
        // A network error after sending a POST may still have mutated state, so
        // only GETs are retried automatically; write retries stay manual.
        if (method !== "GET" || attempt === retries) throw lastError;
        await this.sleep(this.backoffMs(attempt));
        continue;
      }

      const text = await response.text().catch(() => "");
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }

      if (response.ok && (!payload || payload.code === undefined || [0, 200].includes(Number(payload.code)))) {
        this.logger?.debug("雨云 API", {
          method,
          path: pathname,
          status: response.status,
          ms: Date.now() - started,
        });
        return payload?.data === undefined ? payload : payload.data;
      }

      const apiCode = payload?.code;
      const message =
        payload?.message ||
        payload?.msg ||
        (text ? truncate(text, 300) : `HTTP ${response.status}`);
      lastError = new RainyunError(
        `雨云 API 错误${apiCode !== undefined ? ` (${apiCode})` : ""}: ${message}`,
        {
          status: response.status,
          apiCode,
          details: { method, path: pathname, response: payload },
        },
      );

      const retryAfterHeader = Number(response.headers.get("retry-after"));
      const retryAfterMs = Number.isFinite(retryAfterHeader) ? retryAfterHeader * 1000 : null;
      if (RETRYABLE_STATUS.has(response.status) && attempt < retries) {
        lastError.retryAfterMs = retryAfterMs;
        const waitMs = retryAfterMs ?? this.backoffMs(attempt);
        this.logger?.warn("雨云 API 暂时失败，准备重试", {
          status: response.status,
          attempt: attempt + 1,
          waitMs,
        });
        await this.sleep(waitMs);
        continue;
      }
      throw lastError;
    }
    throw lastError;
  }

  backoffMs(attempt) {
    const base = Math.min(30_000, 1000 * 2 ** attempt);
    return base + Math.floor(Math.random() * 500);
  }

  // ---- account / projects -------------------------------------------------

  getUser() {
    return this.request("GET", "/user/");
  }

  async listProjects({ perPage = 100, maxPages = 20 } = {}) {
    return this.listAll("/product/rca/project/", { perPage, maxPages });
  }

  async createProject(payload) {
    return this.request("POST", "/product/rca/project/", { body: payload });
  }

  async listRegions() {
    return this.request("GET", "/product/rca/region");
  }

  async getBalance() {
    return this.request("GET", "/product/rca/raindrop/");
  }

  // ---- apps ---------------------------------------------------------------

  async listApps(projectId, { perPage = 100, maxPages = 20 } = {}) {
    if (!projectId) throw new RainyunError("listApps 需要 projectId");
    return this.listAll("/product/rca/app/", {
      perPage,
      maxPages,
      query: { project_id: projectId, no_metrics: "true" },
    });
  }

  async installApp(payload) {
    return this.request("POST", "/product/rca/app/", { body: payload });
  }

  async upgradeApp(appId, releaseId) {
    return this.request("POST", `/product/rca/app/${encodeURIComponent(appId)}/upgrade`, {
      body: { release_id: releaseId },
    });
  }

  async patchAppOptions(appId, options) {
    return this.request("PATCH", `/product/rca/app/${encodeURIComponent(appId)}/`, {
      body: { config_scope: "options", options },
    });
  }

  restartApp(appId) {
    return this.request("POST", `/product/rca/app/${encodeURIComponent(appId)}/restart`);
  }

  startApp(appId) {
    return this.request("POST", `/product/rca/app/${encodeURIComponent(appId)}/start`);
  }

  stopApp(appId) {
    return this.request("POST", `/product/rca/app/${encodeURIComponent(appId)}/stop`);
  }

  uninstallApp(appId, { removeData = false } = {}) {
    return this.request("DELETE", `/product/rca/app/${encodeURIComponent(appId)}/`, {
      query: { remove_data: removeData ? "true" : "false" },
    });
  }

  // ---- templates ----------------------------------------------------------

  async listTemplates({ privateOnly = true, perPage = 100, maxPages = 20 } = {}) {
    return this.listAll("/product/rca/appstore/", {
      perPage,
      maxPages,
      query: { private: privateOnly ? "true" : "false" },
    });
  }

  async getTemplate(templateId) {
    return this.request("GET", `/product/rca/appstore/${encodeURIComponent(templateId)}/`);
  }

  async createTemplate(payload) {
    return this.request("POST", "/product/rca/appstore/", { body: payload });
  }

  async createTemplateRelease(templateId, payload) {
    return this.request("POST", `/product/rca/appstore/${encodeURIComponent(templateId)}/release`, {
      body: payload,
      // Creating a release twice is not harmless; avoid transparent retries.
      retries: 0,
    });
  }

  async getTemplateRelease(templateId, version) {
    return this.request("GET", `/product/rca/appstore/${encodeURIComponent(templateId)}/release`, {
      query: { version },
    });
  }

  async deleteTemplateRelease(templateId, releaseId) {
    return this.request("DELETE", `/product/rca/appstore/${encodeURIComponent(templateId)}/release`, {
      query: { release_id: releaseId },
    });
  }

  async submitTemplate(templateId) {
    return this.request("POST", `/product/rca/appstore/${encodeURIComponent(templateId)}/submit`, {
      body: {},
      retries: 0,
    });
  }

  // ---- helpers ------------------------------------------------------------

  async listAll(pathname, { perPage = 100, maxPages = 20, query = {} } = {}) {
    const records = [];
    let total = null;
    for (let page = 1; page <= maxPages; page += 1) {
      const data = await this.request("GET", pathname, {
        query: { ...query, options: { page, perPage } },
      });
      const pageRecords = extractRecords(data);
      records.push(...pageRecords);
      total = Number(data?.TotalRecords ?? data?.total ?? total);
      if (pageRecords.length < perPage) break;
      if (Number.isFinite(total) && records.length >= total) break;
    }
    return { records, total: Number.isFinite(total) ? total : records.length };
  }
}

export function extractRecords(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];
  if (Array.isArray(data.Records)) return data.Records;
  if (Array.isArray(data.records)) return data.records;
  if (Array.isArray(data.list)) return data.list;
  if (Array.isArray(data.items)) return data.items;
  if (data.data && data.data !== data) return extractRecords(data.data);
  return [];
}

/**
 * The template detail endpoint nests the template record under `data` and lists
 * versions next to it. Accept both the documented and a flatter shape.
 */
export function templateDetailParts(detail) {
  if (!detail || typeof detail !== "object") return { record: null, versions: [] };
  if (detail.data && typeof detail.data === "object" && !Array.isArray(detail.data)) {
    return {
      record: detail.data,
      versions: Array.isArray(detail.versions) ? detail.versions : detail.data.versions || [],
    };
  }
  return {
    record: detail,
    versions: Array.isArray(detail.versions) ? detail.versions : [],
  };
}

export function findVersion(versions, version) {
  const wanted = String(version).replace(/^v/, "");
  return (versions || []).find((item) => String(item.version).replace(/^v/, "") === wanted) || null;
}
