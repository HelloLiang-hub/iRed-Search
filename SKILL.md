---
name: iRed-Search
description: 搜索小红书笔记、按点赞/浏览排序取前 N 条、读取完整正文与评论，并把结构化 JSON 交给 Agent 分析提炼。Use when the user asks to search Xiaohongshu/小红书 notes or posts by keyword, view top-performing notes, read a note's full content or comments, or extract insights from Xiaohongshu data.
---

# iRed-Search：小红书笔记抓取与分析

本 Skill 调用本机 Chrome/Edge（无头模式）抓取当前登录账号可见的小红书笔记：输入关键词或笔记链接，输出结构化 JSON，随后由你分析和提炼。

下文 `<skill目录>` 指包含本 `SKILL.md` 的目录（加载 Skill 时给出的 base directory）；命令里的 `scripts/xhs.js` 都位于该目录下。所有命令请以绝对路径调用脚本。

## 什么时候使用

- 用户要搜索某个关键词的小红书笔记，或要看点赞/浏览量最高的前 N 篇
- 用户要读取一篇或多篇笔记的正文、互动数据
- 用户要对笔记内容做总结、分类、对比、提取观点/选题/卖点/评论反馈

## 工作流程

1. **搜索关键词**：运行 `search`，用 `--out` 把完整结果写到当前工作区的文件（例如 `./xhs-runs/<关键词>.json`）。
   ```bash
   node "<skill目录>/scripts/xhs.js" search --keyword "AI副业" --sort likes --limit 10 --out ./xhs-runs/ai.json
   ```
   - 多个关键词：重复传 `--keyword "词1" --keyword "词2"`，或用 `--keywords "词1,词2"`（最多 10 个，逐个串行抓取）。
   - `--sort likes`（默认）按点赞推荐并排序；`--sort views` 按浏览量（页面不显示浏览量时会失败并提示改用点赞）。
   - `--limit` 范围 1–50，默认 10；超过首屏会自动滚动加载。
   - `--out -` 直接把完整 JSON 打到 stdout，仅适合结果很小或用户明确要求直接看。

2. **读取结果**：stdout 只输出一行 JSON manifest，进度信息在 stderr。成功示例：
   ```json
   {"ok":true,"type":"search","file":"C:\\...\\ai.json","count":10,"readContent":10,"commentsFetched":0,"historyId":"...","message":"..."}
   ```
   用读文件工具读取 `file` 指向的 JSON（顶层 `notes` 数组）。不要凭记忆或猜测字段；只使用文件里实际存在的数据。

3. **抓取单篇详情（含评论）**：搜索结果不含评论列表，需要评论或用户给了笔记链接时运行 `detail`：
   ```bash
   node "<skill目录>/scripts/xhs.js" detail --url "<小红书笔记链接>" --out ./xhs-runs/note.json
   ```
   链接建议带 `xsec_token`（搜索结果或分享链接里通常带有）。文件里 `notes[0].commentList` 为评论及嵌套回复（`author`、`content`、`likes`、`time`、`ipLocation`、`replies`）。

4. **分析并回答**：直接基于结果文件分析，例如归纳高频主题、提炼爆款标题结构、对比互动数据、总结评论区反馈、输出表格/JSON。引用具体笔记时附上标题、作者、点赞数和 `url`；不要编造缺失的正文或数据。

## 结果文件结构

- 搜索：`{ok, type:"search", keywords, sort, limit, count, readContent, commentsFetched, historyId, warnings, notes:[...]}`
- 详情：`{ok, type:"detail", url, noteId, count, readContent, commentsFetched, historyId, warnings, notes:[...]}`
- 每条笔记字段：`rank, keyword, id, title, author, likes, views, cover, url, xsecToken, content, contentSource, collected, comments, commentList, tags, publishedAt, ipLocation, images`
- `url` 已自动带上 `xsec_token`（搜索接口或搜索页链接里的 token），可直接作为 `detail --url` 的输入；`images` 为该笔记的配图/首图列表（`{index, url, width, height, live}`），纯图片/视频笔记即使 `content` 为空也会带出图片。
- 更多字段含义与限制见 `references/schema.md`（需要时再读取）。

