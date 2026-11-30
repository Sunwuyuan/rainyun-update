import path from "node:path";
import { parseJson, maskSecret } from "./util.js";

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function int(value, fallback, { min = -Infinity, max = Infinity, name = "value" } = {}) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new ConfigError(`${name} 必须是整数，当前值: ${value}`);
  }
  if (n < min || n > max) {
    throw new ConfigError(`${name} 必须在 ${min}..${max} 之间，当前值: ${n}`);
  }
  return n;
}

function list(value, fallback = []) {
  if (!value) return fallback;
  return String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function baseImage(value) {
  const image = String(value || "ghcr.io/yetone/magpie").trim();
  // A template pins the tag itself; reject a user-supplied floating tag early.
  if (/:(latest|edge|stable)$/i.test(image)) {
    return image.replace(/:(latest|edge|stable)$/i, "");
  }
  return image.replace(/@sha256:[a-f0-9]+$/i, "");
}

export function loadConfig(env = process.env, cwd = process.cwd()) {
  const stateDir = path.resolve(cwd, env.STATE_DIR || "data");

  const config = {
    cwd,
    stateDir,
    stateFile: path.join(stateDir, "state.json"),
    lockFile: path.join(stateDir, ".lock"),
    dryRun: bool(env.DRY_RUN, false),

    rainyun: {
      apiKey: (env.RAINYUN_API_KEY || "").trim(),
      apiBase: (env.RAINYUN_API_BASE || "https://api.v2.rainyun.com").replace(/\/+$/, ""),
      projectId: int(env.RAINYUN_PROJECT_ID, 0, { min: 0, name: "RAINYUN_PROJECT_ID" }),
      templateId: int(env.RAINYUN_TEMPLATE_ID, 0, { min: 0, name: "RAINYUN_TEMPLATE_ID" }),
      templateName: (env.RAINYUN_TEMPLATE_NAME || "magpie").trim(),
      templateTitle: (env.RAINYUN_TEMPLATE_TITLE || "Magpie").trim(),
      templateDescription: (
        env.RAINYUN_TEMPLATE_DESC || "Magpie 模型网关的雨云版本化部署"
      ).trim(),
      templateTags: list(env.RAINYUN_TEMPLATE_TAGS, ["AI", "开发工具"]),
      templateReadme:
        env.RAINYUN_TEMPLATE_README ||
        [
          "# Magpie",
          "",
          "由 [magpie-rainyun](https://github.com/yetone/magpie) 自动同步上游版本并发布。",
          "",
          "- 镜像版本固定为上游 release 标签，不使用 `latest`。",
          "- Web 端口默认 `3430`，OpenAI 兼容代理端口默认 `3425`。",
          "- 首次安装后请在应用环境变量中查看 `MAGPIE_WEB_KEY`。",
        ].join("\n"),
      projectLink: env.RAINYUN_TEMPLATE_PROJECT_LINK || "https://github.com/yetone/magpie",
      website: env.RAINYUN_TEMPLATE_WEBSITE || "https://usemagpie.ai",
      submitToStore: bool(env.RAINYUN_SUBMIT_TO_STORE, false),
      crossVersionUpdate: bool(env.RAINYUN_CROSS_VERSION_UPDATE, true),
    },

    github: {
      token: (env.GITHUB_TOKEN || "").trim(),
      repo: (env.GITHUB_REPO || "yetone/magpie").trim(),
      apiBase: (env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, ""),
      includePrerelease: bool(env.MAGPIE_INCLUDE_PRERELEASE, false),
      backfillPages: int(env.GITHUB_BACKFILL_PAGES, 1, {
        min: 1,
        max: 20,
        name: "GITHUB_BACKFILL_PAGES",
      }),
    },

    magpie: {
      image: baseImage(env.MAGPIE_IMAGE),
      pinByDigest: bool(env.MAGPIE_PIN_BY_DIGEST, false),
      skipImageCheck: bool(env.MAGPIE_SKIP_IMAGE_CHECK, false),
      publishMode: (env.MAGPIE_PUBLISH_MODE || "latest").trim(),
      recentCount: int(env.MAGPIE_RECENT_COUNT, 3, {
        min: 1,
        max: 50,
        name: "MAGPIE_RECENT_COUNT",
      }),
      maxPublishPerRun: int(env.MAGPIE_MAX_PUBLISH_PER_RUN, 1, {
        min: 1,
        max: 100,
        name: "MAGPIE_MAX_PUBLISH_PER_RUN",
      }),
      cpu: int(env.MAGPIE_CPU, 1000, { min: 200, max: 16000, name: "MAGPIE_CPU" }),
      memory: int(env.MAGPIE_MEMORY, 1024, {
        min: 128,
        max: 32768,
        name: "MAGPIE_MEMORY",
      }),
      webPort: int(env.MAGPIE_WEB_PORT, 3430, {
        min: 1,
        max: 65535,
        name: "MAGPIE_WEB_PORT",
      }),
      proxyPort: int(env.MAGPIE_PROXY_PORT, 3425, {
        min: 1,
        max: 65535,
        name: "MAGPIE_PROXY_PORT",
      }),
      exposeProxy: bool(env.MAGPIE_EXPOSE_PROXY, true),
      serviceType: (env.MAGPIE_SERVICE_TYPE || "external").trim(),
      volumeSubPath: (env.MAGPIE_VOLUME_SUB_PATH || "magpie-config").trim(),
      resourceRequest: parseJson(env.MAGPIE_TEMPLATE_RESOURCE_REQUEST || "{}", {}),
      extraPayload: parseJson(env.MAGPIE_TEMPLATE_EXTRA_JSON || "{}", {}),
      webKey: (env.MAGPIE_WEB_KEY || "").trim(),
      webKeyFile: path.resolve(cwd, env.MAGPIE_WEB_KEY_FILE || ".magpie-web-key"),
    },

    pollIntervalSeconds: int(env.POLL_INTERVAL_SECONDS, 300, {
      min: 30,
      max: 86400,
      name: "POLL_INTERVAL_SECONDS",
    }),
    logLevel: (env.LOG_LEVEL || "info").trim(),
    logFormat: (env.LOG_FORMAT || "pretty").trim(),
    httpTimeoutMs: int(env.HTTP_TIMEOUT_MS, 30000, {
      min: 1000,
      max: 300000,
      name: "HTTP_TIMEOUT_MS",
    }),
    httpRetries: int(env.HTTP_RETRIES, 3, { min: 0, max: 10, name: "HTTP_RETRIES" }),

    webhook: {
      host: (env.WEBHOOK_HOST || "127.0.0.1").trim(),
      port: int(env.WEBHOOK_PORT, 8787, { min: 1, max: 65535, name: "WEBHOOK_PORT" }),
      secret: (env.WEBHOOK_SECRET || "").trim(),
      statusToken: (env.STATUS_TOKEN || "").trim(),
    },

    notifyWebhookUrl: (env.NOTIFY_WEBHOOK_URL || "").trim(),
  };

  validateConfig(config);
  return config;
}

export function validateConfig(config) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(config.github.repo)) {
    throw new ConfigError(`GITHUB_REPO 格式应为 owner/repo，当前值: ${config.github.repo}`);
  }
  if (!["latest", "recent", "all", "none"].includes(config.magpie.publishMode)) {
    throw new ConfigError(
      `MAGPIE_PUBLISH_MODE 只能是 latest/recent/all/none，当前值: ${config.magpie.publishMode}`,
    );
  }
  if (!["external", "internal"].includes(config.magpie.serviceType)) {
    throw new ConfigError(
      `MAGPIE_SERVICE_TYPE 只能是 external 或 internal，当前值: ${config.magpie.serviceType}`,
    );
  }
  if (config.magpie.webPort === config.magpie.proxyPort) {
    throw new ConfigError("MAGPIE_WEB_PORT 与 MAGPIE_PROXY_PORT 不能相同");
  }
  if ([...config.rainyun.templateDescription].length > 36) {
    throw new ConfigError("RAINYUN_TEMPLATE_DESC 最多 36 个字符");
  }
  if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(config.rainyun.templateName)) {
    throw new ConfigError(
      "RAINYUN_TEMPLATE_NAME 只能包含小写字母、数字和 -，长度 2..32",
    );
  }
  if (config.magpie.resourceRequest && typeof config.magpie.resourceRequest !== "object") {
    throw new ConfigError("MAGPIE_TEMPLATE_RESOURCE_REQUEST 必须是 JSON 对象");
  }
  if (config.magpie.extraPayload && typeof config.magpie.extraPayload !== "object") {
    throw new ConfigError("MAGPIE_TEMPLATE_EXTRA_JSON 必须是 JSON 对象");
  }
}

