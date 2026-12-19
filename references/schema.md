# 结果字段与限制

## 搜索 / 详情结果文件

顶层字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| ok | boolean | 是否完整成功；批量中途失败时为 `false`，但仍可能有 `file` 与 `notes` |
| code | string | 失败时的错误代码：`NEED_LOGIN`、`BUSY`、`STOPPED`、`INVALID_ARGUMENT`、`FAILED` 等 |
| loginCommand | string | 仅 `NEED_LOGIN` 失败时出现：提示用户运行的登录命令（`node "<skill目录>/scripts/xhs.js" login`） |
| type | string | `search` 或 `detail` |
| keywords | string[] | 搜索使用的关键词（仅 search） |
| sort | string | `likes` 或 `views`（仅 search） |
| limit | number | 请求的数量（仅 search） |
| createdAt | string | ISO 时间 |
| count | number | `notes.length` |
| readContent | number | 读到非空正文的笔记数 |
| commentsFetched | number | 各笔记 `commentList.length` 之和，仅计已读取的一级评论；嵌套回复见 `replies` |
| historyId | string \| null | 对应历史记录 ID，保存失败时为 `null` |
| warnings | string[] | 提示，例如链接缺少 `xsec_token`、关键词超过 10 个被截断、部分完成原因 |
| message | string | 当次任务摘要 |
| notes | object[] | 笔记数组 |

stdout 的 manifest 是去掉 `notes` 后加上 `file`（结果文件绝对路径）的对象；使用 `--out -` 时 stdout 直接输出完整结果对象，没有单独的 manifest。

## 笔记字段（notes[]）

| 字段 | 说明 |
|---|---|
| rank | 在当前关键词内的排名，从 1 开始；按所选指标降序 |
| keyword | 所属关键词；`detail` 模式固定为 `链接详情` |
| id | 笔记 ID |
| title | 标题 |
| author | 作者昵称 |
| likes | 点赞量（页面显示值，可能为 `"1.2万"` 一类字符串） |
| views | 浏览量；接口没有时可能为空字符串 |
| cover | 封面图 URL；搜索时取搜索结果封面，读到详情后取首张配图 |
| url | 笔记原链接，已带 `xsec_token`（如 `https://www.xiaohongshu.com/explore/<id>?xsec_token=...&xsec_source=pc_search`）；来源缺失时退化为不含 token 的链接 |
| xsecToken | 该笔记的 `xsec_token`；缺失时为空字符串。`detail` 模式优先取传入链接中的 token |
| content | 完整正文；无文字正文时为空字符串 |
| contentSource | 正文来源：`详情接口`（接口响应或页面内嵌 `__INITIAL_STATE__` 数据）、`详情页`（纯 DOM 解析）、`笔记无文字正文`、`加载超时`、`已显示标题，未找到正文` 等 |
| collected | 收藏数（接口返回时） |
| comments | 评论数（页面/接口返回的总数，不等于已抓取的评论条数） |
| commentList | 评论数组；搜索模式恒为空数组，`detail` 模式抓取 |
| tags | 话题标签，空格分隔 |
| publishedAt | 发布时间 ISO 字符串（接口返回时可解析） |
| ipLocation | IP 属地 |
| images | 配图/首图数组，读到详情时填充；搜索模式也会在读取正文时带出。图片地址统一为 `https://` |

### images[] 结构

| 字段 | 类型 | 说明 |
|---|---|---|
| index | number | 配图顺序，从 1 开始 |
| url | string | 图片地址（`https://sns-webpic-qc.xhscdn.com/...`） |
| width | number \| null | 原始宽度，缺失为 `null` |
| height | number \| null | 原始高度，缺失为 `null` |
| live | boolean | 是否为实况图（live photo） |

- `http://` 图片地址会规范化为 `https://`。
- 搜索的 `--out` 结果里每条笔记若读到详情，会带 `images`；用 `detail` 命令读取单篇时同样带 `images` 和 `cover`。

## commentList 结构

```json
{
  "id": "评论 ID",
  "author": "昵称",
  "content": "评论内容",
  "likes": 0,
  "time": "2026-01-01T00:00:00.000Z",
  "ipLocation": "浙江",
  "replies": [{ "id": "...", "author": "...", "content": "...", "likes": 0, "time": "", "ipLocation": "", "replies": [] }]
}
```

- 评论通过滚动详情页触发页面加载 `/api/sns/web/v2/comment/page`（及子评论接口）后旁听响应获得，最多约 80 条。
- 不点击“展开更多/加载更多”，因此可能只有首屏评论；需要完整评论区时需用户在浏览器中人工查看更多。

## 排序与数量

- `likes`：优先点击站内「最多点赞」筛选，随后按接口数值降序排序。
- `views`：浏览量依赖页面 DOM 展示；如果抓到的笔记里有的没有浏览量，会直接失败并提示改用 `likes`，不会跳过这些笔记。
- 数量 `limit` 1–50；首屏不够时向下滚动等待页面加载更多。
- 搜索关键词最多 10 个，串行执行，每个关键词单独排名、结果合并到同一个 `notes` 数组并带 `keyword` 字段。

## 运行环境与数据位置

- 用户数据目录默认：Windows `%LOCALAPPDATA%\XhsSearch`、macOS `~/Library/Application Support/XhsSearch`、Linux `~/.local/share/XhsSearch`；可用环境变量 `XHS_SKILL_HOME` 覆盖。
- 登录浏览器 profile：`<dataDir>/Browser`（持久化，登录一次后复用）。
- 运行时依赖：`<dataDir>/runtime/node_modules/playwright-core`（首次运行自动安装）。
- 默认结果输出目录：`<dataDir>/runs/`（未传 `--out` 时）。
- 历史记录：`<dataDir>/history.json`，最多 30 条。
- 并发锁：`<dataDir>/engine.lock`；同一数据目录只允许一个抓取进程。

## 退出码

| 退出码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 参数错误、未找到内容、部分失败但无结果、停止等一般失败 |
| 2 | `NEED_LOGIN`：未登录、登录失效或需要验证；结果中的 `error` 与 `loginCommand` 给出登录原因和需运行的 `login` 命令 |
| 3 | `BUSY`：已有抓取任务占用浏览器 profile |

出错时 stdout 仍是单条 JSON：`{"ok":false,"code":"...","error":"..."}`；`NEED_LOGIN` 时另含 `loginCommand`。未登录/登录失效时不会给出普通网页登录链接（普通浏览器登录不会写入专用 profile），需运行 `login` 命令在可见窗口中扫码。

## login 输出

- 成功（登录窗口关闭后确认登录态有效）：退出码 0，输出 `{ok:true, type:"login", loggedIn:true, message, profile}`。
- 登录窗口已关闭但未检测到登录成功：退出码 2，输出 `{ok:false, code:"NEED_LOGIN", error, loginCommand}`。
- `login` 会一直运行到用户手动关闭登录窗口；Agent 应后台运行它，并在完成后重试原 `search`/`detail`。