## 登录与异常处理

- **首次运行**：脚本会自动把 `playwright-core` 安装到用户数据目录的 `runtime/`（需要联网，约十几秒）；本机还需装有 Chrome 或 Edge。可用 `node "<skill目录>/scripts/xhs.js" doctor` 自检。
- **返回退出码 2 / `code:"NEED_LOGIN"`**（`error`/`message` 会说明是未登录、登录失效、需要验证还是被风控限制，并附 `loginCommand`）：**不要让用户自己敲命令**，按下面自动处理：
  1. 立即由你自动运行登录命令（可直接用结果里的 `loginCommand`）：
     ```bash
     node "<skill目录>/scripts/xhs.js" login
     ```
     该命令会弹出本机可见的 Chrome/Edge 登录窗口，并一直运行到用户关闭窗口。**优先用后台方式运行**（shell 工具支持后台时，如 OpenCode 的 `background: true`；不支持时使用能异步运行的 shell 选项）。
  2. 启动后立刻在对话里提示用户：**“检测到尚未登录小红书，已在本机弹出登录窗口。请在窗口中扫码登录，登录完成后关闭该窗口；关闭后我会自动继续刚才的请求。”**
  3. 记下刚才失败的原始 `search`/`detail` 命令。等 `login` 结束并返回 `ok:true`（`loggedIn:true`）后，自动重试原请求并把结果继续交给用户，不要让用户再手动发一遍。
  4. 若 `login` 返回退出码 2 / `NEED_LOGIN`（窗口关闭但仍未检测到登录成功），自动再拉起一次登录窗口并提示用户重新扫码；连续两次仍失败就停下来询问用户，避免反复弹窗。
  5. 如果当前环境完全无法在本机弹出可见窗口或无法后台运行登录命令（例如远程/无桌面环境），如实告诉用户环境受限，不要假装已经弹出窗口，也不要只发一个普通网页登录链接。
  不要把普通小红书网页登录链接当作登录方式发给用户：那只会登录用户日常浏览器，登录态不会进入 Skill 专用的 browser profile；登录必须通过上面的 `login` 命令在弹出的可见窗口里扫码完成。登录窗口需要真人扫码，你不要尝试代替用户登录、输入凭据或绕过验证码/验证。
- **返回退出码 3 / `code:"BUSY"`**：同一份浏览器登录态正被另一个任务占用；提示用户等待或结束后再试，不要并发启动多个抓取。
- **退出码 1**：根据 `error` 修正参数或向用户说明；若提示缺少 `xsec_token`，让用户提供完整笔记链接。
- 批量搜索中途失败会保留已完成的结果（`ok:false` 但带 `file` 与 `notes`），仍可读取并分析已有部分。

## 历史记录

每次成功抓取（以及包含部分结果的批量任务）会自动保存到用户数据目录 `history.json`（保留最近 30 条）：
```bash
node "<skill目录>/scripts/xhs.js" history list
node "<skill目录>/scripts/xhs.js" history show --id <记录ID>
node "<skill目录>/scripts/xhs.js" history show --id <记录ID> --out ./xhs-runs/old.json
```
用户提到“上次/之前抓的结果”时可先查历史，避免重复抓取。

## 数据限制与合规

- 仅读取当前登录账号本来就能看到的内容；遵守平台规则，控制调用频率。默认取前 10 条即可，不要连续批量扫大量关键词。
- 正文：`content` 为空表示纯图片/视频笔记或未获取到文字，`contentSource` 说明来源（`详情接口`、`详情页`、`笔记无文字正文` 等）。
- 浏览量：`views` 可能为空；按浏览量排序依赖页面展示，可能失败并提示改用点赞。
- 评论：`commentList` 仅 `detail` 模式抓取，靠滚动加载，可能只包含首屏（最多约 80 条），且需要登录态。
- `likes`、`views` 等是抓取时页面显示的数值字符串，可能包含“万”等格式；需要数值计算时先解析，不要编造。
- 抓取与排序由本机脚本完成，你只负责调用命令、读取 JSON 并分析。
