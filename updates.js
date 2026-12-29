'use strict';
// Release checks never receive URLs, digests or filesystem paths from the UI.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const CURRENT = fs.readFileSync(path.join(__dirname, 'version.txt'), 'utf8').trim();
const API = 'https://api.github.com/repos/brodie10/Tandem/releases/latest';
const RELEASES = 'https://github.com/brodie10/Tandem/releases';
const CDN = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const INTERVAL = 12 * 60 * 60 * 1000;
const MAX_BYTES = 128 * 1024 * 1024;
const invalid = (message, code = 400) => Object.assign(new Error(message), { code });
const verify = () => invalid('GitHub returned an unexpected release. Check the releases page.', 502);

function versionNumber(version) {
  if (!/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version)) throw verify();
  const parts = version.split('.').map(Number);
  if (parts.some(n => n > 65534)) throw verify();
  return parts.reduce((total, n) => total * 65536 + n, 0);
}

function parseRelease(info) {
  if (!info || info.draft !== false || info.prerelease !== false ||
      typeof info.tag_name !== 'string' || !info.tag_name.startsWith('v')) throw verify();
  const version = info.tag_name.slice(1);
  if (versionNumber(version) <= versionNumber(CURRENT)) return null;
  const matches = Array.isArray(info.assets) ? info.assets.filter(a => a?.name === 'Tandem.exe') : [];
  const url = RELEASES + '/download/' + info.tag_name + '/Tandem.exe';
  const asset = matches[0];
  if (matches.length !== 1 || asset.state !== 'uploaded' || asset.browser_download_url !== url ||
      typeof asset.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_BYTES) throw verify();
  return { version, url, digest: asset.digest.slice(7), size: asset.size };
}

// The API must respond directly. Only an asset download can follow GitHub's
// redirect to its binary storage, never to an arbitrary site or local server.
async function request(fetchImpl, url, signal, maximum, consume) {
  const metadata = url === API;
  const headers = { 'User-Agent': 'Tandem-updater', Accept: metadata ? 'application/vnd.github+json' : 'application/octet-stream' };
  for (let i = 0; i <= 3; i++) {
    signal.throwIfAborted();
    const res = await fetchImpl(url, { signal, redirect: 'manual', headers });
    if (!metadata && [301, 302, 303, 307, 308].includes(res.status)) {
      await res.body?.cancel();
      const location = new URL(res.headers.get('location'));
      if (location.protocol !== 'https:' || location.port || location.username || location.password ||
          !CDN.has(location.hostname)) throw verify();
      url = location.href;
      continue;
    }
    if (res.status !== 200 || !res.body || Number(res.headers.get('content-length')) > maximum) {
      await res.body?.cancel();
      throw invalid('GitHub could not provide the update. Try again later.', 502);
    }
    let length = 0;
    for await (const chunk of res.body) {
      signal.throwIfAborted();
      length += chunk.byteLength;
      if (length > maximum) throw verify();
      consume(chunk, length);
    }
    signal.throwIfAborted();
    return length;
  }
  throw verify();
}

