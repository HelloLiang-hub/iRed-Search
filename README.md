# iRed-Search（小红书笔记抓取 Skill）

一个可移植的 Agent Skill：装进支持 Skill 的 Agent 工具后，Agent 就能按关键词搜索小红书笔记、按点赞/浏览排序取前 N 条、读取完整正文与评论，并把结构化 JSON 用于分析提炼。

- 自带抓取脚本，不依赖本机某个固定项目路径
- 使用本机已安装的 Chrome（或 Edge）和你的登录态，不依赖付费 API
- 首次运行自动安装 `playwright-core` 到用户数据目录，Skill 目录保持干净
- 支持 OpenCode、Claude Code、Codex 等支持 `SKILL.md` 的 Agent 工具

## 环境要求

- Node.js 18+，自带 npm
- 已安装 Chrome 或 Edge（优先 Chrome，找不到自动尝试 Edge）
- 首次运行需联网安装依赖；能访问小红书网页
- Windows / macOS / Linux

## 安装

从 GitHub 的 **Code → Download ZIP** 下载并解压，将解压后的 `iRed-Search-main` 目录改名为 `iRed-Search`，确保 `SKILL.md` 位于该目录的第一层。

把整个 `iRed-Search/` 文件夹放到 Agent 的 skills 目录即可。OpenCode 中用 `@iRed-Search` 调用，注意大小写。

| Agent 工具 | 建议位置 |
|---|---|
| OpenCode（全局） | `~/.config/opencode/skills/iRed-Search/` |
| OpenCode（项目） | `<项目>/.opencode/skills/iRed-Search/` |
| Claude Code 及其他兼容 Agent | `~/.claude/skills/iRed-Search/` 或 `<项目>/.claude/skills/iRed-Search/` |
| 通用 / Codex 等 | `~/.agents/skills/iRed-Search/` |

也可以将本目录放进项目的 `skills/` 文件夹，在项目根目录 `opencode.json` 中配置 `"skills": ["./skills"]`。

> 整个目录可打包分享：`iRed-Search/` 中包含 `SKILL.md`、`scripts/`、`references/` 即可。不要包含 `node_modules/`，不需要它。若其他工具只接受小写 ID，请同时把目录名和 `SKILL.md` 的 `name` 改为 `ired-search`。

## 首次使用：登录

登录态保存在本机用户数据目录的独立浏览器 profile 中，扫码一次后可长期复用：

```bash
node <skill目录>/scripts/xhs.js login
```

会弹出一个可见的 Chrome/Edge 窗口并打开小红书，扫码登录后**关闭该窗口**，登录态即保存。`login` 在窗口关闭后会校验登录态：确认登录 Cookie/页面状态有效才返回 `ok:true, loggedIn:true`；若窗口关了但仍未登录成功，返回退出码 2 / `NEED_LOGIN`，不会假装成功。若之后提示登录失效，重新执行即可。

登录也可以全自动由 Agent 处理：抓取返回退出码 2 / `NEED_LOGIN` 时，Agent 会直接在本机后台运行 `login` 拉起上述可见窗口，并在对话里提示你扫码登录后关闭窗口；`login` 结束后 Agent 会自动重试刚才的抓取，不需要你手动输入命令，也不需要重新发请求。

**不会在对话里只给一个普通网页登录链接**：Skill 的登录态保存在独立浏览器 profile 中，普通网页链接登录的是你日常浏览器，登录态不会写入 Skill；必须通过 `login` 弹出的可见窗口扫码。未登录时脚本会直接返回 `NEED_LOGIN`（退出码 2）和登录指引，不会静默失败。

## CLI 用法

所有命令的 stdout 都是**单行 JSON**，进度信息输出到 stderr。

```bash
# 关键词搜索：默认按点赞取前 10 条
node <skill目录>/scripts/xhs.js search --keyword "AI副业" --sort likes --limit 10 --out ./xhs-ai.json

# 多关键词（最多 10 个，串行抓取，合并到一个文件，每个关键词单独排名）
node <skill目录>/scripts/xhs.js search --keyword "AI副业" --keyword "小红书运营" --limit 10 --out ./batch.json
node <skill目录>/scripts/xhs.js search --keywords "AI副业,小红书运营" --out ./batch.json

# 链接抓详情（含正文、互动数据和评论）
node <skill目录>/scripts/xhs.js detail --url "https://www.xiaohongshu.com/explore/<id>?xsec_token=..." --out ./note.json

# 登录（Agent 在未登录时也会自动调用它弹出可见窗口；关闭窗口后校验登录态）
node <skill目录>/scripts/xhs.js login

# 查看历史记录（自动保存最近 30 条）
node <skill目录>/scripts/xhs.js history list
node <skill目录>/scripts/xhs.js history show --id <记录ID>
node <skill目录>/scripts/xhs.js history show --id <记录ID> --out ./old.json

# 环境自检（Node、playwright-core、浏览器、登录目录、占用状态）
node <skill目录>/scripts/xhs.js doctor
```

