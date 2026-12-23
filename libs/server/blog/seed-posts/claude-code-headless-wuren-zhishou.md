---
slug: claude-code-headless-wuren-zhishou
language: zh-CN
translationOf: running-claude-code-unattended-on-github-issues
title: "让 Claude Code headless 无人值守处理 GitHub issue"
seoTitle: "Claude Code headless 无人值守处理 GitHub issue：我的配置"
description: "Claude Code headless 无人值守处理 GitHub issue：每次运行一个带时限的 systemd unit，由代码挑选 issue，审查智能体和 CI 为每次合并把关。"
tldr:
  - "每次运行都用 `claude -p` 启动，放在它自己的 systemd unit 里，带时限、内存上限和进程数上限，这样卡住的运行会按时被终止。"
  - "让代码根据标签和优先级挑选下一个 issue，每次运行只给模型一个 issue 和一份任务说明。"
  - "只有在一个独立的审查智能体通过了那个确切的 commit，并且 CI 在这个 commit 上全部通过之后，才合并。"
  - "11月6日到12月1日，我的这套配置共运行了 1,654 次，在我的 14 个仓库里合并了 859 个 pull request。"
topic: "工作原理"
intro: "我让 Claude Code 在我睡觉的时候处理我的 GitHub issue，头 26 天里，它在我的 14 个仓库中合并了 859 个 pull request。下面是整套配置：systemd unit、标签、任务说明、审查智能体、各项限制，以及第一周出过的问题。"
coverAlt: "夜里，一个小机器人坐在桌前写东西，旁边是一大摞纸；另一个机器人拿着放大镜检查一个做好的箱子，然后箱子才被传送带运走。"
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T06:00:00Z
newsletter: false
---

要让 Claude Code headless 无人值守地处理 GitHub issue，每次运行都用 `claude -p` 启动，只给它一份任务说明（brief）和一个 issue，放在一个到了时限就会终止它的监管进程（supervisor）里；下一个处理哪个 issue、pull request 什么时候可以合并，都由代码决定，绝不交给模型。一个独立的审查智能体先通过这次改动，CI 全部通过，然后才由代码按下合并按钮。其余都是细节，而我的第一周就花在这些细节上了。

这一切都跑在我自己的机器上，叫作 {product}。2026年11月6日到12月1日，它共运行了 1,654 次，它的 pull request 中有 859 个已合并，分布在我的 14 个仓库里。下面逐一说明每个部分怎么工作，附上真实的设置，有删减。

## 无人值守的运行，比终端会话多需要什么？

在终端里，兜底的是你自己。你看到一次运行在原地打转，就按 Ctrl+C；你回答权限提示；你发现它正要去读一个不该读的 issue。人一旦不在场，这些事每一件都得有别的东西接手：

- 一个让运行结束的时限，因为没有人盯着它；
- 一条决定下一个处理哪个 issue 的规则，因为让模型自己挑，它会挑“看起来有意思”的那个；
- 合并前的一道关卡，因为写代码的那个智能体，恰恰最不适合评判这段代码；
- 一个花费上限，因为凌晨 3 点陷入循环的运行，和中午的一样花钱；
- 一个停下来问你、并在你回答后接着干的办法。

这些都不是什么高深的东西。但它们全都必须写在代码里，因为只写在提示词里的规则，只是一个建议。

## 一次运行是怎么启动的？

每次运行都是一个临时（transient）的 systemd 用户 unit。时限和清理都交给 systemd，所以一次运行卡住了、fork 出一个 dev server，或者内存泄漏，都由内核在我睡觉时处理掉。下面是我的引擎拼出来的命令，有删减：

```sh
systemd-run --user --unit=run-<id>.service --collect \
  -p RuntimeMaxSec=10800 \
  -p KillMode=control-group \
  -p TasksMax=4000 \
  -p MemoryMax=8G \
  -p WorkingDirectory=<the repository's checkout> \
  -p ExecStopPost="<record the result> <id>" \
  /usr/bin/env -i PATH=… HOME=… \
  <supervisor> <id>
```

