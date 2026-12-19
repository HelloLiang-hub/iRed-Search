// 与 xhs-tool/core.js 同源，面向可移植 Skill 做了依赖按需安装、浏览器回退和路径适配。
const path = require('node:path');
const {loadPlaywright, profileDir} = require('./runtime');

const profile = profileDir();
// 搜索接口已迁移到 so.xiaohongshu.com 的 v2 路径，同时兼容旧路径。
const SEARCH_API = /\/api\/sns\/web\/v\d+\/search\/notes(?:\?|$)/i;
const FEED_API = '/api/sns/web/v1/feed';

const LOGIN_COMMAND = `node "${path.join(__dirname, 'xhs.js')}" login`;

function loginRequired(reason = '') {
  const detail = reason ? `（${String(reason).replace(/[\r\n]+/g, ' ').slice(0, 80)}）` : '';
  const error = Error(`需要登录或完成验证${detail}。请先由真人在桌面终端运行登录命令：${LOGIN_COMMAND} ，在弹出的浏览器窗口扫码登录并关闭窗口后重试。`);
  error.code = 'NEED_LOGIN';
  error.extra = {loginCommand:LOGIN_COMMAND};
  return error;
}

// 读取专用 profile 的登录 Cookie；查询失败返回 null（交给页面/接口检测兜底）。
// 注意：游客访问首页也可能被写入 web_session，必须同时有登录后颁发的 id_token 才算已登录。
async function hasLoginCookie(context) {
  try {
    const cookies = await context.cookies('https://www.xiaohongshu.com');
    const has = name => cookies.some(cookie => cookie.name === name && cookie.value);
    return has('web_session') && has('id_token');
  } catch { return null; }
}

async function assertLoggedIn(context) {
  if ((await hasLoginCookie(context)) === false) throw loginRequired('未检测到小红书登录态');
  return true;
}

// 在浏览器页面内运行：识别登录页、登录弹窗、验证码与风控提示。
function pageGate() {
  if (location.origin !== 'https://www.xiaohongshu.com' || /^\/(?:login|captcha|verify|website-login)(?:\/|$)/.test(location.pathname)) {
    return {blocked:true, reason:'页面已跳转到登录或验证页'};
  }
  const selectors = '.login-container, .login-modal, .login-dialog, .captcha-container, #captcha, .verify-dialog, .fe-verify-box, .fe-verify-content';
  const box = document.querySelector(selectors);
  if (box && box.getClientRects().length) return {blocked:true, reason:'页面出现登录或验证弹窗'};
  const text = (document.body?.innerText || '').slice(0, 1200);
  if (/安全限制|当前网络存在风险/.test(text)) return {blocked:true, reason:'当前网络被平台安全限制'};
  if (/请先登录|请先完成登录|登录已过期|登录后查看|登录后推荐|登录后即可|手机号登录|扫码登录|验证码登录/.test(text)) return {blocked:true, reason:'页面要求登录小红书'};
  if (/安全验证|请完成验证|访问频繁|操作频繁/.test(text)) return {blocked:true, reason:'需要完成平台验证或访问受限'};
  return {blocked:false};
}

async function assertPageOpen(page) {
  const gate = await page.evaluate(pageGate).catch(() => null);
  if (gate?.blocked) throw loginRequired(gate.reason);
}

function apiLoginError(hits) {
  return hits.find(json => json?.success === false
    && /登录|login|验证|captcha|-100|-101|-104/i.test(`${json.code ?? ''} ${json.msg ?? json.message ?? ''}`));
}

function browserChannels() {
  const list = [];
  if (process.env.XHS_BROWSER_CHANNEL) list.push(process.env.XHS_BROWSER_CHANNEL);
  if (process.platform === 'win32') list.push('chrome', 'msedge');
  else if (process.platform === 'darwin') list.push('chrome', 'msedge');
  else list.push('chrome', 'chromium');
  list.push(undefined);
  return [...new Set(list)];
}

