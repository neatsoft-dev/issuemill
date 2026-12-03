# 各チャネル向けテキスト：Claude Code をヘッドレスで無人運用して GitHub の Issue を処理する

Hacker News と Reddit は英語圏の場なので、日本語版では Zenn とはてなブックマークに置き換えます。Zenn には claudecode のトピックがあり、Claude Code を使う日本の開発者が実際の設定付きの技術記事を読み書きしています。ただし Zenn には転載元を示す canonical リンクを設定する仕組みがないので、全文を載せると、検索で原文より上に出るおそれがあります。そこで要点だけをまとめた短い「技術記事（Tech）」を載せ、最後に原文へのリンクを置きます。リンクだけの投稿は宣伝と受け取られるので、まとめは単体で読める内容にします。Qiita も同じ読者層ですが、同じ内容を2か所に載せるより、1か所に絞ります。はてなブックマークは日本の技術者が記事を見つけて広める場なので、100文字以内のコメントとタグを付けてブックマークします。

## X

Claude Code をヘッドレスで無人運用し、GitHub の Issue に取り組ませたリードの実行1,461回のうち、私に質問してきたのは95回。構成は、期限付きの systemd ユニット、コードが選ぶ Issue、マージ前のレビュアーエージェントと緑の CI。

https://<site>/ja/blog/claude-code-headless-mujin-unyou?utm_source=x

## LinkedIn

Claude Code に GitHub の Issue を無人で処理させ始めた最初の1週間、私はその周りのエンジンに89回コミットしました。そのうち37回が修正です。

壊れたものの例です。キューが同じ項目を2回起動した。古い担当の記録が Issue をロックしたままにしていた。GitHub の Webhook を1つ取りこぼし、チェックが緑のプルリクエストがマージされなかった。実行が引き継ぎの前に期限に達していた。

どれもコードのルールになりました。教訓はそれに尽きます。無人のエージェントには、よりよいプロンプトよりも、コードに書いた退屈なルールが必要になる場面のほうがずっと多いのです。

26日間で1,654回の実行を行い、実行が作ったプルリクエストのうち859件がマージされました。構成をすべて書きました。systemd ユニット、次の仕事を決めるラベル、指示書、レビュアーの関門、1日の上限、そして Claude のサブスクリプションでこれが許されているかどうか。

https://<site>/ja/blog/claude-code-headless-mujin-unyou?utm_source=linkedin

## Zenn

**タイトル：** Claude Code をヘッドレスで無人運用して GitHub の Issue を処理する：systemd とレビュアーの関門

**種類：** 技術記事（Tech）

**トピック：** claudecode, systemd, github, ai, devops

**形式：** 記事全文ではなく、下の本文だけの短いまとめ記事にします。最後に原文へのリンクを置きます。

**本文：**

1台のマシンで、自分の GitHub の Issue に `claude -p` を26日間取り組ませました。実行1,654回、マージされたプルリクエスト859件です。うまくいった理由を短くまとめます。

- 各実行は一時的な `systemd-run --user` ユニットで、`RuntimeMaxSec=10800`、`KillMode=control-group`、`MemoryMax=8G`、`TasksMax=4000` を付けています。Claude Code 自体には経過時間の上限がなく、ドキュメントはプロセススーパーバイザーを挙げています。systemd はまさにそれです。
- Claude Code は空の環境から起動します。`-p` モードでは `ANTHROPIC_API_KEY` があるとサブスクリプションより優先されるので、環境を空にしておけば、紛れ込んだキーで API の請求が来ることはありません。
- 次の Issue はラベルからコードが選びます（`p1-critical` が最初、`manual` / `needs-decision` / `in-progress` は対象外、`p4-low` はマイルストーンの中だけ）。キューに入るのは私が作った Issue だけです。
- 実行は JSON スキーマに沿った回答で終わります。`done`、`parked`、`waiting`、`blocked` のどれかで、それを読むのはコードです。
- 別のレビュアーエージェントが特定のコミットを合格にします。実行自身はマージしません。あとでコードがプルリクエストを読み直し、head がまだそのコミットで、すべてのチェックが緑のときだけマージします。
- `PostToolUse` フックが stop ファイルの内容を表示します。これで、期限の15分前に実行へまとめを頼みます。

リードの実行1,461回の所要時間の中央値は13.8分で、95回（6.5%）が私に質問しました。最初の1週間は、ほとんどがエージェントの周りのループの修正でした。89回のコミットのうち37回が修正です。

**記事の最後：** systemd ユニットとコマンドの全体、指示書、上限、最初の1週間で壊れたもの、Anthropic の規約の引用は、原文に載せています。

https://<site>/ja/blog/claude-code-headless-mujin-unyou?utm_source=zenn

## はてなブックマーク

**コメント：** Claude Code をヘッドレスで無人運用し、GitHub の Issue を処理する構成。systemd の期限、コードが選ぶ Issue、マージ前のレビュアー。26日でマージ859件。

**タグ：** Claude Code, systemd, GitHub, AI, 開発

https://<site>/ja/blog/claude-code-headless-mujin-unyou?utm_source=hatena

## Telegram

Claude Code が夜な夜な私の GitHub の Issue を処理して26日、マージされたプルリクエストは859件です。

笑えるのは、最初の1週間で私がその周りのエンジンに89回コミットし、37回が修正だったことです。同じ項目を2回起動するキュー、残ったままの担当の記録、引き継ぎの前に期限に達する実行。

構成をすべて書きました。systemd ユニット、ラベル、レビュアーの関門、そしてサブスクリプションで動かすことについて Anthropic の規約が何と言っているか。

https://<site>/ja/blog/claude-code-headless-mujin-unyou?utm_source=telegram
