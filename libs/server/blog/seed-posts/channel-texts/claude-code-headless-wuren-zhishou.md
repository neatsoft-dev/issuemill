# 社交媒体文案：让 Claude Code headless 无人值守处理 GitHub issue

Hacker News 和 Reddit 都是英文社区，英文版已经发在那里，所以中文版换成掘金：掘金是中文开发者读长篇技术文章的平台。掘金上只有一个链接的文章读起来像自我推销，所以整篇文章发在掘金上，原文链接放在文末。

## X

1,461 次 Claude Code headless 无人值守的 lead 运行，处理的是我自己的 GitHub issue，其中 95 次问了我问题。做法：每次运行一个带时限的 systemd unit，由代码挑 issue，审查智能体和 CI 都通过才合并。

https://<site>/zh-CN/blog/claude-code-headless-wuren-zhishou?utm_source=x

## LinkedIn

让 Claude Code 无人值守处理我的 GitHub issue 的第一周，我给套在它外面的引擎提交了 89 个 commit，其中 37 个是修复。

举几个例子：队列把同一项任务启动了两次。过期的认领让 issue 一直被锁着。漏掉一个 webhook，导致一个检查全部通过的 pull request 没有合并。有些运行在交接之前就到了时限。

这些问题后来每一个都变成了代码里的一条规则。全部的教训就是这一条：无人值守的智能体，需要代码里无聊规则的时候，远比需要一个更好的提示词的时候多。

26 天里，它运行了 1,654 次，它的 pull request 中有 859 个已合并。我把整套配置写了下来：systemd unit、决定下一个做什么的标签、任务说明、审查关卡、每日上限，以及用 Claude 订阅这样跑是否允许。

https://<site>/zh-CN/blog/claude-code-headless-wuren-zhishou?utm_source=linkedin

## 掘金

**标题：** Claude Code headless 无人值守处理 GitHub issue：systemd 时限、代码挑 issue 和审查智能体，26 天实录

**分类：** 人工智能

**标签：** Claude、AI编程、Linux、DevOps

**形式：** 整篇文章发在掘金上，而不是只发一个链接，因为只有链接的文章在掘金读起来像自我推销。开头用下面的摘要，接着是文章全文，文末附原文链接。

**摘要：**

26 天里，`claude -p` 在一台机器上无人值守地处理我自己的 GitHub issue：1,654 次运行，859 个合并的 pull request。每次运行是一个带 3 小时时限、8 GB 内存上限和 4,000 个进程上限的 systemd unit；下一个 issue 由代码按标签和优先级挑选；一个独立的审查智能体通过确切的 commit，CI 全部通过后，才由代码合并。文章还写了花费的三层限制、第一周坏掉的东西，以及 Anthropic 的条款对用订阅这样跑是怎么说的。

**文末：** 原文发在我的网站上，内容相同：
https://<site>/zh-CN/blog/claude-code-headless-wuren-zhishou?utm_source=juejin

## Telegram

Claude Code 已经在夜里处理我的 GitHub issue 26 天了：859 个合并的 pull request。

好笑的是：第一周我给套在它外面的引擎提交了 89 个 commit，其中 37 个是修复。比如队列把同一项任务启动了两次、过期的认领一直锁着 issue、运行还没交接就到了时限。

我把整套配置写了下来，包括 systemd unit、标签、审查关卡，以及 Anthropic 的条款对用订阅这样跑是怎么说的：

https://<site>/zh-CN/blog/claude-code-headless-wuren-zhishou?utm_source=telegram
