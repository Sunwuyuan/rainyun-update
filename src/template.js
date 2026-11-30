import fs from "node:fs/promises";
import { deepMerge, randomHex, writeFileAtomic } from "./util.js";

export const MAGPIE_WEB_KEY_ENV = "MAGPIE_WEB_KEY";

export function imageReference(config, version, digest = null) {
  const base = config.magpie.image;
  if (config.magpie.pinByDigest && digest) return `${base}@${digest}`;
  return `${base}:${version}`;
}

export function buildTemplatePayload(config) {
  return {
    name: config.rainyun.templateName,
    title: config.rainyun.templateTitle,
    description: config.rainyun.templateDescription,
    readme: config.rainyun.templateReadme,
    tags: config.rainyun.templateTags,
    project_link: config.rainyun.projectLink,
    website: config.rainyun.website,
    cross_version_update: config.rainyun.crossVersionUpdate,
    disable_update: false,
  };
}

export function buildReleasePayload(config, { version, image, digest = null }) {
  const { webPort, proxyPort, exposeProxy, serviceType, volumeSubPath } = config.magpie;
  const ref = image || imageReference(config, version, digest);

  const services = [
    {
      name: "web",
      label: "Web 控制台",
      type: serviceType,
      protocol: "tcp",
      internal_port: String(webPort),
      external_port: String(webPort),
    },
  ];
  if (exposeProxy) {
    services.push({
      name: "proxy",
      label: "OpenAI 兼容代理",
      type: serviceType,
      protocol: "tcp",
      internal_port: String(proxyPort),
      external_port: String(proxyPort),
    });
  }

  const container = {
    name: "magpie",
    image: ref,
    command: ["web"],
    args: ["--addr", `0.0.0.0:${webPort}`, "--no-open"],
    services,
    volume_mounts: [
      {
        name: "config",
        mount_content_type: "dir",
        sub_path: volumeSubPath,
        mount_path: "/config",
      },
    ],
  };
  if (config.magpie.resourceRequest && Object.keys(config.magpie.resourceRequest).length > 0) {
    container.resource_request = config.magpie.resourceRequest;
  }

  const payload = {
    version: String(version).replace(/^v/, ""),
    container_templates: [container],
    options: [
      {
        env_key: MAGPIE_WEB_KEY_ENV,
        label: "Web 访问密钥",
        type: "password",
        required: true,
        random: true,
        rule: "paramComplexity",
      },
    ],
  };
  return deepMerge(payload, config.magpie.extraPayload || {});
}

export function buildInstallPayload({ config, release, webKey, cpu, memory, projectId }) {
  const containers = release?.container_templates || release?.containerTemplates || [];
  if (!Array.isArray(containers) || containers.length === 0) {
    throw new Error("模板版本响应中没有 container_templates，无法生成安装参数");
  }
  const container = containers[0];
  const containerId = container.id ?? container.container_id;
  if (!containerId) {
    throw new Error("模板版本响应中的容器缺少 id，无法安装");
  }

  const serviceList = container.services || [];
  const services = {};
  for (const service of serviceList) {
    const external = Number(service.external_port);
    if (Number.isFinite(external) && external > 0) services[service.name] = external;
  }

  const setting = {
    container_id: containerId,
    cpu_limit: cpu ?? config.magpie.cpu,
    memory_limit: memory ?? config.magpie.memory,
    service_type: config.magpie.serviceType,
  };
  if (config.magpie.serviceType === "external" && Object.keys(services).length > 0) {
    setting.services = services;
  }

  const payload = {
    appstore_release_id: release.id,
    project_id: projectId ?? config.rainyun.projectId,
    container_settings: [setting],
    options: { [MAGPIE_WEB_KEY_ENV]: webKey },
  };
  if (!payload.project_id) throw new Error("缺少项目 ID（--project 或 RAINYUN_PROJECT_ID）");
  if (!payload.options[MAGPIE_WEB_KEY_ENV]) {
    throw new Error("安装需要 MAGPIE_WEB_KEY，请传入 --web-key 或允许自动生成");
  }
  return payload;
}

export function generateWebKey() {
  return `mg_${randomHex(24)}`;
}

export async function resolveWebKey(config, { create = true } = {}) {
  if (config.magpie.webKey) return { key: config.magpie.webKey, source: "env" };
  try {
    const existing = (await fs.readFile(config.magpie.webKeyFile, "utf8")).trim();
    if (existing) return { key: existing, source: "file" };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!create) return { key: null, source: "none" };
  const key = generateWebKey();
  await writeFileAtomic(config.magpie.webKeyFile, `${key}\n`, { mode: 0o600 });
  return { key, source: "generated" };
}

export function planSummary(payload) {
  const container = payload.container_templates?.[0] || {};
  return {
    version: payload.version,
    image: container.image,
    services:
      container.services?.map((s) => `${s.name}:${s.internal_port}->${s.external_port}`) || [],
    volume: container.volume_mounts?.[0]
      ? `${container.volume_mounts[0].sub_path}:${container.volume_mounts[0].mount_path}`
      : "(无)",
    options: payload.options?.map((o) => o.env_key) || [],
  };
}
