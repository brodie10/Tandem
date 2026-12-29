'use strict';
// Run from a Windows x64 checkout with "node packaging/build.js".
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const build = path.join(root, 'build');
const dist = path.join(root, 'dist');
const compiler = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const assets = ['name.txt', 'version.txt', 'window.html', 'server.js', 'engines.js', 'files.js',
  'agents.js', 'updates.js', 'providers.js', 'cloud.js',
  'accounts.js', 'account-gemini.js', 'account-grok.js', 'account-deepseek.js', 'account-deepseek-plugin.mjs',
  'workspace.js', 'workspace.css', 'dashboard.js', 'dashboard.css',
  'teams.js', 'team-ui.js', 'provider-ui.js', 'onboarding.js', 'onboarding.css', 'demo.js', 'shell.css',
  'plain.js', 'projects.js', 'refs.js', 'sprites.js', 'LICENSE'];

async function nodeLicense() {
  const name = 'node-' + process.version + '-LICENSE.txt';
  const cache = path.join(build, name);
  const local = path.join(path.dirname(process.execPath), 'LICENSE');
  let data;
  if (fs.existsSync(cache)) data = fs.readFileSync(cache);
  else if (fs.existsSync(local)) data = fs.readFileSync(local);
  else {
    const url = 'https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE';
    console.log('Fetching the Node.js license for ' + process.version);
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error('Could not retrieve ' + url + '. Put the matching LICENSE at ' + cache);
    data = Buffer.from(await res.arrayBuffer());
  }
  const text = data.toString('utf8').replaceAll('\r\n', '\n');
  if (!text.includes('Node.js is licensed') || !text.includes('Node.js contributors') || text.length < 50000)
    throw new Error('Missing or incomplete Node.js license in ' + name);
  if (process.version === 'v26.15.1' && sha256(text) !== '1566d3e45ef9276ddbf693d9eb7e4fa60d25261c13f9feebb800158294d88cc8')
    throw new Error('The Node.js 26.15.1 license does not match the upstream version.');
  fs.writeFileSync(cache, text);
  return text;
}

// Reuse the app's existing 32px PNG favicon as the Windows program icon.
function writeIcon(file) {
  const html = fs.readFileSync(path.join(root, 'window.html'), 'utf8');
  const png = Buffer.from(html.match(/href="data:image\/png;base64,([^"]+)"/)[1], 'base64');
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header[6] = png.readUInt32BE(16);
  header[7] = png.readUInt32BE(20);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  fs.writeFileSync(file, Buffer.concat([header, png]));
}

async function main() {
  const version = fs.readFileSync(path.join(root, 'version.txt'), 'utf8').trim();
  if (!/^\d+\.\d+\.\d+$/.test(version) || !fs.readFileSync(path.join(__dirname, 'Launcher.cs'), 'utf8').includes('AssemblyVersion("' + version + '.0")'))
    throw new Error('The launcher assembly version and version.txt must match for automatic updates.');
  if (process.platform !== 'win32' || process.arch !== 'x64' || !fs.existsSync(compiler))
    throw new Error('Build with x64 Node.js on Windows with .NET Framework 4.8.');
  fs.mkdirSync(build, { recursive: true });
  fs.mkdirSync(dist, { recursive: true });
  const license = await nodeLicense();
  const stage = fs.mkdtempSync(path.join(build, 'package-'));
  const run = (exe, args) => execFileSync(exe, args, { cwd: stage, stdio: 'inherit', windowsHide: true, timeout: 90000 });
  try {
    const options = ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/win32icon:Tandem.ico',
      '/reference:System.Windows.Forms.dll', '/out:Tandem.exe'];
    function embed(name, data) {
      fs.writeFileSync(path.join(stage, name + '.gz'), gzipSync(data));
      options.push('/resource:' + name + '.gz,' + name);
    }
    writeIcon(path.join(stage, 'Tandem.ico'));
    for (const name of assets) embed(name, fs.readFileSync(path.join(root, name)));
    embed('self-test.js', fs.readFileSync(path.join(__dirname, 'self-test.js')));
    embed('NODE-LICENSE.txt', license);
    console.log('Bundling Windows x64 Node.js ' + process.version);
    embed('node.exe', fs.readFileSync(process.execPath));
    run(compiler, [...options, path.join(__dirname, 'Launcher.cs')]);
    const exe = path.join(stage, 'Tandem.exe');
    console.log('Running the packaged server self-test...');
    run(exe, ['--self-test']);
    const hash = sha256(fs.readFileSync(exe));
    fs.copyFileSync(exe, path.join(dist, 'Tandem.exe'));
    fs.writeFileSync(path.join(dist, 'Tandem.exe.sha256'), hash + '  Tandem.exe\n');
    console.log('Built dist/Tandem.exe\nSHA-256 ' + hash);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
