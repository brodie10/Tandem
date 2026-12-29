'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createUpdater } = require('../updates.js');

const api = 'https://api.github.com/repos/brodie10/Tandem/releases/latest';
const base = 'https://github.com/brodie10/Tandem/releases/download/';
const current = fs.readFileSync(path.join(__dirname, '..', 'version.txt'), 'utf8').trim();
const next = current.split('.').map((n, i) => Number(n) + (i === 2 ? 10 : 0)).join('.');
const assetUrl = base + 'v' + next + '/Tandem.exe';
const contents = Buffer.from('synthetic release asset');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const asset = (data = contents) => ({
  name: 'Tandem.exe', state: 'uploaded', browser_download_url: assetUrl, size: data.length, digest: 'sha256:' + sha(data)
});
const release = (data = contents) => ({ tag_name: 'v' + next, draft: false, prerelease: false, assets: [asset(data)] });

function fixture(t) {
  const temp = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(temp, 'tandem-updater-'));
  assert.equal(path.dirname(dir), temp);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const calls = [], events = [];
  function make({ info = release(), body = contents, fetchImpl, portable = true } = {}) {
    const u = createUpdater({ dataDir: dir, stageDir: dir, portable, emit: event => events.push(event),
      fetchImpl(url, options) {
        calls.push(url);
        assert.equal(options.redirect, 'manual');
        if (fetchImpl) return fetchImpl(url, options);
        if (url === api) return Response.json(info);
        assert.equal(url, assetUrl);
        return new Response(body);
      }
    });
    t.after(() => u.close());
    return u;
  }
  return { dir, make, calls, events, marker: path.join(dir, 'Tandem-update.ready'), binary: path.join(dir, 'Tandem-update.exe') };
}

test('stable release check, trusted asset redirect and verified staged update', async t => {
  const { make, calls, events, marker, binary } = fixture(t);
  const cdn = 'https://release-assets.githubusercontent.com/some-id';
  const u = make({ fetchImpl(url) {
    if (url === api) return Response.json(release());
    if (url === assetUrl) return Response.redirect(cdn);
    assert.equal(url, cdn);
    return new Response(contents);
  } });
  assert.equal(u.state.enabled, true);
  assert.equal(u.state.autoInstall, false);
  u.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(u.state.status, 'available');
  assert.deepEqual(calls, [api]);
  await assert.rejects(u.download({ version: '100.0.0' }), /Check for updates/);
  const state = await u.download({ version: u.state.latest, url: 'https://example.com' });
  assert.equal(state.status, 'ready');
  assert.deepEqual(calls, [api, assetUrl, cdn]);
  assert.equal(state.received, contents.length);
  assert.deepEqual(fs.readFileSync(binary), contents);
  assert.equal(fs.readFileSync(marker, 'utf8'), next + '\n' + sha(contents));
  assert.deepEqual(events.at(-1), { type: 'updates', updates: state });
  u.close();
  assert.ok(fs.existsSync(marker), 'Launcher needs the marker on normal exit');
});

test('source can check but never install, and check opt-out persists', async t => {
  const { make, calls, marker } = fixture(t);
  make().setAuto({ enabled: false });
  const u = make({ portable: false });
  u.start();
  assert.equal(u.state.enabled, false);
  assert.deepEqual(calls, []);
  assert.equal((await u.check()).status, 'available');
  assert.throws(() => u.setAuto({ enabled: true, autoInstall: true }), /Invalid/);
  await assert.rejects(u.download({ version: next }), /source checkout/);
  assert.deepEqual(calls, [api]);
  assert.ok(!fs.existsSync(marker));
});

test('auto-install requires opt-in and turning it off unstages automatic updates', async t => {
  const { make, calls, marker, binary } = fixture(t);
  make().setAuto({ autoInstall: true });
  const u = make();
  assert.equal((await u.check()).status, 'ready');
  assert.deepEqual(calls, [api, assetUrl]);
  assert.ok(fs.existsSync(marker));
  u.setAuto({ autoInstall: false });
  assert.equal(u.state.status, 'available');
  assert.ok(!fs.existsSync(marker));
  assert.ok(!fs.existsSync(binary));
  await u.download({ version: next });
  u.setAuto({ enabled: false });
  assert.ok(fs.existsSync(marker), 'a deliberate installation remains queued');
});

