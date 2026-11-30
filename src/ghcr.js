import { truncate } from "./util.js";

export class GhcrError extends Error {
  constructor(message, { status, retryAfterMs, details } = {}) {
    super(message);
    this.name = "GhcrError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.details = details;
  }
}

const MANIFEST_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

export function parseImage(image) {
  const clean = String(image).replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const firstSlash = clean.indexOf("/");
  const firstPart = firstSlash === -1 ? "" : clean.slice(0, firstSlash);
  const hasRegistry = firstSlash !== -1 && (firstPart.includes(".") || firstPart.includes(":") || firstPart === "localhost");
  let registry = hasRegistry ? firstPart : "docker.io";
  let repository = hasRegistry ? clean.slice(firstSlash + 1) : clean;
  if (registry === "index.docker.io" || registry === "registry-1.docker.io" || registry === "docker.io") {
    registry = "registry-1.docker.io";
    if (!repository.includes("/")) repository = `library/${repository}`;
  }
  if (!repository) throw new GhcrError(`无效镜像地址: ${image}`);
  return { registry, repository };
}

export class RegistryClient {
  constructor({ fetchImpl = fetch, timeoutMs = 20000, logger } = {}) {
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.logger = logger;
    this.tokens = new Map();
  }

  async fetchToken(registry, repository) {
    const cacheKey = `${registry}/${repository}`;
    const cached = this.tokens.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.token;

    const url =
      registry === "ghcr.io"
        ? `https://ghcr.io/token?service=ghcr.io&scope=repository:${encodeURIComponent(repository)}:pull`
        : registry === "registry-1.docker.io"
          ? `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${encodeURIComponent(repository)}:pull`
          : null;
    if (!url) return null;

    let response;
    try {
      response = await this.fetch(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      throw new GhcrError(`获取镜像仓库 token 失败: ${error.message}`);
    }
    if (!response.ok) {
      throw new GhcrError(`获取镜像仓库 token 失败 (${response.status})`, { status: response.status });
    }
    const payload = await response.json();
    const token = payload.token || payload.access_token;
    if (!token) throw new GhcrError("镜像仓库 token 响应缺少 token 字段");
    const ttl = Number(payload.expires_in) || 300;
    this.tokens.set(cacheKey, { token, expiresAt: Date.now() + Math.max(30, ttl - 30) * 1000 });
    return token;
  }

  /**
   * Resolve a tag (or digest) to its manifest digest without downloading layers.
   * Returns { exists:false } for a missing tag instead of throwing, because a
   * release can be published to GitHub before its container image is ready.
   */
  async resolve(image, reference) {
    const { registry, repository } = parseImage(image);
    const ref = reference || "latest";
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(ref) && !ref.startsWith("sha256:")) {
      throw new GhcrError(`无效镜像标签: ${ref}`);
    }

    let token = await this.fetchToken(registry, repository);
    const url = `https://${registry}/v2/${repository}/manifests/${encodeURIComponent(ref)}`;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response;
      try {
        response = await this.fetch(url, {
          method: "HEAD",
          headers: {
            Accept: MANIFEST_ACCEPT,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            "User-Agent": "magpie-rainyun/0.1",
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        throw new GhcrError(`查询镜像 ${image}:${ref} 失败: ${error.message}`);
      }

      if (response.status === 404) return { exists: false, image, reference: ref };
      if (response.status === 401 && attempt === 0) {
        this.tokens.delete(`${registry}/${repository}`);
        token = await this.fetchToken(registry, repository);
        continue;
      }
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get("retry-after"));
        throw new GhcrError(`镜像仓库限流，稍后重试`, {
          status: 429,
          retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : 60_000,
        });
      }
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new GhcrError(
          `查询镜像失败 (${response.status}): ${truncate(text, 200)}`,
          { status: response.status },
        );
      }
      return {
        exists: true,
        image,
        reference: ref,
        digest: response.headers.get("docker-content-digest") || null,
        mediaType: response.headers.get("content-type") || null,
      };
    }
    throw new GhcrError(`查询镜像 ${image}:${ref} 认证失败`, { status: 401 });
  }
}
