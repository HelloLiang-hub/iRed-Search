# iRed-Search · 小红书笔记搜索与评论分析

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-2563eb)](LICENSE)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-43853d)](package.json)
[![Agent Skill](https://img.shields.io/badge/Agent_Skill-SKILL.md-be123c)](SKILL.md)

**iRed-Search 是一个开源的本地 Agent Skill 和命令行工具。** 你可以让 AI 搜索小红书笔记，按点赞量筛选样本，再读单篇正文、配图链接和评论。脚本把数据保存为 JSON，Agent 根据这些数据归纳观点，附上可回查的原文链接。

*iRed-Search is a local Agent Skill and CLI for searching Xiaohongshu (RedNote) posts and exporting post text, image URLs, engagement metrics and visible comments as JSON.*

[快速开始](#快速开始) · [提问示例](#提问示例) · [命令行](#命令行) · [结果示例](#结果示例) · [数据与隐私](#数据与隐私) · [常见问题](#常见问题)

> **试着问：** `@iRed-Search 搜索「租房收纳」，按点赞取 5 篇。读前两篇的评论，列出读者最常追问的问题，每个问题附上来源。`

一次这样的提问会用到两个命令：`search` 先找笔记，`detail` 再读指定笔记的评论。你可以先看搜索结果，只对感兴趣的笔记继续追问。

| 你想知道什么 | iRed-Search 能提供什么 | 分析时要注意什么 |
| --- | --- | --- |
| 哪些选题互动高？ | 每个关键词取 1–50 篇，返回标题、作者、点赞、收藏和原文链接 | 排名范围是本次加载到的候选笔记，无法代表全站热榜 |
| 两个关键词有什么差别？ | 一次最多搜索 10 个关键词，分别排名，合并输出 | 同一篇笔记可能出现在多个关键词下，跨组统计时按 `id` 去重 |
| 读者在评论里问什么？ | 单篇详情提供已加载的一级评论和嵌套回复 | 网页展示的评论总数可能高于实际读取数 |
| 图文笔记里有哪些图？ | 按顺序返回图片 URL、可用尺寸和实况图标记 | 不自动下载图片或提取图中文字，图片链接可能过期 |

## 快速开始

准备一台能打开小红书网页的电脑，安装 [Node.js](https://nodejs.org/) 18 或更高版本（含 npm）和 Chrome。Windows、macOS 也可使用 Edge。首次登录需要能显示浏览器窗口的桌面环境。

### 1. 安装到 Agent

在 GitHub 点击 **Code → Download ZIP**，解压后找到含 `SKILL.md` 的那一层目录，将其改名为 `iRed-Search`，放入下列位置之一：

| 工具 | 安装后的文件位置 |
| --- | --- |
| OpenCode · 当前项目 | `.opencode/skills/iRed-Search/SKILL.md` |
| OpenCode · 全局 | `~/.config/opencode/skills/iRed-Search/SKILL.md` |
| Claude Code · 当前项目 | `.claude/skills/iRed-Search/SKILL.md` |
| Codex · 当前项目 | `.agents/skills/iRed-Search/SKILL.md` |

保留同目录下的 `scripts/` 和 `references/`。OpenCode 的调用名区分大小写。若其他工具要求小写 ID，请将目录和 `SKILL.md` 中的 `name` 一起改为 `ired-search`。也可以跳过 Agent，直接用[命令行](#命令行)。

### 2. 发出第一条请求

在 OpenCode 对话里输入：

```text
@iRed-Search 搜索「租房收纳」，按点赞取 5 篇，列出标题、作者、点赞数和原文链接。
```

首次运行若找不到 `playwright-core`，脚本会通过 npm 自动安装到用户数据目录。无需配置小红书 API Key，也无需启动本地服务。

### 3. 扫码后关闭登录窗口

需要登录时，支持本机后台命令的 Agent 会按 [SKILL.md](SKILL.md) 打开专用浏览器。**扫码登录，确认登录完成后关闭弹出的窗口**，Agent 随后重试原请求。若平台要求验证，请本人在窗口内完成。

日常浏览器与 Skill 使用不同的浏览器配置。登录态有效期间可以复用；每次抓取结束后，脚本关闭浏览器并退出。

## 提问示例

**比较两个选题**

```text
@iRed-Search 分别搜索「小户型收纳」和「租房收纳」，每组按点赞取 5 篇。
按笔记 ID 去重，列出两组共同提到的问题和各自特有的问题。每条结论附原文链接。
```

**接着分析评论**

```text
读取刚才第 1 篇的详情。把一级评论按「询价、尺寸、安装、其他」分类，
列出各类条数和一条匿名例句。注明实际读取了多少条，把回复单独列出。
```

**复用历史结果**

```text
@iRed-Search 从本地历史找上次「租房收纳」的结果，只用已保存的数据。
按标题中是否出现预算、面积、耗时分组，列出每组的标题和点赞数。
```

## 命令行

在包含 `SKILL.md` 的目录执行。直接使用 CLI 时，登录和重试由你操作。`doctor` 检查运行环境、浏览器和任务占用情况，无法确认账号是否仍然有效。

```bash
node scripts/xhs.js doctor
node scripts/xhs.js login
node scripts/xhs.js search --keyword "租房收纳" --sort likes --limit 5 --out ./runs/notes.json
```

下面的命令会读取刚才保存的第一篇笔记的完整链接，再获取详情和评论。适用于 PowerShell、Bash 和 zsh。

```bash
node scripts/xhs.js detail --url "$(node -p "require('./runs/notes.json').notes[0].url")" --out ./runs/detail.json
```

<details>
<summary>更多命令：批量搜索、浏览量排序、查看历史和退出码</summary>

```bash
# 每个关键词最多取 5 篇，串行执行
node scripts/xhs.js search --keywords "小户型收纳,租房收纳" --limit 5 --out ./runs/compare.json

# 只有候选笔记均提供浏览量时才可排序
node scripts/xhs.js search --keyword "租房收纳" --sort views --limit 5

node scripts/xhs.js history list
node scripts/xhs.js history show --id "替换为历史记录ID" --out ./runs/previous.json
node scripts/xhs.js --help
```

`--limit` 默认 10。多个关键词也可以重复传 `--keyword`。省略 `--out` 时，结果写入用户数据目录的 `runs/`；`--out -` 将完整 JSON 输出到标准输出。进度写入标准错误，可用 `--quiet` 关闭常规进度。

| 退出码 | 含义 | 如何处理 |
| --- | --- | --- |
| `0` | 成功 | 读取 `file` 指向的文件，或直接解析 `--out -` 的输出 |
| `1` | 参数错误或任务失败 | 查看 `error` 和 `warnings`；批量任务如有 `file`，可读取已完成部分 |
| `2` | `NEED_LOGIN` | 运行 `login`，在专用窗口登录或完成验证后关闭并重试 |
| `3` | `BUSY` | 同一数据目录已有任务，等它结束后再运行 |

</details>

## 结果示例

指定文件输出时，终端会打印一行 JSON 摘要，完整数据在 `file` 指向的文件里。下面是一份**虚构的单篇详情节选**，展示如何区分笔记互动总数、已读取评论和回复。

```json
{
  "type": "detail",
  "commentsFetched": 1,
  "notes": [{
    "title": "租房厨房只有两平米，锅盖放哪里？",
    "url": "https://www.xiaohongshu.com/explore/example?xsec_token=EXAMPLE&xsec_source=pc_search",
    "content": "我把锅盖架挂在柜门内侧，先量好关门后的净空。",
    "likes": "128",
    "comments": "18",
    "images": [{"index": 1, "url": "https://example.org/1.webp", "width": 960, "height": 1280, "live": false}],
    "commentList": [{"content": "柜门还能关严吗？", "replies": [{"content": "要给把手留空间。"}]}]
  }]
}
```

这篇笔记显示 **18 条评论**，样本中读取了 **1 条一级评论**，其中有 **1 条回复**。`commentsFetched` 只计一级评论。分析时请说明样本量，保留 `notes[].url` 中的查询参数，便于回查。完整字段见[结果说明](references/schema.md)。

## 数据与隐私

**结果默认以明文 JSON 保存在本机。** 脚本最多保留最近 30 次有结果的任务记录，其中包含正文和已读取的评论。单独导出的文件不会随历史记录滚动删除。即使使用 `--out -`，脚本仍会尝试写入历史记录。

| 系统 | 默认数据目录 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\XhsSearch` |
| macOS | `~/Library/Application Support/XhsSearch` |
| Linux | `$XDG_DATA_HOME/XhsSearch`，默认 `~/.local/share/XhsSearch` |

可用 `XHS_SKILL_HOME` 指定数据目录，或用 `XHS_BROWSER_CHANNEL` 指定优先尝试的浏览器通道。清理数据前先结束任务：删除 `history.json` 清空历史，另行清理 `runs/` 和自定义输出文件。保留 `Browser/` 即可保留专用浏览器配置。

> [!IMPORTANT]
> 使用云端 Agent 时，交给模型分析的内容可能发送给模型服务商。不要公开浏览器配置、Cookie、带真实参数的链接或未经脱敏的评论。提交 Issue 时请用虚构数据复现问题。

## 常见问题

### 搜索结果能代表最近一周的小红书热门笔记吗？

不能。`search` 按本次网页加载到的候选笔记排序，目前没有日期筛选参数。可以根据已返回的 `publishedAt` 筛选样本，并单独标注发布时间缺失的笔记。浏览量缺失时，`--sort views` 会报错，可以改用 `--sort likes`。

### 为什么搜索有评论数，却看不到评论内容？

`search` 只记录可见的评论数，`commentList` 为空。用 `detail` 打开搜索结果中的完整笔记链接，脚本会滚动页面获取可见评论。受页面加载和权限限制，无法保证读到所有评论或回复。

### 为什么有些笔记正文为空，或者链接打不开？

先看 `contentSource` 和 `images`，纯图片笔记可能没有文字。若详情打不开，请检查链接是否保留了 `xsec_token`，必要时从小红书重新复制完整链接。遇到平台限制请停止操作，按页面提示处理。

### 使用 iRed-Search 需要付费吗？

项目按 Apache-2.0 开源，采集脚本不依赖付费数据 API。你选用的 AI 模型或 Agent 服务可能单独收费。

## 开发与贡献

从 [CLI 入口](scripts/xhs.js)、[搜索与详情解析](scripts/core.js) 和[运行环境](scripts/runtime.js) 开始阅读。脚本通过 Playwright 读取浏览器加载的响应、页面内嵌数据和 DOM。网页结构变化可能影响结果。

```bash
node tests/test.js
```

测试使用本机浏览器和模拟页面，无需真实账号。提交解析变更时，请在[测试文件](tests/test.js)中加入可复现的模拟样例。反馈问题时请注明操作系统、Node.js 版本、浏览器、脱敏命令、预期结果和实际结果。

## 许可证与使用范围

iRed-Search 是独立社区项目，与小红书官方无隶属关系。请仅访问你有权查看的内容，遵守平台规则，控制请求频率，尊重作者版权和用户隐私。项目代码采用 [Apache License 2.0](LICENSE)，第三方笔记、图片及评论的权利归各自权利人所有。