async function launchBrowser(headless) {
  const {chromium} = loadPlaywright();
  let lastError = null;
  for (const channel of browserChannels()) {
    try {
      const options = {headless, chromiumSandbox:true};
      if (channel) options.channel = channel;
      return await chromium.launchPersistentContext(profile, options);
    } catch (error) {
      lastError = error;
      const message = String(error.message || '');
      const missing = /is not found|doesn'?t exist|Executable doesn't exist|not installed|No such file/i.test(message);
      if (!missing) throw error;
    }
  }
  const detail = lastError ? `（${String(lastError.message).split('\n')[0]}）` : '';
  throw Error(`未找到可用的 Chrome 或 Edge 浏览器，请先安装 Chrome/Edge，或设置 XHS_BROWSER_CHANNEL 指定浏览器通道。${detail}`);
}

function metric(raw) {
  const m = String(raw ?? '').replace(/[,，\s]/g, '').match(/^(?:浏览量?|阅读量?|点赞)?(\d+(?:\.\d+)?)(万|亿|千|w|k)?\+?(?:次浏览|浏览|阅读|次|赞)?$/i);
  if (!m) return null;
  return Math.round(Number(m[1]) * ({万:1e4,亿:1e8,千:1e3,w:1e4,k:1e3}[m[2]?.toLowerCase()] || 1));
}

function clampLimit(value) {
  return Math.min(50, Math.max(1, Math.round(Number(value)) || 10));
}

function rank(cards, key, limit = 10) {
  const unique = [...new Map(cards.map(card => [card.id, card])).values()];
  const valid = unique.filter(card => metric(card[key]) !== null);
  if (key === 'views' && valid.length !== unique.length) throw Error('部分笔记没有浏览量，无法按浏览量排名。请改选点赞量。');
  if (!valid.length) throw Error('未找到可比较的数字，请检查搜索结果。');
  return valid.sort((a, b) => metric(b[key]) - metric(a[key])).slice(0, clampLimit(limit));
}

function noteHref(id, token = '') {
  const base = `https://www.xiaohongshu.com/explore/${id}`;
  return token ? `${base}?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_search` : base;
}

function tokenFromUrl(raw) {
  try { return new URL(String(raw)).searchParams.get('xsec_token') || ''; } catch { return ''; }
}

function parseNoteUrl(raw) {
  let url;
  try { url = new URL(String(raw).trim()); } catch { throw Error('链接格式不正确'); }
  if (!/^https?:$/.test(url.protocol) || !/(^|\.)xiaohongshu\.com$/i.test(url.hostname)) throw Error('只支持小红书笔记链接');
  const id = url.pathname.match(/^\/(?:explore|search_result|discovery\/item|item|note)\/([a-zA-Z0-9]+)\/?$/)?.[1];
  if (!id) throw Error('未识别到笔记 ID');
  const token = url.searchParams.get('xsec_token') || '';
  const base = `https://www.xiaohongshu.com/explore/${id}`;
  return { id, token, url:base, href:noteHref(id, token) };
}

function secureUrl(raw) {
  const url = String(raw || '').trim();
  return /^http:\/\//i.test(url) ? `https://${url.slice(7)}` : url;
}