function createUpdater({ dataDir, emit = () => {}, portable = false, fetchImpl = fetch, stageDir = __dirname }) {
  const settings = path.join(dataDir, 'updates.json');
  // The portable launcher extracts these modules to a fresh private directory
  // per launch. Only a verified download can create the install marker.
  const target = path.join(stageDir, 'Tandem-update.exe');
  const marker = path.join(stageDir, 'Tandem-update.ready');
  let enabled = true, autoInstall = false;
  try {
    const saved = JSON.parse(fs.readFileSync(settings, 'utf8'));
    enabled = saved?.enabled === true;
    autoInstall = enabled && portable && saved.autoInstall === true;
  } catch (e) { enabled = e.code === 'ENOENT'; }
  let state = { current: CURRENT, latest: '', status: 'idle', enabled, autoInstall, portable,
    url: RELEASES + '/latest', size: 0, received: 0, checkedAt: 0, error: '' };
  let job = null, timer = null, release = null, automaticReady = false, closed = false;
  function patch(fields) {
    state = { ...state, ...fields };
    if (!closed) emit({ type: 'updates', updates: state });
    return state;
  }
  function fail(error, fallback) {
    return patch({ status: 'error', received: 0, error: error.code === 502 ? error.message : fallback });
  }
  async function check(automatic = false) {
    if (closed || job || state.status === 'ready' || (automatic && !state.enabled)) return state;
    const task = job = { controller: new AbortController(), automatic };
    patch({ status: 'checking', error: '' });
    try {
      const chunks = [];
      const signal = AbortSignal.any([task.controller.signal, AbortSignal.timeout(15000)]);
      await request(fetchImpl, API, signal, 1024 * 1024, chunk => chunks.push(chunk));
      if (job !== task) return state;
      release = parseRelease(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      patch({ status: release ? 'available' : 'current', checkedAt: Date.now(), latest: release?.version || '',
        url: RELEASES + (release ? '/tag/v' + release.version : '/latest'), size: release?.size || 0, received: 0 });
    } catch (error) {
      if (job === task) fail(error, 'Could not check for updates. Check your connection and try again.');
      return state;
    } finally {
      if (job === task) job = null;
    }
    if (release && state.autoInstall) return download({ version: release.version }, true);
    return state;
  }
  async function download({ version }, automatic = false) {
    if (!portable) throw invalid('Use the releases page to update a source checkout.');
    if (closed || job || !release || state.status !== 'available' || version !== release.version)
      throw invalid('Check for updates again before downloading.', 409);
    const task = job = { controller: new AbortController(), automatic };
    const temp = path.join(stageDir, randomUUID() + '.part');
    const asset = release;
    patch({ status: 'downloading', received: 0, error: '' });
    let fd, last = 0;
    try {
      fd = fs.openSync(temp, 'wx');
      const hash = createHash('sha256');
      const signal = AbortSignal.any([task.controller.signal, AbortSignal.timeout(180000)]);
      const total = await request(fetchImpl, asset.url, signal, asset.size, (chunk, received) => {
        fs.writeFileSync(fd, chunk);
        hash.update(chunk);
        if (Date.now() - last > 200) { last = Date.now(); patch({ received }); }
      });
      if (job !== task) return state;
      if (total !== asset.size || hash.digest('hex') !== asset.digest)
        throw invalid('The download failed its size or SHA-256 check. No update was installed.', 502);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(temp, target);
      fs.writeFileSync(marker, asset.version + '\n' + asset.digest, { flag: 'wx' });
      automaticReady = automatic;
      return patch({ status: 'ready', received: total });
    } catch (error) {
      if (job === task) fail(error, 'Download failed. Check your connection and disk space, then try again.');
      return state;
    } finally {
      if (job === task) job = null;
      if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ }
      try { fs.unlinkSync(temp); } catch { /* launcher cleans up residual files */ }
    }
  }
  function setAuto({ enabled = state.enabled, autoInstall = state.autoInstall }) {
    if (typeof enabled !== 'boolean' || typeof autoInstall !== 'boolean' || (autoInstall && !portable))
      throw invalid('Invalid update preferences.');
    autoInstall = enabled && autoInstall;
    if (!autoInstall && automaticReady) {
      fs.unlinkSync(marker);
      automaticReady = false;
      patch({ status: 'available', received: 0 });
      try { fs.unlinkSync(target); } catch { /* the marker is already gone */ }
    }
    const temp = settings + '.' + randomUUID();
    try {
      fs.writeFileSync(temp, JSON.stringify({ enabled, autoInstall }), { flag: 'wx' });
      fs.renameSync(temp, settings);
    } finally { try { fs.unlinkSync(temp); } catch { /* already renamed */ } }
    if (job?.automatic && (!enabled || (state.status === 'downloading' && !autoInstall))) {
      job.controller.abort();
      job = null;
      patch({ status: release ? 'available' : 'idle', received: 0 });
    }
    const previous = state;
    patch({ enabled, autoInstall });
    if (enabled && !previous.enabled) void check(true);
    else if (autoInstall && !previous.autoInstall && state.status === 'available') void download({ version: release.version }, true);
    return state;
  }
  return {
    get state() { return state; },
    check: () => check(false), setAuto, download: input => download(input, false),
    start() {
      if (closed || timer) return;
      timer = setInterval(() => { void check(true); }, INTERVAL);
      timer.unref();
      void check(true);
    },
    close() {
      closed = true;
      clearInterval(timer);
      job?.controller.abort();
      job = null;
    }
  };
}

module.exports = { createUpdater };