test('turning automatic updates off cancels the in-progress automatic request', async t => {
  const { make, marker } = fixture(t);
  let signal;
  const u = make({ fetchImpl(url, options) {
    if (url === api) return Response.json(release());
    signal = options.signal;
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  } });
  u.setAuto({ autoInstall: true });
  const pending = u.check();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(u.state.status, 'downloading');
  u.setAuto({ enabled: false });
  await pending;
  assert.ok(signal.aborted);
  assert.equal(u.state.status, 'available');
  assert.ok(!fs.existsSync(marker));
});

test('rejects prereleases, anonymous URLs, wrong asset digests and oversized downloads', async t => {
  const { make, marker, binary } = fixture(t);
  for (const info of [
    { ...release(), tag_name: 'v2.0.0-beta' }, { ...release(), draft: true }, { ...release(), prerelease: true },
    { ...release(), assets: [{ ...asset(), digest: undefined }] },
    { ...release(), assets: [{ ...asset(), browser_download_url: 'https://example.com/Tandem.exe' }] },
    { ...release(), assets: [{ ...asset(), size: 1024 ** 3 }] }
  ]) assert.equal((await make({ info }).check()).status, 'error');
  for (const tag_name of ['v' + current, 'v0.0.0'])
    assert.equal((await make({ info: { ...release(), tag_name } }).check()).status, 'current');
  for (const body of [Buffer.alloc(contents.length), contents.subarray(1), Buffer.alloc(contents.length + 1)]) {
    const u = make({ body });
    await u.check();
    assert.equal((await u.download({ version: next })).status, 'error');
    assert.ok(!fs.existsSync(marker));
    assert.ok(!fs.existsSync(binary));
  }
});

test('asset redirects never follow unexpected destinations', async t => {
  const { make, calls, marker } = fixture(t);
  for (const url of ['https://example.com/update', 'http://release-assets.githubusercontent.com/x',
    'https://localhost/', 'https://release-assets.githubusercontent.com:8443/path']) {
    const u = make({ fetchImpl: input => input === api ? Response.json(release()) : Response.redirect(url) });
    await u.check();
    assert.equal((await u.download({ version: next })).status, 'error');
    assert.ok(!calls.includes(url));
    assert.ok(!fs.existsSync(marker));
  }
});

// A disposable test harness calls the same replacement code as the launcher.
// Both versions are generated locally. No installed Tandem executable is used.
test('Windows launcher rechecks the hash, atomically swaps the running image and keeps a backup',
  { skip: process.platform !== 'win32' }, async t => {
    const { dir, make, marker, binary } = fixture(t);
    const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const launcher = fs.readFileSync(path.join(__dirname, '..', 'packaging', 'Launcher.cs'), 'utf8');
    assert.ok(launcher.includes('AssemblyVersion("' + current + '.0")'));
    const harness = '\nclass Harness { static int Main() { try { Launcher.InstallUpdate(Environment.CurrentDirectory); return 0; } catch (InvalidDataException) { return 7; } } }';
    const run = (exe, args) => execFileSync(exe, args, { cwd: dir, windowsHide: true, timeout: 30000 });
    function compile(version) {
      const folder = path.join(dir, version);
      fs.mkdirSync(folder);
      const cs = path.join(folder, 'Harness.cs');
      const exe = path.join(folder, 'Tandem.exe');
      fs.writeFileSync(cs, launcher.replace('"' + current + '.0"', '"' + version + '.0"') + harness);
      run(csc, ['/nologo', '/main:Harness', '/reference:System.Windows.Forms.dll', '/out:' + exe, cs]);
      return exe;
    }
    const installed = compile(current);
    const before = fs.readFileSync(installed);
    const after = fs.readFileSync(compile(next));
    const u = make({ info: release(after), body: after });
    await u.check();
    assert.equal((await u.download({ version: next })).status, 'ready');
    assert.ok(fs.existsSync(marker));
    fs.appendFileSync(binary, 'damaged');
    assert.throws(() => run(installed, []), err => err.status === 7);
    assert.deepEqual(fs.readFileSync(installed), before);
    fs.writeFileSync(binary, after);
    run(installed, []);
    assert.deepEqual(fs.readFileSync(installed), after);
    assert.deepEqual(fs.readFileSync(installed + '.v' + current + '.bak'), before);
  });