function normalizeImages(list) {
  if (!Array.isArray(list)) return [];
  const images = [];
  for (const item of list) {
    if (typeof item === 'string') {
      if (item) images.push({index:images.length + 1, url:secureUrl(item), width:null, height:null, live:false});
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const infoUrl = (item.info_list || item.infoList || []).map(entry => entry?.url).find(Boolean) || '';
    const raw = item.urlDefault || item.url_default || item.url || item.urlPre || item.url_pre || infoUrl || '';
    if (!raw) continue;
    const width = Number(item.width);
    const height = Number(item.height);
    images.push({
      index:images.length + 1,
      url:secureUrl(raw),
      width:Number.isFinite(width) && width > 0 ? width : null,
      height:Number.isFinite(height) && height > 0 ? height : null,
      live:!!(item.livePhoto ?? item.live_photo ?? item.live ?? false)
    });
  }
  return images;
}

// 页面解析只作为兜底，正常情况优先使用接口 JSON。
function inspectPage(id) {
  const text = (root, selector) => root.querySelector(selector)?.innerText?.trim() || '';
  const pathId = value => value.match(/^\/(?:explore|search_result|discovery\/item|item|note)\/([a-zA-Z0-9]+)\/?$/)?.[1];
  if (id) {
    if (pathId(location.pathname) !== id) return {reason:'详情页已跳转，未匹配到原笔记'};
    let note = null;
    try {
      const map = window.__INITIAL_STATE__?.note?.noteDetailMap;
      note = map?.[id]?.note || null;
      if (!note && map) {
        for (const key of Object.keys(map)) {
          const item = map[key]?.note;
          if (item && (item.noteId === id || item.id === id)) { note = item; break; }
        }
      }
    } catch {}
    const body = [...document.querySelectorAll('#detail-desc, .note-content .desc, .note-container .note-text, #noteContainer .desc, .note-detail-mask .desc')]
      .find(element => element.getClientRects().length && element.innerText.trim());
    const root = body ? (body.closest('#noteContainer, .note-container, .note-detail-mask') || body.parentElement) : null;
    if (root?.dataset.noteId && root.dataset.noteId !== id) return {reason:'详情与原笔记 ID 不一致'};
    const domTitle = (root ? text(root, '#detail-title, .note-content .title') : '') || text(document, '#detail-title, .note-content .title');
    const stateContent = typeof note?.desc === 'string' ? note.desc.trim() : '';
    const content = stateContent || body?.innerText.trim() || '';
    const title = note?.title || domTitle || '';
    const user = note?.user || {};
    const info = note?.interactInfo || note?.interact_info || {};
    const tags = (note?.tagList || note?.tag_list || [])
      .map(tag => typeof tag === 'string' ? tag : tag?.name).filter(Boolean).join(' ');
    const images = [];
    for (const item of (note?.imageList || note?.image_list || [])) {
      if (!item) continue;
      const infoUrl = (item.info_list || item.infoList || []).map(entry => entry?.url).find(Boolean) || '';
      const raw = item.urlDefault || item.url_default || item.url || item.urlPre || item.url_pre || infoUrl || '';
      if (!raw) continue;
      const width = Number(item.width);
      const height = Number(item.height);
      images.push({
        index:images.length + 1, url:/^http:\/\//i.test(raw) ? `https://${raw.slice(7)}` : raw,
        width:Number.isFinite(width) && width > 0 ? width : null,
        height:Number.isFinite(height) && height > 0 ? height : null,
        live:!!(item.livePhoto ?? item.live_photo ?? item.live ?? false)
      });
    }
    if (!images.length) {
      const seen = new Set();
      for (const img of document.querySelectorAll('#noteContainer img, .note-slider img, .swiper-slide img, .media-container img, .note-content img')) {
        const src = img.currentSrc || img.src || '';
        if (!src || src.startsWith('data:') || seen.has(src) || img.closest('.avatar, .author, .comments-container, .comment-item')) continue;
        const width = img.naturalWidth || null;
        const height = img.naturalHeight || null;
        if (width && width < 80) continue;
        seen.add(src);
        images.push({index:images.length + 1, url:src, width, height, live:false});
      }
    }
    if (!note && !body && !images.length) return {reason:domTitle ? '已显示标题，未找到正文' : '未识别到详情页内容'};
    const stringValue = value => (value === undefined || value === null || value === '') ? '' : String(value);
    const timeRaw = note?.time ?? note?.publishTime ?? note?.publish_time;
    const timeNumber = Number(timeRaw);
    let publishedAt = '';
    if (Number.isFinite(timeNumber) && timeNumber > 0) {
      publishedAt = new Date(timeNumber > 1e12 ? timeNumber : timeNumber * 1000).toISOString();
    } else if (typeof timeRaw === 'string' && timeRaw) publishedAt = timeRaw;
    const fallback = selector => root ? text(root, selector) : '';
    const detail = {
      content, title,
      author:user.nickname || user.name || fallback('.author .name, .author-name, .username, .user-name'),
      likes:stringValue(info.likedCount ?? info.liked_count ?? fallback('.like-wrapper .count, .like-count')),
      collected:stringValue(info.collectedCount ?? info.collected_count ?? fallback('.collect-wrapper .count, .collect-count')),
      comments:stringValue(info.commentCount ?? info.comment_count ?? fallback('.chat-wrapper .count, .comment-count')),
      tags, publishedAt,
      ipLocation:note?.ipLocation || note?.ip_location || '',
      cover:images[0]?.url || '',
      images
    };
    if (!content) detail.reason = note ? '笔记无文字正文' : '已显示标题，未找到正文';
    detail.fromState = !!note;
    return detail;
  }
  const cards = [];
  if (!/^\/search_result\/?$/.test(location.pathname)) return {cards};
  for (const card of document.querySelectorAll('.note-item, .feed-item')) {
    if (!card.getClientRects().length) continue;
    const links = [...card.querySelectorAll('a[href]')].filter(a => a.origin === location.origin && pathId(a.pathname));
    const link = links.find(a => a.matches('a.cover') && a.getClientRects().length) || links.find(a => a.getClientRects().length) || links[0];
    if (!link) continue;
    const img = card.querySelector('.cover img, img.cover, img:not(.avatar)');
    let xsecToken = '';
    try { xsecToken = new URL(link.href).searchParams.get('xsec_token') || ''; } catch {}
    cards.push({
      id:pathId(link.pathname), href:link.href, url:link.origin + link.pathname, xsecToken,
      title:text(card, '.title, .note-title') || img?.alt || '',
      author:text(card, '.author .name, .author-name, .user-name, .nickname'),
      likes:text(card, '.like-wrapper .count, .like-count'),
      views:text(card, '.view-wrapper .count, .view-count, .read-count, .views-count'),
      cover:img?.currentSrc || img?.src || ''
    });
  }
  return {cards};
}

function toCSV(notes) {
  const keys = Object.keys(notes[0]);
  const quote = value => {
    const text = value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
    const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + [keys.join(','), ...notes.map(row => keys.map(key => quote(row[key])).join(','))].join('\r\n');
}

async function until(check, timeout, run, interval = 200) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (run.stopped) throw Error('已停止');
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, interval));
  }
  return null;
}

