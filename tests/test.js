const assert = require('node:assert/strict');
const {chromium} = require('../scripts/runtime').loadPlaywright();
const {search, searchBatch, parseNoteUrl, rank, parseComments, isCommentApi, detailApi, toCSV, assertLoggedIn, hasLoginCookie, inspectPage, noteHref, normalizeImages, searchCards} = require('../scripts/core');
const {parseArgs, normalizeKeywords} = require('../scripts/xhs');

const items = Array.from({length:12}, (_, i) => ({
  id:String(i), model_type:'note', xsec_token:`tok${i}`, note_card:{
    display_title:`note ${i}`, desc:`api body ${i}`,
    user:{nickname:`author ${i}`},
    interact_info:{liked_count:String(i), collected_count:String(i * 2), comment_count:String(i * 3)},
    tag_list:[{name:'tagA'}], time:1700000000000, ip_location:'浙江'
  }
}));

const searchPage = `<script>
fetch('/api/sns/web/v2/search/notes',{method:'POST'}).then(r=>r.json()).then(d=>{
  document.body.innerHTML = d.data.items.map(i=>'<section class="note-item"><a href="/explore/'+i.id+'?xsec_token='+i.xsec_token+'&xsec_source=pc_search">'+i.note_card.display_title+'</a><b class="like-count">'+i.note_card.interact_info.liked_count+'</b></section>').join('');
}).catch(()=>{
  document.body.innerHTML = ${JSON.stringify(Array.from({length:12}, (_, i) => `<section class="note-item"><a href="/explore/${i}?xsec_token=dom${i}&xsec_source=pc_search">note ${i}</a><b class="like-count">${i}</b></section>`).join(''))};
});
</script>`;

const detailPage = id => `<div id="noteContainer"><p id="detail-desc">dom body ${id}</p><img src="https://www.xiaohongshu.com/img/dom-${id}.jpg" width="300" height="400"></div>
<div class="note-scroller" style="height:120px;overflow:auto"><div style="height:1600px"></div></div>
<script>
fetch('/api/sns/web/v1/feed',{method:'POST'}).then(r=>r.json()).then(d=>{
  document.getElementById('detail-desc').textContent = d.data.items[0].note_card.desc;
}).catch(()=>{});
let loaded = false;
const box = document.querySelector('.note-scroller');
box.addEventListener('scroll', () => {
  if (loaded || box.scrollTop < 50) return;
  loaded = true;
  fetch('/api/sns/web/v2/comment/page?note_id=${id}').catch(()=>{});
});
</script>`;

async function launchMockContext() {
  let lastError;
  for (const channel of ['chrome', 'msedge', undefined]) {
    try {
      const options = {headless:true, chromiumSandbox:true};
      if (channel) options.channel = channel;
      return await chromium.launchPersistentContext('', options);
    } catch (error) { lastError = error; }
  }
  throw lastError;
}

function routes(apiWorks) {
  return async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/sns/web/v2/search/notes') {
      if (!apiWorks) return route.fulfill({status:500, body:''});
      return route.fulfill({contentType:'application/json', body:JSON.stringify({data:{items}})});
    }
    if (url.pathname === '/api/sns/web/v1/feed') {
      if (!apiWorks) return route.fulfill({status:500, body:''});
      const id = new URL(route.request().frame().url()).pathname.split('/').pop();
      return route.fulfill({contentType:'application/json', body:JSON.stringify({data:{items:[{note_card:{
        desc:`api body ${id}`, title:`api title ${id}`,
        user:{nickname:'甲作者'},
        interact_info:{liked_count:'9', collected_count:'8', comment_count:'7'},
        tag_list:[{name:'tagA'}], time:1700000000000, ip_location:'浙江',
        image_list:[
          {urlDefault:'http://img.example/1.jpg', width:1080, height:1440, livePhoto:false},
          {urlPre:'https://img.example/2.jpg', width:800, height:600, livePhoto:true}
        ]
      }}]}})});
    }
    if (url.pathname === '/api/sns/web/v2/comment/page') {
      return route.fulfill({contentType:'application/json', body:JSON.stringify({data:{comments:[
        {id:'c1', content:'评论一', like_count:3, create_time:1700000000, user_info:{nickname:'甲'}, ip_location:'浙江',
          sub_comments:[{id:'c2', content:'回复一', user_info:{nickname:'乙'}, like_count:1}]}
      ]}})});
    }
    const body = url.pathname === '/search_result' ? searchPage
      : url.pathname.startsWith('/explore/') ? detailPage(url.pathname.split('/').pop())
      : '<p>home</p>';
    return route.fulfill({contentType:'text/html', body});
  };
}

