#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const runtime = require('./runtime');
const core = require('./core');

const VERSION = '1.2.0';
const MAX_HISTORY = 30;
const MAX_KEYWORDS = 10;

class CliError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

function fail(code, message) {
  throw new CliError(code, message);
}

const BOOL_FLAGS = new Set(['help', 'version', 'quiet']);
const COMMON_FLAGS = new Set(['help', 'version', 'quiet']);

function parseArgs(argv) {
  const positional = [];
  const flags = {keyword:[]};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    let name = arg.slice(2);
    let value;
    const eq = name.indexOf('=');
    if (eq !== -1) {
      value = name.slice(eq + 1);
      name = name.slice(0, eq);
    } else if (BOOL_FLAGS.has(name)) {
      value = true;
    } else {
      value = argv[++i];
      if (value === undefined) fail('INVALID_ARGUMENT', `参数 --${name} 缺少值`);
    }
    if (name === 'keyword') flags.keyword.push(value);
    else flags[name] = value;
  }
  return {positional, flags};
}

function rejectUnknown(flags, allowed) {
  const allowedSet = new Set([...COMMON_FLAGS, ...allowed]);
  for (const [key, value] of Object.entries(flags)) {
    if (key === 'keyword') {
      if (value.length && !allowedSet.has('keyword')) fail('INVALID_ARGUMENT', '未知参数 --keyword');
      continue;
    }
    if (!allowedSet.has(key)) fail('INVALID_ARGUMENT', `未知参数 --${key}`);
  }
}

function normalizeKeywords(positional, flags) {
  const raw = [];
  for (const item of positional) raw.push(...String(item).split(/[\r\n,，]+/));
  for (const item of flags.keyword || []) raw.push(String(item));
  if (flags.keywords !== undefined) raw.push(...String(flags.keywords).split(/[\r\n,，]+/));
  const list = [...new Set(raw.map(item => item.trim()).filter(Boolean))];
  if (!list.length) fail('INVALID_ARGUMENT', '请输入至少一个关键词（--keyword、--keywords 或位置参数）。');
  return {keywords:list.slice(0, MAX_KEYWORDS), truncated:list.length > MAX_KEYWORDS};
}

function cleanError(error) {
  return String(error?.message || error || '未知错误').split('\n')[0].trim();
}

function classifyError(error) {
  if (error?.code) return error.code;
  const text = cleanError(error);
  if (/已停止/.test(text)) return 'STOPPED';
  if (/需要登录|请先登录|请先完成登录|尚未登录|未登录|登录已失效|登录失效|安全验证|完成验证|验证码|captcha|页面已跳转|访问频繁|操作频繁|登录已过期|登录后查看|手机号登录|扫码登录|验证码登录|当前网络存在风险|安全限制/i.test(text)) return 'NEED_LOGIN';
  return 'FAILED';
}

function exitCodeFor(code) {
  return code === 'NEED_LOGIN' ? 2 : code === 'BUSY' ? 3 : 1;
}

let quiet = false;
function progress(text) {
  if (!quiet) process.stderr.write(`[xhs] ${text}\n`);
}
function emit(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

function createRun() {
  const run = {stopped:false};
  activeRun = run;
  return run;
}
let activeRun = null;
let interrupts = 0;
process.on('SIGINT', () => {
  interrupts++;
  if (activeRun && interrupts === 1) {
    activeRun.stopped = true;
    process.stderr.write('\n[xhs] 收到中断，正在停止并关闭浏览器…（再按一次强制退出）\n');
    return;
  }
  process.exit(130);
});

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
}
function slugOf(text) {
  return String(text || '').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'notes';
}
function writeJson(file, data) {
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), {recursive:true});
  fs.writeFileSync(target, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return target;
}
function defaultOutFile(type, keywords) {
  return path.join(runtime.runsDir(), `${type}-${slugOf(keywords?.[0] || type)}-${timestamp()}-${Math.random().toString(36).slice(2, 6)}.json`);
}
function manifest(result, file) {
  const {notes, ...meta} = result;
  return {...meta, file};
}
function outputResult(result, out) {
  if (out === '-') {
    emit(result);
    return result;
  }
  const file = writeJson(out || defaultOutFile(result.type, result.keywords), result);
  const payload = manifest(result, file);
  emit(payload);
  return payload;
}