// 页面自己完成签名并发出请求，这里只旁听响应，不重放、不伪造请求头。
function collect(page, api) {
  const hits = [];
  const match = typeof api === 'function' ? api : api instanceof RegExp ? url => api.test(url) : url => url.includes(api);
  page.on('response', async response => {
    if (response.status() !== 200 || !match(response.url())) return;
    try { hits.push(await response.json()); } catch {}
  });
  return hits;
}

function parseComments(json) {
  const list = json?.data?.comments;
  if (!Array.isArray(list)) return [];
  const convert = item => {
    const seconds = Number(item.create_time);
    const time = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds > 1e12 ? seconds : seconds * 1000).toISOString() : '';
    return {
      id:String(item.id || ''),
      author:item.user_info?.nickname || '',
      content:item.content || '',
      likes:Number(item.like_count ?? item.liked_count) || 0,
      time,
      ipLocation:item.ip_location || '',
      replies:(item.sub_comments || []).map(sub => convert(sub))
    };
  };
  return list.map(convert);
}

const COMMENT_API = /\/api\/sns\/web\/(?:v\d+\/)?comments?(?:\/|\?|$)/i;

function isCommentApi(url) {
  return COMMENT_API.test(String(url || ''));
}

// 评论由单独接口加载（如 /api/sns/web/v2/comment/page），需要滚动详情页让页面自己发出请求。
async function loadComments(page, hits, run) {
  const seen = new Map();
  const gather = () => {
    const before = seen.size;
    for (const json of hits) for (const comment of parseComments(json)) {
      if (comment.id && !seen.has(comment.id)) seen.set(comment.id, comment);
    }
    return seen.size > before;
  };
  gather();
  let stale = 0;
  for (let round = 0; round < 6 && seen.size < 80; round++) {
    if (run.stopped) break;
    if (round > 0) stale = gather() ? 0 : stale + 1;
    if (stale >= 2) break;
    await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('.comments-container, .comments-el, .comment-container, .note-comments, #comment, .note-scroller')];
      for (const box of boxes) box.scrollTop = box.scrollHeight;
      if (boxes.length) boxes[boxes.length - 1].scrollIntoView({block:'end'});
      window.scrollBy(0, Math.max(400, window.innerHeight * 0.8));
      if (document.documentElement.scrollHeight <= window.innerHeight + window.scrollY + 2) {
        window.scrollTo(0, document.documentElement.scrollHeight);
      }
    }).catch(() => {});
    await page.waitForTimeout(1000);
  }
  gather();
  return [...seen.values()];
}