async function run(apiWorks) {
  const context = await launchMockContext();
  try {
    await context.route('**/*', routes(apiWorks));
    const notes = [];
    const message = await search(context.pages()[0], {keyword:'tea', key:'likes'}, notes, () => {}, {stopped:false});
    console.log(apiWorks ? 'API' : 'DOM', message);
    assert.equal(notes.length, 10);
    assert.equal(notes[0].id, '11');
    assert.equal(notes[9].id, '2');
    if (apiWorks) {
      assert.equal(notes[0].content, 'api body 11');
      assert.equal(notes[0].contentSource, '详情接口');
      assert.equal(notes[0].collected, '8');
      assert.equal(notes[0].tags, 'tagA');
      assert.equal(notes[0].ipLocation, '浙江');
      assert.equal(notes[0].xsecToken, 'tok11');
      assert.ok(notes[0].url.includes('xsec_token=tok11'), '搜索结果的 url 应带 xsec_token');
      assert.equal(notes[0].images.length, 2);
      assert.equal(notes[0].images[0].url, 'https://img.example/1.jpg');
      assert.equal(notes[0].images[0].width, 1080);
      assert.equal(notes[0].images[1].live, true);
      assert.equal(notes[0].cover, 'https://img.example/1.jpg');
      const detail = await detailApi(context.pages()[0], {
        id:'11', href:noteHref('11', 't1'), url:'https://www.xiaohongshu.com/explore/11'
      }, {stopped:false}, {withComments:true});
      assert.equal(detail.content, 'api body 11');
      assert.equal(detail.author, '甲作者');
      assert.equal(detail.images.length, 2);
      assert.equal(detail.cover, 'https://img.example/1.jpg');
      assert.equal(detail.commentList.length, 1);
      assert.equal(detail.commentList[0].author, '甲');
      assert.equal(detail.commentList[0].ipLocation, '浙江');
      assert.equal(detail.commentList[0].replies[0].content, '回复一');
      console.log('comments', detail.commentList.length, detail.commentList[0].replies.length);
    } else {
      assert.equal(notes[0].contentSource, '详情页');
      assert.equal(notes[0].content, 'dom body 11');
      assert.equal(notes[0].xsecToken, 'dom11');
      assert.ok(notes[0].url.includes('xsec_token=dom11'), 'DOM 兜底的 url 也应带 xsec_token');
      assert.equal(notes[0].images.length, 1);
      assert.ok(notes[0].images[0].url.includes('/img/dom-11.jpg'));
    }
    assert.equal(context.pages().length, 1);
  } finally { await context.close(); }
}

async function runBatch() {
  const context = await launchMockContext();
  try {
    await context.route('**/*', routes(true));
    const done = [];
    const results = await searchBatch(
      context,
      [{keyword:'tea', key:'likes', limit:3}, {keyword:'coffee', key:'likes', limit:2}],
      () => {},
      {stopped:false},
      async (notes, message, msg) => { done.push({keyword:msg.keyword, count:notes.length}); },
      50
    );
    assert.deepEqual(done, [{keyword:'tea', count:3}, {keyword:'coffee', count:2}]);
    assert.equal(results.length, 2);
    assert.equal(results[0].notes[0].keyword, 'tea');
    assert.equal(results[1].notes[0].keyword, 'coffee');
    assert.equal(context.pages().length, 1);
    console.log('batch', done.map(item => `${item.keyword}:${item.count}`).join(', '));
  } finally { await context.close(); }
}

async function runLoginGate() {
  const context = await launchMockContext();
  try {
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      const body = url.pathname === '/search_result'
        ? '<div class="login-modal">手机号登录</div>'
        : '<p>login</p>';
      return route.fulfill({contentType:'text/html', body});
    });
    assert.equal(await hasLoginCookie(context), false);
    await assertLoggedIn(context).then(
      () => assert.fail('未登录应被预检拦截'),
      error => {
        assert.equal(error.code, 'NEED_LOGIN');
        assert.ok(error.extra.loginCommand.includes('xhs.js'));
        assert.ok(error.message.includes('未检测到小红书登录态'));
      }
    );
    await context.addCookies([{name:'web_session', value:'guest-session', domain:'.xiaohongshu.com', path:'/'}]);
    assert.equal(await hasLoginCookie(context), false, '游客 web_session 不应视为已登录');
    await assertLoggedIn(context).then(
      () => assert.fail('只有游客 Cookie 时仍应要求登录'),
      error => assert.equal(error.code, 'NEED_LOGIN')
    );
    await context.addCookies([{name:'id_token', value:'test-id-token', domain:'.xiaohongshu.com', path:'/', httpOnly:true}]);
    assert.equal(await hasLoginCookie(context), true);
    await assertLoggedIn(context);
    const page = context.pages()[0] || await context.newPage();
    const notes = [];
    await assert.rejects(
      search(page, {keyword:'tea', key:'likes', limit:3}, notes, () => {}, {stopped:false}),
      error => error.code === 'NEED_LOGIN' && /页面出现登录或验证弹窗/.test(error.message)
    );
  } finally { await context.close(); }
  assert.equal(await hasLoginCookie(context), null);
  console.log('LOGIN guard');
}