function loadHistory() {
  try {
    const value = JSON.parse(fs.readFileSync(runtime.historyFile(), 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}
function saveHistory(entry) {
  try {
    const file = runtime.historyFile();
    const list = [entry, ...loadHistory().filter(item => item.id !== entry.id)].slice(0, MAX_HISTORY);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(list), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (error) {
    progress(`历史记录保存失败：${cleanError(error)}`);
    return false;
  }
}
function newHistoryId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
function historyMeta(notes) {
  return {
    readContent:notes.filter(note => note.content).length,
    commentsFetched:notes.reduce((sum, note) => sum + (note.commentList?.length || 0), 0)
  };
}

async function cmdSearch(positional, flags) {
  rejectUnknown(flags, ['keyword', 'keywords', 'sort', 'limit', 'out']);
  const {keywords, truncated} = normalizeKeywords(positional, flags);
  const sort = flags.sort === undefined ? 'likes' : String(flags.sort);
  if (!['likes', 'views'].includes(sort)) fail('INVALID_ARGUMENT', '--sort 只支持 likes 或 views。');
  let limit = 10;
  if (flags.limit !== undefined) {
    if (!/^\d+$/.test(String(flags.limit)) || Number(flags.limit) < 1 || Number(flags.limit) > 50) {
      fail('INVALID_ARGUMENT', '--limit 必须是 1-50 的整数。');
    }
    limit = Number(flags.limit);
  }
  const createdAt = new Date().toISOString();
  const warnings = [];
  if (truncated) warnings.push(`关键词超过 ${MAX_KEYWORDS} 个，只保留前 ${MAX_KEYWORDS} 个。`);
  const all = [];
  let failure = null;
  const run = createRun();
  const release = runtime.acquireLock('search');
  try {
    const msgs = keywords.map(keyword => ({keyword, key:sort, limit}));
    await core.runSearchBatch(
      msgs,
      (text, partial) => {
        const keyword = partial?.[0]?.keyword;
        progress(`${msgs.length > 1 && keyword ? `[${keyword}] ` : ''}${text}`);
      },
      run,
      async (notes, message, msg) => {
        all.push(...notes);
        progress(`关键词「${msg.keyword}」完成：${notes.length} 条，读到 ${notes.filter(note => note.content).length} 篇正文。`);
      }
    );
  } catch (error) {
    failure = error;
  } finally {
    release();
    if (activeRun === run) activeRun = null;
  }
  const counts = historyMeta(all);
  const recordHistory = () => {
    if (!all.length) return null;
    const entry = {
      id:newHistoryId(), type:'search', label:keywords.join(' / '), keyword:keywords[0],
      key:sort, limit, count:all.length, createdAt, notes:all
    };
    return saveHistory(entry) ? entry.id : null;
  };
  if (failure) {
    const code = classifyError(failure);
    const errorText = cleanError(failure);
    if (!all.length) throw failure;
    warnings.push(`未完成全部关键词：${errorText}`);
    const result = {
      ok:false, code, error:errorText, ...(failure?.extra || {}), type:'search', createdAt, keywords, sort, limit,
      count:all.length, ...counts, historyId:recordHistory(), warnings,
      message:`部分完成，已保留 ${all.length} 条结果：${errorText}`, notes:all
    };
    outputResult(result, flags.out);
    return exitCodeFor(code);
  }
  const message = `完成 ${keywords.length} 个关键词，共 ${all.length} 条，读到 ${counts.readContent} 篇正文。`;
  const result = {
    ok:true, type:'search', createdAt, keywords, sort, limit,
    count:all.length, ...counts, historyId:recordHistory(), warnings, message, notes:all
  };
  progress(message);
  outputResult(result, flags.out);
  return 0;
}

async function cmdDetail(positional, flags) {
  rejectUnknown(flags, ['url', 'out']);
  const url = flags.url || positional[0];
  if (!url) fail('INVALID_ARGUMENT', '请提供笔记链接（--url 或位置参数）。');
  let parsed;
  try { parsed = core.parseNoteUrl(url); }
  catch (error) { fail('INVALID_ARGUMENT', cleanError(error)); }
  const warnings = [];
  if (!parsed.token) warnings.push('链接缺少 xsec_token，部分笔记可能无法读取详情，建议复制带 xsec_token 的完整链接。');
  const createdAt = new Date().toISOString();
  const run = createRun();
  let outcome;
  let failure = null;
  const release = runtime.acquireLock('detail');
  try {
    outcome = await core.runDetail(url, text => progress(text), run);
  } catch (error) {
    failure = error;
  } finally {
    release();
    if (activeRun === run) activeRun = null;
  }
  if (failure) throw failure;
  const row = outcome.notes[0];
  const counts = historyMeta(outcome.notes);
  const label = (row.title || '链接详情').slice(0, 40);
  const entry = {
    id:newHistoryId(), type:'detail', label, keyword:'链接详情', key:'', limit:1,
    count:1, createdAt, notes:outcome.notes
  };
  const historyId = saveHistory(entry) ? entry.id : null;
  const result = {
    ok:true, type:'detail', createdAt, url:parsed.url, noteId:parsed.id,
    count:1, ...counts, historyId, warnings, message:outcome.message, notes:outcome.notes
  };
  progress(outcome.message);
  outputResult(result, flags.out);
  return 0;
}

async function cmdLogin(positional, flags) {
  rejectUnknown(flags, []);
  const run = createRun();
  progress('正在打开登录窗口，请在弹出的浏览器窗口中扫码登录，完成后关闭该窗口…');
  const release = runtime.acquireLock('login');
  let failure = null;
  let outcome = null;
  try {
    outcome = await core.runLogin(run, text => progress(text));
  } catch (error) {
    failure = error;
  } finally {
    release();
    if (activeRun === run) activeRun = null;
  }
  if (failure) throw failure;
  if (run.stopped) fail('STOPPED', '已停止');
  if (!outcome?.loggedIn) throw core.loginRequired('登录窗口已关闭，但未检测到小红书登录态');
  emit({ok:true, type:'login', loggedIn:true, message:'登录成功，登录窗口已关闭。现在可以重试抓取。', profile:runtime.profileDir()});
  return 0;
}

function cmdHistory(positional, flags) {
  const action = positional[0] || 'list';
  if (action === 'list') {
    rejectUnknown(flags, []);
    const history = loadHistory().map(({notes, ...meta}) => meta);
    emit({ok:true, type:'history', count:history.length, history});
    return 0;
  }
  if (action === 'show') {
    rejectUnknown(flags, ['id', 'out']);
    const id = flags.id || positional[1];
    if (!id) fail('INVALID_ARGUMENT', 'history show 需要 --id <记录ID>。');
    const entry = loadHistory().find(item => item.id === id);
    if (!entry) fail('NOT_FOUND', `未找到历史记录 ${id}。`);
    if (flags.out && flags.out !== '-') {
      const file = writeJson(flags.out, entry);
      const {notes, ...meta} = entry;
      emit({ok:true, type:'history', file, count:entry.count, entry:meta});
    } else {
      emit({ok:true, type:'history', entry});
    }
    return 0;
  }
  fail('INVALID_ARGUMENT', `未知 history 子命令：${action}（支持 list、show）。`);
}

async function cmdDoctor(positional, flags) {
  rejectUnknown(flags, []);
  const result = {
    ok:true, type:'doctor', version:VERSION, node:process.version, platform:process.platform,
    dataDir:runtime.dataDir(), profileDir:runtime.profileDir(), runtimeDir:runtime.runtimeDir(),
    profileInitialized:fs.existsSync(path.join(runtime.profileDir(), 'Default')),
    historyCount:loadHistory().length, browsers:[]
  };
  try {
    const {chromium} = runtime.loadPlaywright();
    result.playwright = {ok:true};
    try {
      const executable = chromium.executablePath();
      result.playwright.bundledChromium = !!(executable && fs.existsSync(executable));
    } catch { result.playwright.bundledChromium = false; }
  } catch (error) {
    result.ok = false;
    result.playwright = {ok:false, error:cleanError(error)};
  }
  result.browsers = runtime.findBrowserExecutables();
  if (!result.browsers.length && !result.playwright?.bundledChromium) {
    result.ok = false;
    result.error = '未找到 Chrome/Edge，请安装 Chrome 或 Edge；或运行 npx playwright install chromium。';
  }
  const lock = runtime.readLock();
  result.busy = !!(lock?.pid && runtime.pidAlive(lock.pid));
  if (result.busy) result.lock = lock;
  emit(result);
  return result.ok ? 0 : 1;
}

const HELP = `iRed-Search ${VERSION} — 小红书笔记抓取 CLI（给 Agent 使用）

用法:
  node scripts/xhs.js <command> [options]

命令:
  search    按关键词搜索，默认按点赞取前 10 条并读取正文
              --keyword <词>        关键词，可重复
              --keywords <词,词>    多个关键词（逗号或换行分隔）
              --sort likes|views    排序，默认 likes
              --limit <1-50>        数量，默认 10
              --out <file|->        结果 JSON 路径；默认自动保存到数据目录 runs/；- 表示输出到 stdout
  detail    抓取单篇笔记正文与评论
              --url <链接>          小红书笔记链接（位置参数也可）
              --out <file|->        同上
  login     打开可见浏览器窗口，人工扫码登录，关闭窗口后校验登录态
  history   list | show --id <ID> [--out <file>]
  doctor    检查 Node、依赖、浏览器、登录目录与任务占用

通用:
  --quiet           不输出进度（stderr）
  --version         显示版本
  --help            显示帮助

输出与退出码:
  stdout 始终是单条 JSON；进度在 stderr
  0 成功；1 失败；2 需要登录/验证（NEED_LOGIN）；3 已有任务占用浏览器（BUSY）
  成功时 manifest.file 指向完整结果文件（含 notes 数组）；--out - 时 stdout 直接输出完整结果

示例:
  node scripts/xhs.js search --keyword "AI副业" --sort likes --limit 10 --out ./xhs-ai.json
  node scripts/xhs.js detail --url "https://www.xiaohongshu.com/explore/xxx?xsec_token=..." --out ./note.json
  node scripts/xhs.js doctor`;

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    return reportError(error);
  }
  const {positional, flags} = parsed;
  quiet = !!flags.quiet;
  const command = positional.shift() || '';
  try {
    if (flags.version || command === 'version') {
      emit({ok:true, version:VERSION});
      return 0;
    }
    if (flags.help || command === 'help' || !command) {
      process.stdout.write(HELP + '\n');
      return 0;
    }
    if (command === 'search') return await cmdSearch(positional, flags);
    if (command === 'detail') return await cmdDetail(positional, flags);
    if (command === 'login') return await cmdLogin(positional, flags);
    if (command === 'history') return cmdHistory(positional, flags);
    if (command === 'doctor') return await cmdDoctor(positional, flags);
    fail('INVALID_ARGUMENT', `未知命令：${command}。运行 --help 查看用法。`);
  } catch (error) {
    return reportError(error);
  }
}

function reportError(error) {
  const code = error?.code || classifyError(error);
  const payload = {ok:false, code, error:cleanError(error)};
  if (error?.extra) Object.assign(payload, error.extra);
  emit(payload);
  return exitCodeFor(code);
}

if (require.main === module) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    process.exitCode = reportError(error);
  });
}

module.exports = {parseArgs, normalizeKeywords, main};