function searchCards(json) {
  const items = json?.data?.items;
  if (!Array.isArray(items)) return [];
  return items.flatMap(item => {
    const card = item.note_card;
    if (item.model_type !== 'note' || !card || !item.id) return [];
    const token = item.xsec_token || '';
    return [{
      id:item.id,
      title:card.display_title || '',
      author:card.user?.nickname || '',
      likes:String(card.interact_info?.liked_count ?? ''),
      views:String(card.interact_info?.view_count ?? card.view_count ?? ''),
      cover:card.cover?.url_default || card.cover?.url || '',
      xsecToken:token,
      url:noteHref(item.id, token),
      href:noteHref(item.id, token)
    }];
  });
}

function feedNote(json) {
  const card = json?.data?.items?.[0]?.note_card;
  if (!card) return null;
  const info = card.interact_info || {};
  const images = normalizeImages(card.image_list || card.imageList);
  return {
    content:card.desc || '',
    title:card.title || card.display_title || '',
    author:card.user?.nickname || '',
    cover:images[0]?.url || card.cover?.url_default || card.cover?.url || '',
    likes:info.liked_count ?? info.likedCount,
    collected:info.collected_count ?? info.collectedCount,
    comments:info.comment_count ?? info.commentCount,
    tags:(card.tag_list || card.tagList || []).map(tag => tag.name).filter(Boolean).join(' '),
    publishedAt:card.time ? new Date(card.time).toISOString() : '',
    ipLocation:card.ip_location || card.ipLocation || '',
    images
  };
}

function newRow(index, keyword, card) {
  const token = card.xsecToken || card.token || tokenFromUrl(card.href);
  return {
    rank:index, keyword, id:card.id, title:card.title || '', author:card.author || '',
    likes:card.likes ?? '', views:card.views ?? '', cover:card.cover || '',
    url:noteHref(card.id, token), xsecToken:token,
    content:'', contentSource:'待读取', collected:'', comments:'', tags:'', publishedAt:'', ipLocation:'',
    images:[], commentList:[]
  };
}

function fill(row, detail) {
  row.content = detail.content || '';
  row.title = detail.title || row.title;
  row.author = detail.author || row.author;
  if (detail.likes !== undefined && detail.likes !== null && detail.likes !== '') row.likes = detail.likes;
  row.collected = detail.collected ?? '';
  row.comments = detail.comments ?? '';
  row.tags = detail.tags || '';
  row.publishedAt = detail.publishedAt || '';
  row.ipLocation = detail.ipLocation || '';
  if (detail.cover) row.cover = detail.cover;
  if (Array.isArray(detail.images) && detail.images.length) row.images = detail.images;
  row.commentList = detail.commentList || row.commentList || [];
  if (!row.comments && row.commentList.length) row.comments = String(row.commentList.length);
  row.contentSource = row.content ? (detail.source || '详情接口') : (detail.reason || '笔记无文字正文');
}

async function detailApi(page, card, run, options = {}) {
  const hits = collect(page, FEED_API);
  const commentHits = options.withComments ? collect(page, isCommentApi) : null;
  await page.goto(card.href, {waitUntil:'domcontentloaded'});
  await assertPageOpen(page);
  let feed = null;
  let dom = null;
  // 新版详情页不再请求 feed 接口，笔记数据直接内嵌在 __INITIAL_STATE__，优先快速读取。
  const ready = await until(async () => {
    await assertPageOpen(page);
    const denied = apiLoginError(hits);
    if (denied) throw loginRequired(`接口提示：${String(denied.msg || denied.message || denied.code).trim()}`);
    const hit = hits.find(json => {
      const note = feedNote(json);
      return !!(note && (note.content || note.title || note.images?.length));
    });
    if (hit) { feed = feedNote(hit); return true; }
    const snap = await page.evaluate(inspectPage, card.id).catch(() => null);
    if (snap?.fromState && (snap.content || snap.images?.length)) { dom = snap; return true; }
    return false;
  }, 12000, run);
  if (!ready) {
    await assertPageOpen(page);
    dom = await page.evaluate(inspectPage, card.id).catch(() => null);
  }
  let detail;
  if (feed?.content) {
    detail = feed;
    if (!feed.images?.length) {
      if (!dom) dom = await page.evaluate(inspectPage, card.id).catch(() => null);
      if (dom?.images?.length) detail = {...feed, images:dom.images};
    }
  } else if (dom?.content !== undefined || dom?.images?.length) {
    // 图片/视频笔记可能没有 desc，从页面初始化数据或 DOM 中补全正文、元数据与配图。
    const merged = {...(feed || {})};
    for (const [key, value] of Object.entries(dom || {})) {
      if (key === 'reason' || key === 'fromState') continue;
      if (value === '' || value === null || value === undefined) continue;
      if (key === 'images' && !value.length) continue;
      const keepFeed = ['title', 'author', 'likes', 'collected', 'comments', 'tags', 'publishedAt', 'ipLocation'].includes(key)
        && merged[key] !== undefined && merged[key] !== null && merged[key] !== '';
      // 搜索卡片拿到的 author/likes 可能比详情数据更完整，但详情数据的 title/content/图片优先。
      if (keepFeed && key !== 'title') continue;
      merged[key] = value;
    }
    merged.images = dom?.images?.length ? dom.images : (feed?.images || []);
    if (!merged.content && dom?.reason) merged.reason = dom.reason;
    merged.source = feed?.content ? '详情接口' : (dom?.fromState ? '详情接口' : (dom?.content ? '详情页' : (feed ? '详情接口' : '详情页')));
    detail = merged;
  } else {
    detail = {...(feed || {}), content:feed?.content || '', reason:dom?.reason || (feed ? '笔记无文字正文' : '未拦截到详情接口')};
  }
  if (commentHits) detail.commentList = await loadComments(page, commentHits, run);
  return detail;
}

