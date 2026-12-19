const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const PLAYWRIGHT_VERSION = '1.56.1';

function dataDir() {
  if (process.env.XHS_SKILL_HOME) return path.resolve(process.env.XHS_SKILL_HOME);
  let base;
  if (process.platform === 'win32') base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  else if (process.platform === 'darwin') base = path.join(os.homedir(), 'Library', 'Application Support');
  else base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  // 沿用 XhsSearch 目录，本机已有登录态可直接复用。
  return path.join(base, 'XhsSearch');
}

function profileDir() { return path.join(dataDir(), 'Browser'); }
function runtimeDir() { return path.join(dataDir(), 'runtime'); }
function runsDir() { return path.join(dataDir(), 'runs'); }
function historyFile() { return path.join(dataDir(), 'history.json'); }
function lockFile() { return path.join(dataDir(), 'engine.lock'); }

function installPlaywright(dir) {
  fs.mkdirSync(dir, {recursive:true});
  const pkg = path.join(dir, 'package.json');
  if (!fs.existsSync(pkg)) {
    fs.writeFileSync(pkg, JSON.stringify({name:'ired-search-runtime', private:true, dependencies:{'playwright-core':PLAYWRIGHT_VERSION}}, null, 2));
  }
  process.stderr.write(`[xhs] 首次运行：正在安装 playwright-core@${PLAYWRIGHT_VERSION}（需要联网，约十几秒）…\n`);
  const args = ['install', '--no-audit', '--no-fund', '--omit=dev', '--loglevel=error'];
  const result = spawnSync('npm', args, {
    cwd:dir, stdio:['ignore', 'ignore', 'inherit'], shell:process.platform === 'win32', timeout:180000
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `npm 退出码 ${result.status}`;
    throw Error(`依赖安装失败（${reason}）。需要 Node.js 18+、npm 与首次联网，也可在 ${dir} 手动执行 npm install。`);
  }
  if (!fs.existsSync(path.join(dir, 'node_modules', 'playwright-core', 'package.json'))) {
    throw Error(`依赖安装后仍未找到 playwright-core，请在 ${dir} 手动执行 npm install。`);
  }
}

let cached = null;

function loadPlaywright() {
  if (cached) return cached;
  const paths = [__dirname, path.join(__dirname, '..'), process.cwd()];
  if (process.env.XHS_PLAYWRIGHT_PATH) paths.unshift(process.env.XHS_PLAYWRIGHT_PATH);
  try {
    cached = require(require.resolve('playwright-core', {paths}));
    return cached;
  } catch {}
  const runtime = runtimeDir();
  const target = path.join(runtime, 'node_modules', 'playwright-core');
  try {
    cached = require(target);
    return cached;
  } catch {}
  installPlaywright(runtime);
  try {
    cached = require(target);
    return cached;
  } catch (error) {
    throw Error(`无法加载 playwright-core：${error.message}`);
  }
}

function findBrowserExecutables() {
  const found = [];
  const exists = file => { try { return fs.existsSync(file); } catch { return false; } };
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) {
      if (exists(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))) found.push('chrome');
      if (exists(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))) found.push('msedge');
    }
  } else if (process.platform === 'darwin') {
    if (exists('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')) found.push('chrome');
    if (exists('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')) found.push('msedge');
    if (exists('/Applications/Chromium.app/Contents/MacOS/Chromium')) found.push('chromium');
  } else {
    const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
    const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
    for (const name of names) {
      for (const dir of dirs) {
        if (exists(path.join(dir, name))) { found.push(name === 'microsoft-edge' ? 'msedge' : 'chrome'); break; }
      }
    }
  }
  return [...new Set(found)];
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

function readLock() {
  try { return JSON.parse(fs.readFileSync(lockFile(), 'utf8')); } catch { return null; }
}

function acquireLock(owner) {
  fs.mkdirSync(dataDir(), {recursive:true});
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(lockFile(), 'wx');
      fs.writeFileSync(fd, JSON.stringify({pid:process.pid, owner, startedAt:new Date().toISOString()}));
      fs.closeSync(fd);
      return () => {
        try {
          if (JSON.parse(fs.readFileSync(lockFile(), 'utf8')).pid === process.pid) fs.unlinkSync(lockFile());
        } catch {}
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const info = readLock();
      if (info?.pid && pidAlive(info.pid)) {
        const busy = Error(`已有抓取任务正在运行（PID ${info.pid}${info.owner ? '，' + info.owner : ''}）。请等它结束后再试，不要并发运行。`);
        busy.code = 'BUSY';
        throw busy;
      }
      try { fs.unlinkSync(lockFile()); } catch {}
    }
  }
  const busy = Error('无法获取抓取锁，请稍后重试。');
  busy.code = 'BUSY';
  throw busy;
}

module.exports = {
  PLAYWRIGHT_VERSION, dataDir, profileDir, runtimeDir, runsDir, historyFile, lockFile,
  loadPlaywright, findBrowserExecutables, acquireLock, readLock, pidAlive
};