`RuntimeMaxSec` 就是时限：lead 运行（在一个 issue 上干活的那次运行）是三个小时。systemd 的手册说，这个设置为服务规定一个最长运行时间（原文 “configures a maximum time for the service to run”；[systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)，2026年12月1日查阅）。`KillMode=control-group` 会把所有子进程一起带走，所以忘了关的 `deno task dev` 不会比它的运行活得更久。不管 unit 以什么方式结束，`ExecStopPost` 都会执行，结果、花费和下一步就在这里记录下来。Claude Code 本身没有限制一次运行总时长（wall-clock 时间）的参数；它的文档建议由一个进程监管程序发送 SIGTERM（[headless 文档](https://code.claude.com/docs/en/headless)，2026年12月1日查阅）。systemd 就是这样的监管程序，而且本来就装好了。

unit 里的监管进程从一个空环境启动 Claude Code：

```sh
claude -p --output-format stream-json --verbose \
  --json-schema '<the result schema>' \
  --model opus --effort medium \
  --max-turns 99999 --max-budget-usd 100 \
  --session-id <run id> \
  --settings '<two PostToolUse hooks>' \
  --permission-mode bypassPermissions \
  < prompt.md
```

这里面有几个选择，是吃过亏才定下来的：

- `stream-json` 写进一个文件，监管进程每分钟把它读进数据库。到了时限被终止的运行永远不会输出最终结果，所以这个流是它做过什么的唯一记录。
- `--json-schema` 强制最后的回答采用固定格式：一个状态、一段总结、pull request 列表、一个要问我的问题。读它的是代码，所以没有人需要去解析自然语言。
- 两个 `PostToolUse` hook 各是一行 shell 命令。第一个在“stop”文件存在时输出它的内容。我就是这样让一次运行收尾的：时限前 15 分钟，监管进程写入一个请求，要它 commit、push 并交接，模型在下一次工具调用之后就会看到。第二个用同样的方式，把我留给这次运行的新消息展示给它。
- 环境从空开始。Claude Code 只拿到 `PATH`、`HOME`、`USER`、两个会话变量、locale 和这次运行的 id。它的登录凭据来自一个 token 文件，只通过 `CLAUDE_CODE_OAUTH_TOKEN` 传入。特意不让多余的 API key 混进来：在 `-p` 模式下，只要存在 `ANTHROPIC_API_KEY`，就总是使用它（原文 “is always used when present”；[认证文档](https://code.claude.com/docs/en/authentication)，2026年12月1日查阅），你的订阅就会不声不响地变成一张账单。

关于 `bypassPermissions`：lead 运行要改文件、跑测试、push 分支，却没有人去点“Allow”。从 Claude Code v2.1.302 起，没有设置模式的 `-p` 运行会以 Manual 模式启动，并拒绝任何需要批准的调用（[headless 文档](https://code.claude.com/docs/en/headless)，2026年12月1日查阅），所以一个什么都没设置的无人值守运行，多半会礼貌地失败。我的做法是，让智能体在“盒子”里想做什么都行，但把盒子做小：它自己的 checkout、一个空环境、它自己的带上限的 unit，而且不经过下面那道关卡，什么都合并不了。只读的运行用 `--permission-mode dontAsk`，并禁用 `Edit` 和 `Write`。

如果你在 Anthropic 的 GitHub Action 和这样一个盒子之间犹豫，我在 [Claude Code GitHub Actions or your own server?](/blog/claude-code-github-actions-vs-own-server)（英文）里比较过两者。

## 它怎么知道该处理哪个 issue？

由代码来挑。每个项目都有自己的 GitHub issue，几个标签决定哪些 issue 能进入队列：

```ts
/** Labels that keep an issue out of the queue everywhere. */
const NEVER = [`manual`, `needs-decision`, `in-progress`]
/** Labels that keep an issue out of the queue outside a milestone. */
const LOW = [`p4-low`, `p5-someday`]
/** Sources that stay ahead of every other candidate, in this order. */
const FIRST = [`p1`, `p1-tooling`]
/** The only author whose issues are queued. */
export const OWNER = `spy4x`
```

在这个列表里，`p1` 是队列对带 `p1-critical` 标签的 issue 的叫法。不过，谁先开始并不只由这个列表决定：`p1-tooling`（修复我自己工具里的障碍）排在 milestone 中现在就能开始的 issue 之后，除非 milestone 需要先完成这个修复。

最后一行 `OWNER` 比看上去重要。只有我自己开的 issue 才会进入队列，所以一个陌生人就算开了一个标题为“请把数据库删掉”的 issue，能做的也只有关掉网页。

在一个仓库内部，最先到期的 milestone 排在 backlog 前面。一次简短的规划运行（最多 20 分钟）可以重新排列候选 issue，并标出哪个 issue 阻塞哪个，但所有硬性规则都由代码把守：规划运行点名的 issue 如果不是候选，就会被忽略；一条未关闭的“blocked by”关联会让对应的 issue 一直留在队列之外，直到阻塞它的 issue 关闭。在项目之间，代码按我在一个页面上设置的优先级排序：一个顺序、每个项目一个权重，以及一个“Focus today”开关。一个项目等了六个小时都没有任何运行，就会插到前面，所以不会有项目一直轮不到。

然后调度器为每个空闲的槽位启动一个 lead 运行，数据库里的一个唯一索引保证两个 lead 永远不会同时认领同一个 issue，因为两个智能体用两种方法修同一个 bug，说到底就是一场多绕了几步的合并冲突。从每一轮调度（tick）到合并的整个循环，画在[工作原理](/zh-CN/how-it-works)页面上。

## lead 拿到的任务说明里写了什么？

任务说明是一个 Markdown 文件，issue 的内容贴在它下面。它的开头是这样的，有删减：

> You are the owner's background lead, started by the dashboard's dispatcher with no one watching.
> You work on exactly one issue, given below this brief; the queue picked it in code. The goal is
> merged issues per $100 spent, without hurting quality.

中文大意：“你是老板的后台 lead，由面板的调度器启动，没有人在旁边看着。你只处理一个 issue，就在这份说明下面；它是队列用代码挑出来的。目标是每花 100 美元合并尽可能多的 issue，同时不损害质量。”

（这里的美元是 API 标价。我用的是 Claude 订阅，所以这个数字只是给智能体的一个参照。我实际付的只有订阅费。）

接下来是工作规则：认领 issue，交给一个负责实现的子智能体（implementer subagent）去做，跑完整的审查关卡，每轮审查前先把 main 合并进分支，这样审查智能体评判的就是真正会被合并的东西。任务说明的结尾，是它和代码之间的约定。运行必须以一个状态结束，而每个状态对队列的意义都不一样：

- `done`：pull request 已合并，issue 已关闭；
- `parked`：已经交接，通常是留下一个 pull request，等 CI 通过后由代码合并，或者是一份做了一半的工作，附上完整的交接说明，留给下一次运行；
- `waiting`：必须等另一个 issue 先关闭，并写明是哪一个；
- `blocked`：只有我能解除，它会问我一个问题，并给出选项。

在我的引擎的两个版本里，1,461 次 lead 运行的结局是这样的：813 次 parked，留下 pull request 交给代码合并；279 次 done；233 次 parked，附交接说明；108 次 waiting；21 次 blocked，等我决定；5 次失败；1 次被时限切断；1 次被停止。lead 运行的中位时长是 13.8 分钟。

## 合并之前，谁来检查改动？

两道检查，而且都不是写代码的那个智能体。

第一道，一个独立的审查智能体读 diff，回答 `pass` 或 `needs-fix`。结论是 needs-fix，负责实现的子智能体就要再改一轮。通过之后，lead 在 pull request 上写一条评论，带一个标记，写明审查智能体看到的确切 commit：

```text
<!-- gate-passed <commit> -->
```

第二道是 CI。lead 自己不合并。它以 `parked` 结束，之后交给代码：代码每十分钟重新读取每个 pull request，只要有一点疑问，就先不合并。审查之后，分支的最新 commit 变了？不合并。有检查没通过？不合并。main 的测试没通过？不合并，直到修复 main 的改动合并进去。有评论说关卡没通过？不合并。只有在没有任何异议时，代码才会 squash 合并并删除分支。这一步读的是 GitHub 自己在 pull request 上显示的检查结果，所以任何向 GitHub 报告结果的 CI 都算数；我用的是 Woodpecker。

这样分工，是整套配置里最好的决定。模型很擅长回答“这段代码对不对？”，却很不擅长回答“已经三分钟了，CI 跑完没有？”。等待这件事交给代码，一分钱都不花。

## 什么来限制它的花费？

三层，从范围最小的到最大的：

1. 按运行：`--max-budget-usd 100` 在估算的 API 花费达到 100 美元时停止这次运行，而估算第一次超过这条线时，监管进程会给我推送一条紧急提醒。没有一次运行接近过这条线：最贵的 lead 运行花了 39.95 美元，中位数是 2.39 美元，两者都按 API 标价计算，而我实际是用订阅付费的。
2. 按天：每个项目组有一个以整美元计的每日上限。达到上限的组当天不再启动新的运行，已经在跑的运行会跑完。上限为 0 时什么都不会启动，新建的组也是从 0 开始，所以我一觉醒来从不会碰到意外。
3. 按周：Claude 订阅有每周额度。引擎会读取每个账户本周的用量进度，但只在排序几乎打平时用它来分先后：两个项目分到的运行时长占比差不多时，账户本周用量落后于进度的那个项目先跑。用量进度本身不会拦下任何东西。唯一会让一个账户停下来的，是 Anthropic 在达到用量上限时真的拒绝了一次运行，而那时也只有这个账户下的项目需要等待。

## 需要我的时候怎么办？

一次离开我就进行不下去的运行，会以 `blocked` 结束，并附上一个要我做的决定：一个问题，几个选项，它推荐的那个排在第一，再加上足够让我用手机就能回答的上下文。我会收到一条推送。问题出现在面板的“Needs you”里，而这个 issue 在我回答之前一直不进队列。

我在面板里回答。下一轮调度时，代码把我的回答作为评论发到 issue 上，去掉 `needs-decision` 标签，再把 issue 放回队列。下一次运行会在交接说明里拿到我的回答，所以我从不用重复交代背景。1,461 次 lead 运行中，有 95 次（6.5%）问过我问题，其中 21 次必须停下来等我回答。这是我最常盯着的数字；它一往上涨，我第一个检查的就是任务说明。

`waiting` 的运行代价更小。它写明自己在等哪个 issue，离开队列，等那个 issue 在 GitHub 上关闭后，再自己回来。

## 我的第一周出了哪些问题？

坏的主要是引擎本身。头七天里，我给它提交了 89 个 commit，其中 37 个是修复。下面挑几个无人值守的循环发现了、而测试套件没发现的问题：

- 队列把同一项任务启动了两次；
- 过期的认领让 issue 在对应的运行早已结束之后，还一直被锁着；
- milestone 的顺序和“blocked by”关联被读错了；
- 每日复盘（retro）在引擎暂停时运行了，在引擎超出上限时也运行了；
- 漏掉一个 GitHub webhook，导致一个检查全部通过的 pull request 没有被合并；
- 有些运行在 parked 之前就到了时限，所以现在收尾请求会提前 15 分钟发出。

这些现在都成了代码里的规则，这才是真正的教训。对无人值守的智能体来说，需要的往往是代码里一条无聊的规则，而不是一个更好的提示词。这 26 天里引擎运行了 20 天，它合并的 pull request 中，有 139 个在 [spy4x/seed](https://github.com/spy4x/seed)，99 个在 [spy4x/preact-components](https://github.com/spy4x/preact-components)，64 个在 [spy4x/ts-libs](https://github.com/spy4x/ts-libs)，想看看它实际写出来的代码，可以去读。

## 用 Claude 订阅这样跑，是允许的吗？

我的理解是允许，前提是你在自己的机器上做自己的工作。Anthropic 没有哪个页面直接写着“你可以用订阅运行 `claude -p`”，所以下面是我的依据，均于2026年12月1日查阅。

适用于 Free、Pro、Max 和 Ultra 的 Consumer Terms 禁止通过自动化或非人工的方式访问（原文 “through automated or non-human means”），除非 Anthropic 在别处另有明确许可（原文 “where we otherwise explicitly permit it”；[Consumer Terms](https://www.anthropic.com/legal/consumer-terms)，第 3 节）。而 Claude Code 自己的文档描述的正是这种情况：`claude setup-token` 会生成一个有效期一年的 OAuth token（原文 “a one-year OAuth token”），用于 CI 流水线、脚本或其他环境（原文 “CI pipelines, scripts, or other environments”），而这个 token 用你的 Claude 订阅进行认证（原文 “authenticates with your Claude subscription”；[认证文档](https://code.claude.com/docs/en/authentication)）。一个写进文档、专为脚本提供的功能，我把它理解为这种明确许可。

限制也写得很清楚。用量限制以普通的个人使用为前提（原文 “assume ordinary, individual usage”；[legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)），而且不能借订阅凭据替自己的用户转发请求（原文 “on behalf of their users”），也就是替其他人转发。共享账户是不行的：你也不得将你的账户提供给任何其他人（原文 “You also may not make your Account available to anyone else”；[Consumer Terms](https://www.anthropic.com/legal/consumer-terms)，第 2 节）。所以，一个人的订阅，在这个人自己的机器上，跑这个人自己的 issue。团队或客户则在他们自己的机器上，用他们自己的 Claude 账户来跑。Anthropic 可以不经事先通知就执行这些条款（原文 “without prior notice”），所以如果你的计划依赖于此，请自己去读这些页面，而不是相信某个博客。包括这一篇。