async function searchApi(page, msg, notes, report, run) {
  const limit = clampLimit(msg.limit);
  const url = new URL('https://www.xiaohongshu.com/search_result');
  url.searchParams.set('keyword', msg.keyword.trim());
  const hits = collect(page, SEARCH_API);
  await page.goto(url.href, {waitUntil:'domcontentloaded'});
  await assertPageOpen(page);
  const first = await until(async () => {
    await assertPageOpen(page);
    const denied = apiLoginError(hits);
    if (denied) throw loginRequired(`接口提示：${String(denied.msg || denied.message || denied.code).trim()}`);
    return hits.find(json => searchCards(json).length);
  }, 20000, run);
  if (!first) throw Error('未拦截到搜索接口，已改用页面解析。');
  let start = 0;
  const merged = () => {
    const map = new Map();
    for (const json of hits.slice(start)) for (const card of searchCards(json)) if (!map.has(card.id)) map.set(card.id, card);
    return [...map.values()];
  };
  let status = '接口读取';
  if (msg.key === 'likes') {
    const filter = page.locator('div.filter:visible').first();
    if (await filter.isVisible().catch(() => false)) {
      await filter.hover({timeout:2500}).catch(() => {});
      const option = page.locator('div.filter-panel').getByText('最多点赞', {exact:true}).first();
      const before = hits.length;
      const clicked = await option.click({timeout:2500}).then(() => true, () => false);
      const next = clicked && await until(() => hits.length > before && hits.slice(before).some(json => searchCards(json).length), 8000, run);
      if (next) {
        start = before;
        status = '已按最多点赞筛选';
      } else status = clicked ? '已点击最多点赞，未等到新数据' : '未找到站内筛选，按接口点赞数排序';
    } else status = '未找到站内筛选，按接口点赞数排序';
  }
  let cards = merged();
  // 数量超过首屏时向下滚动，等待页面自己加载下一页。
  for (let round = 0; cards.length < limit && round < 8; round++) {
    const mark = hits.length;
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const grew = await until(() => hits.length > mark && hits.slice(mark).some(json => searchCards(json).length), 5000, run);
    if (!grew) break;
    cards = merged();
  }
  if (msg.key === 'views') {
    const dom = await page.evaluate(inspectPage, null);
    const views = new Map((dom.cards || []).map(card => [card.id, card.views]));
    cards = cards.map(card => ({...card, views:views.get(card.id) || card.views}));
  }
  const top = rank(cards, msg.key, limit);
  notes.push(...top.map((card, i) => newRow(i + 1, msg.keyword, card)));
  for (const [i, card] of top.entries()) {
    if (run.stopped) throw Error('已停止');
    report(`${status}，已加载 ${cards.length} 条，正在读取 ${i + 1}/${top.length}`, notes);
    if (new URL(card.href).origin !== url.origin) throw Error('笔记地址不属于小红书');
    const detail = await page.context().newPage();
    try { fill(notes[i], await detailApi(detail, card, run)); }
    catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      notes[i].contentSource = '加载超时';
    } finally { await detail.close().catch(() => {}); }
  }
  return `${status}，共 ${notes.length} 条，读到 ${notes.filter(note => note.content).length} 篇正文。`;
}

