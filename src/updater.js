// Self-updater: checks GitHub Releases of the repo in package.json → "updateRepo",
// downloads the newest "*Setup*.exe", verifies it, and installs it silently on restart/quit.
const { app, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

const pkg = require('../package.json');
const REPO = pkg.updateRepo || '001masonik/ShpakBrowser';
const API = process.env.SHPAK_UPDATE_API || 'https://api.github.com';
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;

const state = { status: 'idle', version: null, progress: 0, error: null, file: null, notes: '', checkedAt: null, url: RELEASES_PAGE };
const listeners = new Set();
const emit = () => { for (const fn of listeners) fn({ ...state }); };
const set = (patch) => { Object.assign(state, patch); emit(); };

function newer(a, b) { // is a > b (semver-ish, ignores pre-release tags)
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}

async function check({ silent = false } = {}) {
  if (['checking', 'downloading'].includes(state.status)) return { ...state };
  if (state.status === 'ready') return { ...state };
  set({ status: 'checking', error: null });
  try {
    const res = await net.fetch(`${API}/repos/${REPO}/releases/latest`, {
      headers: { 'User-Agent': 'ShpakBrowser-Updater', Accept: 'application/vnd.github+json' }
    });
    if (res.status === 404) { set({ status: 'none', checkedAt: Date.now(), error: silent ? null : 'No releases published yet' }); return { ...state }; }
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const rel = await res.json();
    const version = String(rel.tag_name || rel.name || '').replace(/^v/, '');
    const asset = (rel.assets || []).find(a => /setup.*\.exe$/i.test(a.name)) || (rel.assets || []).find(a => /\.exe$/i.test(a.name));
    if (!version || !newer(version, app.getVersion())) { set({ status: 'none', version, checkedAt: Date.now() }); return { ...state }; }
    if (process.platform !== 'win32' || !asset) {
      set({ status: 'available', version, notes: rel.body || '', url: rel.html_url || RELEASES_PAGE, checkedAt: Date.now() });
      return { ...state };
    }
    await download(asset, version, rel);
  } catch (e) {
    set({ status: 'error', error: e.message, checkedAt: Date.now() });
  }
  return { ...state };
}

async function download(asset, version, rel) {
  const dir = path.join(app.getPath('userData'), 'updates');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (!f.includes(version)) try { fs.unlinkSync(path.join(dir, f)); } catch {}
  const file = path.join(dir, asset.name.replace(/[^\w.\-]/g, '_'));
  const want = asset.digest && /^sha256:/.test(asset.digest) ? asset.digest.slice(7).toLowerCase() : null;

  // already downloaded earlier?
  if (fs.existsSync(file) && fs.statSync(file).size === asset.size && (!want || await sha256(file) === want)) {
    set({ status: 'ready', version, file, progress: 1, notes: rel.body || '', url: rel.html_url || RELEASES_PAGE });
    return;
  }

  set({ status: 'downloading', version, progress: 0, notes: rel.body || '', url: rel.html_url || RELEASES_PAGE });
  const res = await net.fetch(asset.browser_download_url, { headers: { 'User-Agent': 'ShpakBrowser-Updater' } });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  const total = asset.size || Number(res.headers.get('content-length')) || 0;
  const tmp = file + '.partial';
  const out = fs.createWriteStream(tmp);
  const hash = crypto.createHash('sha256');
  let got = 0, lastEmit = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const buf = Buffer.from(value);
    hash.update(buf); got += buf.length;
    if (!out.write(buf)) await new Promise(r => out.once('drain', r));
    if (Date.now() - lastEmit > 300) { lastEmit = Date.now(); set({ progress: total ? got / total : 0 }); }
  }
  await new Promise((r, j) => out.end(err => (err ? j(err) : r())));
  if (total && got !== total) { fs.rmSync(tmp, { force: true }); throw new Error('Download was incomplete'); }
  if (want && hash.digest('hex') !== want) { fs.rmSync(tmp, { force: true }); throw new Error('Downloaded file failed the integrity check'); }
  fs.renameSync(tmp, file);
  set({ status: 'ready', file, progress: 1 });
}

function sha256(file) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });
}

// Run the installer silently. With relaunch the installer starts the browser again when it's done.
function install({ relaunch = true } = {}) {
  if (state.status === 'available') { shell.openExternal(state.url); return false; }
  if (state.status !== 'ready' || !state.file || !fs.existsSync(state.file)) return false;
  const args = ['/S'];
  if (relaunch) args.push('--relaunch');
  try {
    const child = spawn(state.file, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch { return false; }
  state.status = 'installing';
  return true;
}

let timer = null;
function start() {
  if (!app.isPackaged) return; // don't self-update while running from source
  setTimeout(() => check({ silent: true }), 15_000);
  timer = setInterval(() => check({ silent: true }), 6 * 3600_000);
}

module.exports = { check, install, start, onChange: (fn) => listeners.add(fn), getState: () => ({ ...state }), REPO };