export function requireRainyun(config) {
  if (!config.rainyun.apiKey) {
    throw new ConfigError(
      "缺少 RAINYUN_API_KEY。请在 https://app.rainyun.com/account/settings/api-key 创建新版密钥（rainyun_pat_ 开头）。",
    );
  }
}

export function redactedConfig(config) {
  return {
    rainyun: {
      ...config.rainyun,
      apiKey: maskSecret(config.rainyun.apiKey),
      templateReadme: `(${config.rainyun.templateReadme.length} chars)`,
    },
    github: { ...config.github, token: maskSecret(config.github.token) },
    magpie: { ...config.magpie, webKey: maskSecret(config.magpie.webKey) },
    stateDir: config.stateDir,
    dryRun: config.dryRun,
    pollIntervalSeconds: config.pollIntervalSeconds,
    logLevel: config.logLevel,
    webhook: { ...config.webhook, secret: maskSecret(config.webhook.secret) },
    notifyWebhookUrl: config.notifyWebhookUrl ? "(已设置)" : "(未设置)",
  };
}

export function validateRainyunKeyShape(config) {
  const warnings = [];
  const key = config.rainyun.apiKey;
  if (!key) return warnings;
  if (!key.startsWith("rainyun_pat_")) {
    warnings.push(
      "RAINYUN_API_KEY 不是以 rainyun_pat_ 开头。雨云新版 API 密钥通常以该前缀开头；旧版密钥可能权限过大或已失效。",
    );
  }
  if (key.startsWith("sk-magpie-key-")) {
    warnings.push(
      "检测到 Magpie 网关密钥被填到了 RAINYUN_API_KEY。该密钥不能调用雨云 API，请换成雨云控制台创建的密钥。",
    );
  }
  return warnings;
}