### 输出约定

- 成功时 stdout 的 manifest 包含 `file`（完整结果文件路径）、`count`、`readContent`、`commentsFetched`、`historyId` 等；
- `--out` 省略时，结果自动保存到 `<dataDir>/runs/`；`--out -` 时完整 JSON 直接打印到 stdout；
- 进度在 stderr；`--quiet` 可关闭进度；
- 退出码：`0` 成功，`1` 一般失败，`2` 需要登录/验证（`NEED_LOGIN`），`3` 已有任务占用（`BUSY`）；
- 批量搜索中途失败会保留已完成的结果并输出 `ok:false` + `file`；
- 完整字段说明见 `references/schema.md`。

## 数据位置

默认用户数据目录：

| 平台 | 目录 |
|---|---|
| Windows | `%LOCALAPPDATA%\XhsSearch` |
| macOS | `~/Library/Application Support/XhsSearch` |
| Linux | `$XDG_DATA_HOME/XhsSearch` 或 `~/.local/share/XhsSearch` |

目录内容：

```text
XhsSearch/
├── Browser/        登录态浏览器 profile（独立于你日常浏览器）
├── runtime/        自动安装的 playwright-core
├── runs/           未指定 --out 时的默认结果文件
├── history.json    最近 30 条历史记录
└── engine.lock     并发锁（同一时间只允许一个抓取任务）
```

可用环境变量：

- `XHS_SKILL_HOME`：覆盖数据目录（例如放到移动硬盘或测试目录）
- `XHS_BROWSER_CHANNEL`：强制指定 Playwright 浏览器通道，如 `chrome`、`msedge`、`chromium`

## 自检与测试

```bash
# 检查依赖能否加载、有没有可用浏览器
node <skill目录>/scripts/xhs.js doctor

# 行为测试（首次会下载 playwright-core；需要联网）
node <skill目录>/tests/test.js
```

测试使用模拟网页和模拟接口验证：新版搜索接口（`/api/sns/web/v2/search/notes`）拦截与旧路径兼容、DOM 兜底路径、排序取前 10、批量关键词、详情正文与配图（接口响应与页面内嵌数据两种来源）、`xsec_token` 保留、评论接口监听、登录态预检与登录弹窗拦截、链接解析、CSV 导出。

## 常见问题

- **首次运行卡住或报依赖安装失败**：确认已安装 Node.js 18+ 且终端里 `npm` 可用、网络可访问 npm registry。也可以手动在报错提示的 `runtime/` 目录执行 `npm install`。
- **找不到浏览器**：安装 Chrome 或 Edge；或执行 `npx playwright install chromium`。也可以设置 `XHS_BROWSER_CHANNEL`。
- **返回 `NEED_LOGIN`**：按结果中的 `error` / `loginCommand` 运行 `login` 重新扫码（Agent 会自动拉起登录窗口），不要尝试绕过验证码。评论、详情和搜索都依赖登录态。不要把普通网页登录链接当作解决办法（普通浏览器登录不会写入 Skill 专用 profile）。
- **`login` 返回 `NEED_LOGIN`**：说明登录窗口已关闭但没检测到登录成功；重新运行 `login` 扫码，并在登录完成后关闭窗口。
- **返回 `BUSY`**：另一个抓取命令正在使用同一个 `Browser` profile；等待它结束后重试，不要并发。
- **按浏览量排序失败**：`--sort views` 依赖页面展示浏览量，部分笔记缺失时会失败并提示改用 `--sort likes`。
- **没抓到评论**：确认用 `detail` 命令并传完整链接（最好带 `xsec_token`）；评论靠滚动加载，可能只有首屏约 80 条，登录失效也会抓不到。
- **纯图片/视频笔记没有正文**：`content` 为空、`contentSource` 会标明，这是正常现象；配图仍会输出到 `images`，`cover` 为首张配图。
- **笔记链接带 token**：结果里的 `url` 已包含 `xsec_token`，可直接复制给 `detail --url`；如果自己粘贴的链接缺少 token，`warnings` 会提示。

## 合规说明

这是独立的社区项目，与小红书官方无隶属关系。结果文件和本地历史可能包含个人信息、评论及带参数的链接。请勿将这些文件或浏览器配置上传至公开仓库。使用云端 Agent 时，送给模型分析的内容可能会传至其服务商。

本 Skill 仅读取当前登录账号本来就能看到的内容，不绕过登录、验证码或访问控制。请遵守小红书平台规则，控制调用频率，不要用于大规模自动抓取或滥用。

## 许可证

项目代码采用 [Apache License 2.0](LICENSE)。第三方笔记、图片和评论的权利归各自权利人所有。