async function read(page, id, previous, run) {
  let last, marker = '';
  for (let i = 0; i < 24; i++) {
    if (run.stopped) throw Error('已停止');
    await assertPageOpen(page);
    last = await page.evaluate(inspectPage, id);
    const value = id
      ? [last.content, last.title, (last.images || []).length, last.author, last.likes, last.comments].join('\u0001')
      : last.cards.map(card => card.id + card.likes + card.views).join(',');
    if (value && value === marker && (id || i >= 8 || (last.cards.length >= 10 && previous !== value))) break;
    marker = value;
    await page.waitForTimeout(500);
  }
  return last;
}

// 兜底：接口结构变化或响应读不到时，回到页面解析。
async function searchDom(page, msg, notes, report, run) {
  const limit = clampLimit(msg.limit);
  const url = new URL('https://www.xiaohongshu.com/search_result');
  url.searchParams.set('keyword', msg.keyword.trim());
  await page.goto(url.href, {waitUntil:'domcontentloaded'});
  let {cards} = await read(page, null, '', run);
  if (!cards.length) throw Error('未找到搜索卡片：可能未登录/登录已失效，或关键词没有搜索结果。请先尝试重新运行 login 登录后重试。');
  let status = '页面解析';
  if (msg.key === 'likes') {
    const filter = page.locator('div.filter:visible').first();
    if (await filter.isVisible().catch(() => false)) {
      await filter.hover({timeout:2500}).catch(() => {});
      const option = page.locator('div.filter-panel').getByText('最多点赞', {exact:true}).first();
      if (await option.click({timeout:2500}).then(() => true, () => false)) {
        const previous = cards.map(card => card.id + card.likes + card.views).join(',');
        ({cards} = await read(page, null, previous, run));
        status = '已点击最多点赞';
      }
    }
  }
  const merged = new Map(cards.map(card => [card.id, card]));
  for (let round = 0; merged.size < limit && round < 8; round++) {
    const size = merged.size;
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(1200);
    await assertPageOpen(page);
    const dom = await page.evaluate(inspectPage, null);
    for (const card of dom.cards || []) if (!merged.has(card.id)) merged.set(card.id, card);
    if (merged.size === size) break;
  }
  const top = rank([...merged.values()], msg.key, limit);
  notes.push(...top.map((card, i) => newRow(i + 1, msg.keyword, card)));
  for (const [i, card] of top.entries()) {
    if (run.stopped) throw Error('已停止');
    report(`${status}，已加载 ${merged.size} 条，正在读取 ${i + 1}/${top.length}`, notes);
    if (new URL(card.href).origin !== url.origin) throw Error('笔记地址不属于小红书');
    const detail = await page.context().newPage();
    try {
      await detail.goto(card.href, {waitUntil:'domcontentloaded'});
      const result = await read(detail, card.id, '', run);
      fill(notes[i], {...result, source:result.fromState ? '详情接口' : '详情页'});
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      notes[i].contentSource = '加载超时';
    } finally { await detail.close().catch(() => {}); }
  }
  return `${status}，共 ${notes.length} 条，读到 ${notes.filter(note => note.content).length} 篇正文。`;
}

async function search(page, msg, notes, report, run) {
  try {
    return await searchApi(page, msg, notes, report, run);
  } catch (error) {
    if (run.stopped) throw error;
    if (!/未拦截到搜索接口/.test(error.message)) throw error;
    notes.length = 0;
    report('接口拦截失败，改用页面解析…', notes);
    return await searchDom(page, msg, notes, report, run);
  }
}