async function runStateInspect() {
  const context = await launchMockContext();
  try {
    await context.route('**/*', route => route.fulfill({
      contentType:'text/html; charset=utf-8',
      body:`<div id="noteContainer"><p id="detail-desc">fallback</p></div><script>
        window.__INITIAL_STATE__ = {note:{noteDetailMap:{n1:{note:{
          noteId:'n1', title:'内置标题', desc:'内置正文', type:'normal',
          user:{nickname:'内置作者'}, interactInfo:{likedCount:12, collectedCount:3, commentCount:4},
          tagList:[{name:'t1'}, {name:'t2'}], time:1700000000000, ipLocation:'上海',
          imageList:[
            {urlDefault:'http://img.example/s1.jpg', width:1000, height:1200, livePhoto:false},
            {urlPre:'https://img.example/s2.jpg', width:900, height:1100, livePhoto:true}
          ]
        }}}}};
      </script>`
    }));
    const page = await context.newPage();
    await page.goto('https://www.xiaohongshu.com/explore/n1', {waitUntil:'domcontentloaded'});
    const detail = await page.evaluate(inspectPage, 'n1');
    assert.equal(detail.fromState, true);
    assert.equal(detail.title, '内置标题');
    assert.equal(detail.content, '内置正文');
    assert.equal(detail.author, '内置作者');
    assert.equal(detail.likes, '12');
    assert.equal(detail.collected, '3');
    assert.equal(detail.comments, '4');
    assert.equal(detail.tags, 't1 t2');
    assert.equal(detail.ipLocation, '上海');
    assert.equal(detail.publishedAt, new Date(1700000000000).toISOString());
    assert.equal(detail.cover, 'https://img.example/s1.jpg');
    assert.equal(detail.images.length, 2);
    assert.equal(detail.images[0].url, 'https://img.example/s1.jpg');
    assert.equal(detail.images[0].width, 1000);
    assert.equal(detail.images[1].url, 'https://img.example/s2.jpg');
    assert.equal(detail.images[1].live, true);
    console.log('STATE inspect', detail.images.length);
  } finally { await context.close(); }
}

(async () => {
  await run(true);
  await run(false);
  await runBatch();
  await runLoginGate();

  const parsed = parseNoteUrl('https://www.xiaohongshu.com/explore/abc123?xsec_token=t1&xsec_source=pc_search');
  assert.equal(parsed.id, 'abc123');
  assert.equal(parsed.token, 't1');
  assert.ok(parsed.href.includes('xsec_token=t1'));
  assert.throws(() => parseNoteUrl('https://example.com/explore/abc'));
  assert.equal(noteHref('abc123'), 'https://www.xiaohongshu.com/explore/abc123');
  assert.equal(noteHref('abc123', 'a+b='), 'https://www.xiaohongshu.com/explore/abc123?xsec_token=a%2Bb%3D&xsec_source=pc_search');
  assert.equal(searchCards({data:{items}})[0].xsecToken, 'tok0');
  assert.equal(searchCards({data:{items}})[0].url, noteHref('0', 'tok0'));

  const normalized = normalizeImages([
    {urlDefault:'http://img.example/a.jpg', width:100, height:200},
    {info_list:[{url:'https://img.example/b.jpg'}], livePhoto:true},
    'https://img.example/c.jpg'
  ]);
  assert.equal(normalized.length, 3);
  assert.equal(normalized[0].url, 'https://img.example/a.jpg');
  assert.equal(normalized[1].url, 'https://img.example/b.jpg');
  assert.equal(normalized[1].live, true);
  assert.equal(normalized[2].url, 'https://img.example/c.jpg');

  await runStateInspect();

  const picked = rank([{id:'a', likes:'5'}, {id:'b', likes:'10'}, {id:'c', likes:'1'}], 'likes', 2);
  assert.equal(picked.length, 2);
  assert.equal(picked[0].id, 'b');

  const comments = parseComments({data:{comments:[
    {id:'c1', content:'评论一', like_count:3, create_time:1700000000, user_info:{nickname:'甲'},
      sub_comments:[{id:'c2', content:'回复一', user_info:{nickname:'乙'}}]}
  ]}});
  assert.equal(comments.length, 1);
  assert.equal(comments[0].author, '甲');
  assert.equal(comments[0].replies[0].content, '回复一');
  assert.ok(toCSV([{title:'t', commentList:comments}]).includes('c1'));

  assert.ok(isCommentApi('https://edith.xiaohongshu.com/api/sns/web/v2/comment/page?note_id=x'));
  assert.ok(isCommentApi('https://edith.xiaohongshu.com/api/sns/web/v2/comment/sub/page?note_id=x'));
  assert.ok(isCommentApi('https://edith.xiaohongshu.com/api/sns/web/v1/comments?note_id=x'));
  assert.ok(!isCommentApi('https://edith.xiaohongshu.com/api/sns/web/v1/feed'));
  assert.ok(!isCommentApi('https://edith.xiaohongshu.com/api/sns/web/v1/search/notes'));

  const args = parseArgs(['--keyword', 'a', '--keyword', 'b', '--sort', 'views']);
  assert.deepEqual(args.flags.keyword, ['a', 'b']);
  assert.equal(args.flags.sort, 'views');
  assert.deepEqual(normalizeKeywords([], {keyword:['a'], keywords:'b,c'}).keywords, ['a', 'b', 'c']);
  assert.equal(normalizeKeywords(['a'], {keyword:[]}).keywords[0], 'a');
  console.log('PASS');
})();
