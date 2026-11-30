#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { RainyunClient } from '../src/rainyun.js';
import { RegistryClient } from '../src/ghcr.js';
import { readJson, writeJsonAtomic, compareVersions } from '../src/util.js';

const root = new URL('../', import.meta.url);
try { process.loadEnvFile(fileURLToPath(new URL('.env', root))); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const api = new RainyunClient({apiKey: process.env.RAINYUN_API_KEY, retries: 0});
const registry = new RegistryClient();
const image = 'ghcr.io/yetone/magpie';
const stable = /^\d+\.\d+\.\d+$/;
const template = Number(process.env.RAINYUN_TEMPLATE_ID || 8194);
if (!Number.isSafeInteger(template) || template <= 0) throw Error('模板 ID 无效');
const route = `/product/rca/appstore/${template}`;
const base = JSON.parse(await readFile(new URL('deploy/base.json', root)));
const stateFile = fileURLToPath(new URL(`data/tracker-${template}.json`, root));

async function discover(state) {
  const started = Date.now();
  const found = new Set(state.pending);
  for (let page = 1; ; page++) {
    const response = await fetch(`https://api.github.com/repos/yetone/magpie/releases?per_page=30&page=${page}`, {
      headers: process.env.GITHUB_TOKEN ? {Authorization: `Bearer ${process.env.GITHUB_TOKEN}`} : {},
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw Error(`GitHub HTTP ${response.status}`);
    const releases = await response.json();
    for (const release of releases) {
      const version = release.tag_name.replace(/^v/, '');
      if (release.draft || release.prerelease || !stable.test(version)) continue;
      if (Date.parse(release.published_at) >= state.start && !state.done.includes(version)) found.add(version);
    }
    // GitHub orders by creation time. Overlap one day to cover delayed publication.
    if (releases.length < 30 || Date.parse(releases.at(-1).created_at) < state.checked - 86400000) break;
  }
  state.pending = [...found].sort(compareVersions);
  state.checked = started;
  await writeJsonAtomic(stateFile, state);
}

async function stage(version) {
  if (!stable.test(version)) throw Error('需要完整的正式版本号');
  const manifest = await registry.resolve(image, version);
  if (!manifest.exists) return null;
  const payload = structuredClone(base);
  payload.version = version;
  payload.container_templates[0].image = `${image}:${version}`;
  const output = fileURLToPath(new URL(`releases/${version}.json`, root));
  await writeJsonAtomic(output, payload);
  return payload;
}

async function publish(payload, versions) {
  const version = payload.version;
  if (!(versions ?? []).some(item => item.version === version)) {
    await api.createTemplateRelease(template, payload);
  }
  const get = async () => (await api.getTemplateRelease(template, version)).data;
  let release = await get();
  if (release.container_templates[0]?.image !== `${image}:${version}`) throw Error(`版本 ${version} 镜像不匹配`);
  if (!release.is_public) {
    await api.request('POST', `${route}/release/public`, {query: {release_id: release.id}, body: {release_id: release.id}});
    release = await get();
  }
  if (!release.is_public) throw Error(`版本 ${version} 仍未公开`);
  if (process.env.RELEASE_FEED && template === 8197) {
    const previous = await readJson(process.env.RELEASE_FEED);
    if (!previous || release.id > previous.id) {
      await writeJsonAtomic(process.env.RELEASE_FEED, {id: release.id, version}, {mode: 0o644});
    }
  }
  console.log(`已确认公开版本 ${version}，Release ID ${release.id}`);
  return release;
}

async function main([command = 'sync', arg, target]) {
  if (command === 'versions') {
    const {versions} = await api.getTemplate(template);
    console.table((versions ?? []).filter(v => stable.test(v.version) && v.is_public).sort((a,b) => compareVersions(b.version,a.version)));
    return;
  }
  if (command === 'upgrade') {
    const {versions} = await api.getTemplate(template);
    const release = (versions ?? []).find(v => stable.test(v.version) && v.version === target && v.is_public);
    if (!/^\d+$/.test(arg || '') || !release) throw Error('用法：upgrade <应用 ID> <已公开的完整版本号>');
    await api.upgradeApp(arg, release.id);
    console.log(`升级请求已受理，应用 ${arg}，版本 ${target}`);
    return;
  }
  if (command !== 'sync') throw Error('可用命令：sync、versions、upgrade');
  const now = Date.now();
  const state = await readJson(stateFile, {start: now, checked: now, pending: [], done: []});
  // Seed a new installation with the current upstream stable release.
  if (!state.done.length && !state.pending.length) {
    const response = await fetch('https://api.github.com/repos/yetone/magpie/releases/latest', {
      headers: process.env.GITHUB_TOKEN ? {Authorization: `Bearer ${process.env.GITHUB_TOKEN}`} : {}, signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw Error(`GitHub HTTP ${response.status}`);
    const latest = await response.json();
    state.start = Date.parse(latest.published_at);
    state.pending.push(latest.tag_name.replace(/^v/, ''));
  }
  await discover(state);
  const ready = [];
  for (const version of [...state.pending]) {
    const output = fileURLToPath(new URL(`releases/${version}.json`, root));
    const payload = await readJson(output) || await stage(version);
    if (payload) ready.push(payload);
  }
  const historyFile = template === 8197 && process.env.RELEASE_FEED && path.join(path.dirname(process.env.RELEASE_FEED), 'history.json');
  const history = historyFile ? await readJson(historyFile) : null;
  const refreshHistory = historyFile && (!history || Date.now() - history.checked > 300000 || ready.length);
  if (!refreshHistory && (!ready.length || Date.now() < (state.retryAt || 0))) return;
  const {versions} = await api.getTemplate(template);
  const publicVersions = (versions ?? []).filter(v => v.is_public && stable.test(v.version));
  if (refreshHistory) await saveHistory(historyFile, history, publicVersions);
  if (Date.now() < (state.retryAt || 0)) return;
  for (const payload of ready) {
    const version = payload.version;
    try {
      const release = await publish(payload, versions);
      if (historyFile && !publicVersions.some(v => v.id === release.id)) {
        publicVersions.push({id:release.id,version});
        await saveHistory(historyFile, await readJson(historyFile), publicVersions);
      }
      state.done.push(version);
      state.pending = state.pending.filter(item => item !== version);
      await writeJsonAtomic(stateFile, state);
    } catch (error) {
      if (error.apiCode === 30093) {
        state.retryAt = Date.now() + 3600000;
        await writeJsonAtomic(stateFile, state);
      }
      throw error;
    }
  }
}

async function saveHistory(file, previous, versions) {
  const entries = [];
  for (const {id,version} of versions) {
    let entry = previous?.entries.find(item => item.version === version && item.publishedAt);
    if (!entry) {
      entry = {version, notes:[], publishedAt:null};
      try {
        const response = await fetch(`https://api.github.com/repos/yetone/magpie/releases/tags/v${version}`, {
          headers:process.env.GITHUB_TOKEN ? {Authorization:`Bearer ${process.env.GITHUB_TOKEN}`} : {}, signal:AbortSignal.timeout(5000)
        });
        if (response.ok) {
          const upstream = await response.json();
          const parts = (upstream.body || '').split('<!-- lang:zh -->');
          const changes = parts.at(-1).split(/^#{1,6}\s+(?:安装|Install)\s*$/mi)[0];
          entry.notes = changes.split('\n').filter(line => /^[-*] /.test(line)).map(line => line.slice(2).trim());
          entry.publishedAt = upstream.published_at;
        }
      } catch { /* Retry missing upstream metadata on the next refresh. */ }
    }
    entries.push({...entry,id});
  }
  entries.sort((a,b)=>compareVersions(b.version,a.version));
  await writeJsonAtomic(file,{checked:Date.now(),entries},{mode:0o644});
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