// 在一个浏览器实例里按关键词逐个打开新页面，避免重复启动浏览器。
async function searchBatch(context, msgs, report, run, onResult, pause = 1500) {
  const results = [];
  for (const [index, msg] of msgs.entries()) {
    if (index > 0) {
      for (let waited = 0; waited < pause && !run.stopped; waited += 100) await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (run.stopped) throw Error('已停止');
    const page = await context.newPage();
    try {
      const notes = [];
      const message = await search(page, msg, notes, report, run);
      results.push({notes, message});
      if (onResult) await onResult(notes, message, msg);
    } finally { await page.close().catch(() => {}); }
  }
  return results;
}

async function runSearchBatch(msgs, report, run, onResult, pause = 1500) {
  const context = await launchBrowser(true);
  try {
    await assertLoggedIn(context);
    return await searchBatch(context, msgs, report, run, onResult, pause);
  } finally {
    await context.close().catch(() => {});
  }
}

async function runSearch(msg, report, run) {
  const context = await launchBrowser(true);
  try {
    await assertLoggedIn(context);
    const page = context.pages()[0] || await context.newPage();
    const notes = [];
    const message = await search(page, msg, notes, report, run);
    return {notes, message};
  } finally {
    await context.close().catch(() => {});
  }
}

async function runDetail(rawUrl, report, run) {
  const parsed = parseNoteUrl(rawUrl);
  const context = await launchBrowser(true);
  try {
    await assertLoggedIn(context);
    const page = context.pages()[0] || await context.newPage();
    const card = {id:parsed.id, href:parsed.href, url:parsed.url, title:'', author:'', likes:'', views:'', cover:''};
    report('正在打开笔记详情并加载评论…', []);
    const detail = await detailApi(page, card, run, {withComments:true});
    const row = newRow(1, '链接详情', card);
    fill(row, detail);
    const comments = row.commentList.length;
    const message = `${row.content ? '已读取正文' : (detail.reason || '未读到正文')}${comments ? `，抓到 ${comments} 条评论。` : '，未抓到评论（可刷新登录后重试）。'}`;
    return {notes:[row], message, noteId:parsed.id, missingToken:!parsed.token};
  } finally {
    await context.close().catch(() => {});
  }
}

// 登录窗口关闭后复核登录态：先看登录 Cookie，再用首页登录状态兜底。
async function verifyLoginProfile() {
  const context = await launchBrowser(true);
  try {
    const cookieState = await hasLoginCookie(context);
    if (cookieState === true) return true;
    if (cookieState === null) return false;
    const page = context.pages()[0] || await context.newPage();
    await page.goto('https://www.xiaohongshu.com/explore', {waitUntil:'domcontentloaded'}).catch(() => {});
    await page.waitForTimeout(4500);
    const gate = await page.evaluate(pageGate).catch(() => ({blocked:true}));
    if (gate?.blocked) return false;
    const snap = await page.evaluate(() => ({
      href:location.href,
      text:(document.body?.innerText || '').slice(0, 600)
    })).catch(() => null);
    return !!snap && /^https:\/\/www\.xiaohongshu\.com\/explore/.test(snap.href) && /(^|\s)我(\s|$)/.test(snap.text);
  } finally {
    await context.close().catch(() => {});
  }
}

async function runLogin(run = {stopped:false}, onStatus = () => {}) {
  let loggedIn = false;
  const context = await launchBrowser(false);
  let open = true;
  context.on('close', () => { open = false; });
  let page;
  try {
    page = context.pages()[0] || await context.newPage();
    page.on('close', () => { open = false; });
    await page.goto('https://www.xiaohongshu.com/explore', {waitUntil:'domcontentloaded'}).catch(() => {});
    let announced = false;
    while (open && !run.stopped) {
      if ((await hasLoginCookie(context)) === true) {
        loggedIn = true;
        if (!announced) {
          announced = true;
          try { onStatus('已检测到登录成功，请关闭登录窗口以继续…'); } catch {}
        }
      }
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  } finally {
    await context.close().catch(() => {});
  }
  if (!loggedIn && !run.stopped) {
    // 窗口可能在两次轮询之间就被关闭，或登录方式未写入 id_token；重新启动无头页面复核。
    loggedIn = await verifyLoginProfile();
  }
  return {loggedIn};
}

module.exports = {
  search, searchBatch, runSearch, runSearchBatch, runDetail, runLogin, launchBrowser,
  rank, metric, clampLimit, toCSV, searchCards, feedNote, parseComments, isCommentApi,
  detailApi, parseNoteUrl, noteHref, normalizeImages, inspectPage, loginRequired,
  assertLoggedIn, assertPageOpen, pageGate, hasLoginCookie, verifyLoginProfile
};
