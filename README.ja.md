<div align="center">

<img src="docs/images/icon.png" alt="" width="96" />

# Worktree Kanban

<strong>複数の AI エージェントをフローチャートで組み、要所は人が決めるボード。</strong><br />
Codex で実装して Claude でレビューし、直すところがあれば差し戻す。マージするかは人が決めます。

[紹介ページ](https://kazuya83.github.io/worktree-kanban/) · [ダウンロード](https://github.com/kazuya83/worktree-kanban/releases/latest)

[![Release](https://img.shields.io/github/v/release/kazuya83/worktree-kanban?label=release&color=3b5bfd)](https://github.com/kazuya83/worktree-kanban/releases/latest)
[![Platforms](https://img.shields.io/badge/platforms-Mac%20%7C%20Windows%20%7C%20Linux-52525B)](https://github.com/kazuya83/worktree-kanban/releases/latest)
[![Pipeline](https://img.shields.io/badge/pipeline-Codex%20%E2%86%92%20Claude%20%E2%86%92%20you-0891B2)](docs/images/en/feature-pipeline.gif)
[![Agents](https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Gemini%20%7C%20Cursor%20%7C%20OpenCode%20%7C%20Copilot%20%7C%20Amp%20%7C%20Pi%20%7C%20Droid-7C3AED)](https://github.com/kazuya83/worktree-kanban#readme)
[![License](https://img.shields.io/badge/license-FSL--1.1--ALv2-52525B)](LICENSE)

[English](README.md) · [日本語](README.ja.md) · [Español](README.es.md) · [Français](README.fr.md) · [简体中文](README.zh-CN.md)

</div>

<div align="center">

![デモ: 文章でフローを組み、Codex の実装を Claude がレビューして差し戻し、人がコマンドを承認し、差分を確かめてマージする](docs/images/ja/demo.gif)

</div>

AI コーディングエージェントの CLI（Claude Code / Codex CLI / Antigravity CLI / Gemini CLI / Cursor CLI / OpenCode / Copilot CLI / Amp / Pi / Droid）を、タスクごとに別々の git worktree で並列に動かし、カンバンボードで管理するデスクトップアプリです（Electron、Mac / Windows / Linux）。**1 つのリポジトリの中だけでなく、複数のリポジトリのタスクも同時に動かせます**。

![ボード: Todo・実行中・レビュー・完了の列。実行中のカードには、質問・承認待ち・作業中の状態が出ている](docs/images/ja/board.png)

## 0.3.0 の新しいところ

0.3.0 は大きな更新です。見た目を作り直し、エージェントが人を待っている時間とレビューにかかる時間を減らす機能をまとめて入れました。全部の変更は [リリースノート](https://github.com/kazuya83/worktree-kanban/releases/tag/v0.3.0) と [CHANGELOG](CHANGELOG.md#030) を見てください。

- **新しい見た目と手ざわり** — ダーク・ライトとも紺〜紫の配色にし、カードが持ち上がる・滑る・弾む動きと、タスクの完了・マージのお祝いの演出を足しました（控えめにしたり消したりできます）。
- **人の手が必要なものを1か所に** — 「承認と質問」の画面、「留守のあいだ」のまとめ、全部を探せる検索（⌘K / Ctrl+K）、人を待たせていた時間が分かるタイムライン、今は進めないタスクを置いておく「あとで」。
- **レビューを速く** — 差分の危ないところの印、変更の説明ツアー、差分の行への質問、完了の条件のチェックリスト、カードに出るテスト結果、変更の前と後の画面、エージェント自身による動作確認。
- **タスクの進め方を選べる** — 優先度と実行の順番、実装の前に計画を確かめる、タスクに合わせたモデル選び、見積もりと予算の上限、指示を書くときの `@` / `#` の差し込み、音声での指示。
- **マージで詰まりにくく** — マージキュー、base ブランチへの追いつき、同じファイルを触るタスクの衝突予告、不安定なテストの見分け。
- **リポジトリのことを覚える** — リポジトリの地図、「学んだこと」のメモ、設計の判断の記録（ADR）、改善タスクの提案。
- **初めての人への案内** — 最初の起動で道具の準備を確かめ、練習用のリポジトリで使い方を案内します。

## Worktree Kanban を選ぶ理由

- **エージェントをフローチャートで組む** — 文章で書くか手で描いたフローのとおりに、分岐・ループ・並列をたどりながら、工程ごとにエージェントが作業を引き継ぎます。
- **進み具合がひと目で分かる** — エージェントはピクセルアートのロボットになって、カードの上で働きます。編集中・コマンド実行中・承認待ち・レビュー待ちが動きで分かり、「進捗」タブでは TODO の旗が並ぶ道を進んで、終わるとゴールで跳ねます。
- **最後は人が決める** — マージや PR の前に差分を確かめられます。Claude Code なら、操作の承認もカードで行えます。
- **人を待たせる時間を減らす** — 全部のリポジトリの承認と質問を1つの画面に集めてキーボードで片付けられ、タスクがどこで待っていたかもタイムラインで分かります。
- **1 タスクに 1 つの worktree** — タスクごとに別々の git worktree とブランチで動くので、タスク同士や手元の作業ツリーとぶつかりません。
- **複数のリポジトリを同時に** — 最大 5 つのリポジトリをタブで開けます。タブを切り替えても、ほかのタスクは止まりません。「すべて」で、開いている全部のリポジトリのカードを、リポジトリごとの色を付けて1枚のボードで見られます。
- **いつもの CLI をそのまま** — Claude Code、Codex CLI、Antigravity CLI、Gemini CLI、Cursor CLI、OpenCode、Copilot CLI、Amp、Pi、Droid を、今のログインや設定のまま使えます。
- **Mac と Windows を相互に遠隔操作** — エージェントを動かす PC のボードを、別の PC からそのまま操作できます。承認、質問への回答、追加の指示、マージもできます。
- **手元で完結** — ボードの状態はこの PC に保存します。外部のサーバーは使いません。連携を設定したサービスとは、この PC から直接やりとりします。

## しくみ

```mermaid
flowchart LR
    C["クライアントの PC"] -- "SSH トンネル" --> B
    subgraph H["ホストの PC"]
        B["ボード"] --> W1["worktree とブランチ 1"] --> A1["エージェント CLI"]
        B --> W2["worktree とブランチ 2"] --> A2["エージェント CLI"]
        A1 --> R["リポジトリ"]
        A2 --> R
    end
    R -- "マージ / PR" --> O(("main"))
```

- **1 タスク = 1 worktree = 1 ブランチ**。リポジトリの隣の `<repo>.worktrees/<id>` に worktree を作り、`agent/<内容>-<id>` のブランチで作業させます。作業中のタスク同士や、手元の作業ツリーとはぶつかりません
- **エージェントは CLI をそのまま起動します**。Claude Code は `claude -p --input-format stream-json --output-format stream-json` で動かし、出力をログとしてカードに表示します。ログイン・モデル・`CLAUDE.md`・スキルは、ターミナルで使うときと同じものが使われます
- **承認は Claude Code の `--permission-prompt-tool`、Codex の `codex app-server`、Cursor・Gemini・OpenCode・Copilot の ACP（`cursor-agent acp` など）で受けます**。権限モードや `--allowedTools`（Worktree Kanban の設定の「許可しておくツール」）で自動で許可されない操作だけが、カードに「承認待ち」として出ます
- **終わったら、マージ（`--no-ff`）か PR / MR の作成（GitHub は `gh`、GitLab は API）で取り込みます**。マージ先のブランチは選べ、マージしたあとに origin へ push することもできます
- ボードの状態は Electron の userData フォルダの `board.json` に保存します。外部のサーバーは使いません

Claude Code 以外では、CLI によって使える機能が違います。カードでの承認は Codex・Cursor・Gemini・OpenCode・Copilot で、選択肢の質問は Codex と Cursor で使えます。btw は、Codex には作業を止めずに渡し、ACP で動く CLI（Cursor・Gemini・OpenCode・Copilot、アダプタがあれば Amp・Pi）では今の作業を止めて続きから渡します。金額は、ACP の CLI が知らせるときに出ます。Antigravity・Droid では、これらは使えません（詳しくは [docs/agents.ja.md](docs/agents.ja.md)）。

## 主な機能

### 進捗の見える化: ロボットの動きで、今どこまで進んだかが分かる
エージェントごとに、ピクセルアートのロボットが付きます。ロボットは今の作業を動きで見せるので、ログを読まなくても、どのタスクが何をしていて、どこであなたの手が必要かが、ボードを眺めるだけで分かります。

![カードのロボットが作業し、「進捗」タブでは TODO の旗が並ぶ道を進んで、完了するとゴールで跳ねる](docs/images/ja/feature-progress.gif)

- **カード**: 机に向かうロボットが、吹き出しで今の作業（ファイルの編集・コマンドの実行・コードの検索・Web の調べものなど）を見せます。承認や返事を待っているときはアンテナが点滅し、TODO の進み具合はマスのバーで出ます。TODO が 1 つ終わるたびに、そのマスから光が飛びます
- **「進捗」タブ**: TODO の旗が並ぶ道を、ロボットが今の TODO まで歩いて進みます。終わった旗は緑ではためきます。レビュー（あなたの確認待ち）ではゴールの手前で待ち、完了するとゴールで跳ねて紙吹雪が舞います。止まってしまったときは、頭の上に雨雲が出ます
- **あとどれくらいでレビュー待ちか**: 作業中のタスクには、カードのバーの横と「進捗」タブに「60%・あと約8分」のように、進み具合と残りの時間の見込みが出ます。進み具合は、エージェントの TODO があればその完了数から、なければエージェントが返事に書く `[[PROGRESS:数字]]`（指示にルールを足しています）から出します。設定の「タスク」で「エージェントに、作業を始めるときに必ず TODO リストを作ってもらう」をオンにすると（プロジェクトごと・既定はオフ）、小さな作業や追加指示でも TODO を作ってもらいます。、残りの時間は、ここまでにかかった時間と進み具合から割り出します。サブタスクの親のタスクと Pipeline では、終わったサブタスク・工程と今動いているものを合わせた全体の見込みを出します。レビュー待ちのタスクに追加指示を送ったときは、その追加指示の分について、もう一度レビュー待ちになるまでの進み具合と残りの時間を出します（前の実行で終わった TODO は使いません）
- ロボットの色はエージェント（Claude Code・Codex・Gemini など）ごとに違い、カスタムエージェントは設定した色になります
- OS で「視差効果を減らす」（動きを減らす）をオンにしているときは、動かさずに止まった絵で出します

### 承認と質問を1か所で片付ける

上の「承認と質問」のボタンで、全部のリポジトリのタスクの承認待ち・エージェントの質問・仕様の確認を古い順に並べます。キーボード（J / K で移動、Y で許可・回答、N で拒否、1〜9 で選択）で順に片付けられます。同じ種類のコマンドなど似た承認はまとめて表示され、一度に許可できます。

![承認と質問: 別々のリポジトリの「npm test」の承認2件が1つにまとまり、その下にエージェントの質問が並ぶ](docs/images/ja/inbox.png)

### タイムライン

メニューの「タイムライン」で、タスクを時間の流れ（24時間・3日・7日）に並べ、走っていた・順番待ち・承認や質問の答え待ち・レビュー待ちの時間を帯で見られます。人を待たせていた時間が長いタスクが上に出ます。

![タイムライン: タスクごとに、走っていた・承認待ち・レビュー待ちの帯と、人を待たせていた時間のまとめ](docs/images/ja/timeline.png)

### 別の PC から操作する（RC）
エージェントを動かしている PC（ホスト）のボードを、別の PC（クライアント）の Worktree Kanban から操作できます。Mac と Windows のどちらがホストでも、どちらがクライアントでもかまいません。クライアントでは、承認・質問への回答・追加の指示・マージなどを、ホストの画面と同じように使えます。

![別の PC からつなぎ、ホストのボードで承認する](docs/images/ja/feature-remote.gif)

- ホストのアプリは `127.0.0.1` だけで待ち受けます。クライアントのアプリが `ssh -N -L` でトンネルを張ってつなぐので、ホストで必要なのは SSH サーバーだけです。外出先からつなぐときは Tailscale などを使います
- SSH は鍵で入ります。クライアントの「RC設定」で ed25519 の鍵（`~/.ssh/agent-kanban_ed25519`）を作り、公開鍵をホストの「RC設定」で登録します
- 初回は、ホストに出る 6 桁のコードでペアリングします。2 回目からは、保存したトークンで、前回の接続先につなぎ直します

![クライアントの RC設定（SSH の接続先・鍵）](docs/images/ja/rc-settings.png)

![クライアントから、ホストのボードを操作しているところ（上部に「遠隔操作中 → SSH 100.101.102.103」）](docs/images/ja/rc-client.png)

手順と、つながらないときの直し方は [docs/remote.ja.md](docs/remote.ja.md) にあります。

### スマホから使う
外出先から、スマホのブラウザ（iPhone の Safari・Android の Chrome）でボードを見て、タスクを作る・追加の指示を送る・承認する・質問に答える、ができます。スマホにアプリを入れる必要はありません。

- PC のアプリが [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)（`cloudflared`。無料）を起動して、HTTPS の URL を作ります。ルーターのポート開放は要りません。アカウントなしの Quick Tunnel と、URL が変わらない名前付きトンネルを選べます
- 上部の「スマホ」で「スマホをつなぐ」を押し、出た QR コードをスマホで読み取ってつなぎます。トークンは 30 日で切れ、つないだスマホはいつでも無効にできます
- マージ・PR・設定の変更は、スマホからはできません。エージェントはいつも PC で動き、使えるのは PC のアプリを開いている間だけです

手順と、つながらないときの直し方は [docs/mobile.ja.md](docs/mobile.ja.md) にあります。

### ほかのツールから使う（CLI・MCP）
エージェントや外のスクリプトから、タスクを作る・状態を見る・操作する（開始・承認・回答・マージ・PR・削除・Pipeline の起動）ができます。

- `wtk` はシェルやスクリプトから使うコマンドです（`wtk create "ログインの不具合を直す" --start`、`wtk tasks`、`wtk merge <id>`）。設定の「CLI・MCP」から入れます
- `wtk mcp` は MCP サーバーです。Claude Code などのエージェントが、自分でボードを操作できます
- アプリが動いていなければ、wtk が常駐モードで起動します。ほかの PC からも、使い捨てのコードでペアリングすれば、SSH トンネル越しに使えます

詳しくは [docs/cli.ja.md](docs/cli.ja.md) にあります。

このほか、カードの状態（列）のドラッグ&ドロップでの変更、実行中のエージェントへのメッセージ（btw）、画像・ファイルの添付、競争（複数のエージェントに同じタスクを解かせる）、Windows での WSL のリポジトリにも対応しています。使い方は [docs/usage.ja.md](docs/usage.ja.md) にまとめています。

### Pipeline: 文章でフローを組み、それに沿ってタスクを動かす
「Codex で実装して Claude でレビューし、直すところがあれば実装に戻す」のように文章で書くと、エージェントがフローチャートを組み立てます。タスクを作るときにその Pipeline を選ぶと、分岐やループのとおりに、工程ごとにエージェントが作業を引き継ぎます。フローチャートは手で直すこともできます。

![文章でフローを組み、新しいタスクで選んで、レビューの結果で実装に戻りながら工程が進む](docs/images/ja/feature-pipeline.gif)

くわしくは [docs/agents.ja.md](docs/agents.ja.md) を見てください。

### サブタスク
大きなタスクは、エージェントがサブタスクに分けることを提案します。親のブランチから分けて並列・順番に進め、終わったものから親のブランチにマージします。サブタスクだけ開始することもできます。GitHub・GitLab・Linear・Jira のサブIssue にも対応しています。

![分ける提案を受け入れ、サブタスクが動いてマージされていく](docs/images/ja/feature-subtasks.gif)

### 完了まで自動で進める
プロジェクトの設定で「タスクを作ったら、完了まで自動で進める」をオンにすると、人が答えるのは仕様の確認の質問だけになります。そのあとは承認・質問で止まらずに、テスト・別のエージェントのレビュー・PR・CI を通して自動でマージします（CI がなければ PR を作ったらそのままマージ）。直しきれない・コンフリクトしたときは止めて知らせ、「自動を再開」で続きから進められます。初期値はオフです（[docs/usage.ja.md](docs/usage.ja.md)）。

### 複数のリポジトリを並列に動かす
リポジトリはタブで開きます（5 つまで）。タブを切り替えても、ほかのリポジトリのタスクは止まらずに動き続けます。開いていないタブには、**動いているタスクの数**（青）と、**承認・質問などであなたの対応を待っているタスクの数**（橙）が出るので、どのリポジトリで手が必要かがタブだけで分かります。同時に動かすタスクの数の上限（設定の「同時に動かす数」）は、すべてのリポジトリで共有します。タブが2つ以上あるときは、タブの左の **「すべて」** で、開いている全部のリポジトリのカードを1枚のボード（Todo・実行中・レビュー・完了）にまとめて見られます。カードにはリポジトリごとの色が付き、あなた待ちのもの・優先度の高いものが上に並びます。カードの上で優先度を変えられ、順番待ちのカードには全部のリポジトリを通した順番が出ます。カードを押すと、そのリポジトリのタブで開きます。タイムラインも、全部のリポジトリをまとめて見られます。

![リポジトリのタブを切り替える。ほかのタブのタスクは動き続ける](docs/images/ja/feature-repos.gif)

![3 つのリポジトリをタブで開いているところ。開いていないタブに、動いているタスクの数と、対応を待っているタスクの数が出ている](docs/images/ja/repo-tabs.png)

タブの「＋」か、開いているタブを押すと、最近開いたリポジトリから選べます。URL からのクローンや、新しいリポジトリの作成もここからできます。

git で管理していないフォルダ（動画づくりなど、コード以外の作業）も開けます。そのときは worktree を作らずにフォルダの中で直接タスクを動かし、終わったら「完了にする」で完了にします（詳しくは [docs/usage.ja.md](docs/usage.ja.md)）。

![リポジトリを選ぶダイアログ（最近開いたリポジトリと、タブで開いているもの）](docs/images/ja/repo-switch.png)

### 承認
許可が必要な操作は、実行しようとしているコマンドと入力の全文をカードと詳細パネルで確かめてから、許可・拒否・このタスクでは常に許可、のどれかを選べます。拒否するときは、理由をエージェントに返せます。

![コマンドの全文を確かめて承認する](docs/images/ja/feature-approval.gif)

<details>
<summary>画面を見る</summary>

![承認待ちのカードと詳細パネル](docs/images/ja/detail-permission.png)

</details>

### 外部サービスとの連携（GitHub・GitLab・Linear・Jira・Slack）

Issue からタスクを作り、状態を同期できます。Slack には通知を投稿でき、Slack からタスクを始めたり、承認や回答をしたりすることもできます。

| サービス | タスクの元にする入力 | PR / MR の本文 | 状態の同期 | 接続に必要なもの |
| --- | --- | --- | --- | --- |
| GitHub | `21, 22, 24` | `Closes #21` | GitHub Projects の Status | `gh` |
| GitLab | `12`、`group/project#12`、URL | `Closes #12` | ラベルと Issue の開閉 | 接続先の URL、Personal Access Token（`api`） |
| Linear | `ENG-123`、URL | `Ref ENG-123 <URL>` | ワークフローの状態 | API キー |
| Jira | `ABC-123`、URL | `ABC-123 <URL>` | トランジション | 接続先の URL、API トークンとメールアドレス（Cloud）か Personal Access Token（Data Center） |

Issue のタイトル・本文・コメントから指示を作り、1 Issue につき 1 枚のカードを作ります。ブランチ名は `agent/issue-21-…` のようになります。サブIssue は 4 つのサービスすべてで、Issue へのコメントの書き戻しは GitLab・Linear・Jira で使えます。

- **GitLab**: gitlab.com とセルフホストに対応します。origin が接続先の GitLab のものなら、`gh` の代わりに API で MR を作り、マージ・コンフリクト・パイプラインの結果を確かめます
- **Linear・Jira**: 扱うのは課題だけです。PR / MR はリポジトリのホストで作ります。Jira は Cloud と Data Center に対応します
- **Slack**: 完了・失敗・確認待ちを通知します。許可した Slack ユーザーが、対応を書いたチャンネルでメンションか /コマンドを使うと、タスクを始められます。通知のボタンで、承認と質問への回答もできます。初期状態では誰もできません。Socket Mode を使うのでポートの開放は要りませんが、動くのはアプリを開いている間だけです

設定のしかた:

1. 「設定」→「連携」で接続先とトークンを入れて保存します。トークンは OS の安全な保存先の鍵で暗号化します
2. 「設定」→「Issue 連携」の「使う課題管理サービス」で、プロジェクトごとに選びます
3. 「新しいタスク」の Issue のタブに、番号や URL を入れます

Slack アプリの作り方と、サービスごとのくわしい動きは [docs/integrations.ja.md](docs/integrations.ja.md) にあります。

![Issue の番号を入れて、Issue ごとのカードを作る](docs/images/ja/feature-issue.gif)

<details>
<summary>画面を見る</summary>

![Issue からタスクを作るダイアログ](docs/images/ja/issue-dialog.png)

</details>

### エージェントからの質問
Claude Code が `AskUserQuestion` で質問すると、カードが「質問」になり、回答フォームが出ます。複数選択と自由入力（その他）にも対応しています。

![エージェントの質問に選択肢で答える](docs/images/ja/feature-question.gif)

<details>
<summary>画面を見る</summary>

![質問の回答フォーム](docs/images/ja/question.png)

</details>

### worktree と差分
「worktree」タブには、ブランチのコミット、未コミットの変更、ベースとの関係、同じリポジトリのほかの worktree が出ます。「差分」タブでは、変わったファイルをフォルダごとのツリーで選んで、ファイルごとに差分を見られます。

![差分を確かめてマージする](docs/images/ja/feature-merge.gif)

<details>
<summary>画面を見る</summary>

![worktree タブ](docs/images/ja/worktree.png)

![差分タブ](docs/images/ja/diff.png)

</details>

### 会話
「会話」では、タスク（worktree）を作らずに、リポジトリについてエージェントに質問できます。返事は Markdown で表示します。作業させたくなったら「タスクにする」で、その会話の続きとしてタスクにできます。

![タスクを作らずに相談し、続きをタスクにする](docs/images/ja/feature-chat.gif)

<details>
<summary>画面を見る</summary>

![会話](docs/images/ja/chat.png)

</details>

### ターミナル

アプリの中でシェルを開けます。タスクの「ターミナル」タブはそのタスクの worktree で開き、上の「ターミナル」ボタン（Ctrl + `）は、タスクと関係なく使えるシェルを画面の下のパネルにいくつでも開きます。タブを切り替えたりパネルを隠したりしても、閉じるまでシェルは動いたままです。遠隔操作中はホストでシェルが動き、許可すればスマホからも使えます。

### 通知
承認待ち・質問・回答待ち・レビュー待ち・完了は、右上のベルのアイコンに通知が溜まり、デスクトップ通知も出ます。通知を押すと、そのタスクが開きます。Slack に投稿することもできます（上の「外部サービスとの連携」）。

![通知から、対応が必要なカードを開く](docs/images/ja/feature-notifications.gif)

<details>
<summary>画面を見る</summary>

![通知](docs/images/ja/notifications.png)

</details>

### コンフリクトの解消
マージでコンフリクトが起きると、カードが「コンフリクト」になります。ベースのブランチをタスクのブランチに取り込んだうえで、エージェントに解消させるか、自分でエディタで直すかを選べます。どちらの方法でも、ベースのブランチはマージするまで変わりません。

![コンフリクトをエージェントに解消してもらい、マージする](docs/images/ja/feature-conflict.gif)

<details>
<summary>画面を見る</summary>

![コンフリクトの解消](docs/images/ja/conflict.png)

</details>

### スキルと過去の会話
タスクを作るときに、Claude Code のスキルを 1 つ選べます（`/スキル名` として渡します）。過去の Claude Code の会話（セッション）を選んで、その続きから始めることもできます。

![スキルと過去の会話を選んでタスクを作る](docs/images/ja/feature-skills.gif)

<details>
<summary>画面を見る</summary>

![新しいタスク（スキルと会話を選んだところ）](docs/images/ja/new-task.png)

</details>

### タスクスケジューラ

トップバーのメニューから「タスクスケジューラ」に切り替えると、決めた日時（1回だけ・毎時・毎日・毎週・毎月）にタスクを作って動かすスケジュールを、カードで管理できます。カンバンのタスクからそのままスケジュールに登録でき、スケジュールから今すぐタスクを作ることもできます。アプリを起動しているあいだだけ動きます（詳しくは [docs/usage.ja.md](docs/usage.ja.md)）。

![毎朝の依存関係チェックを登録し、今すぐ実行して、結果をボードで確かめる](docs/images/ja/feature-scheduler.gif)

## 必要なもの

- git
- 使うエージェントの CLI（Claude Code / Codex CLI / Antigravity CLI / Gemini CLI / Cursor CLI / OpenCode / Copilot CLI / Amp / Pi / Droid のどれか）。ログインを済ませておきます
- GitHub の Issue・PR の機能を使うときは `gh`（アプリから入れることもできます）
- GitLab・Linear・Jira・Slack の連携を使うときは、それぞれのトークン。保存には OS の安全な保存先が必要です（Linux では GNOME Keyring や KWallet など）。GitLab のリポジトリの Issue・MR に `gh` は要りません

## インストール

**Mac / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/kazuya83/worktree-kanban/main/install.sh | bash
```

**Windows**（PowerShell）

```powershell
irm https://raw.githubusercontent.com/kazuya83/worktree-kanban/main/install.ps1 | iex
```

同じコマンドで、最新版へのアップデートもできます。アプリの「設定」→「アプリの更新」の「新しいバージョンに更新」からも更新でき、「新しい版が出たら自動で更新する」にチェックを付けると、タスクが動いていないときに自動で入れ替えて起動し直します。バージョンの指定・アンインストール・ファイルからのインストール・初回起動の警告は [docs/install.ja.md](docs/install.ja.md) を見てください。

## 使い方

1. 「リポジトリを選ぶ」で、作業させる git リポジトリを選びます（URL からのクローンや、新しく作ることもできます）
2. 「新しいタスク」で指示を書いて作成します
3. 承認待ちになったら、カードで許可します
4. レビュー列に移ったら、差分を確かめて「マージ」か「PR を作成」を押します

## ドキュメント

| ドキュメント | 内容 |
| --- | --- |
| [画面と使い方](docs/usage.ja.md) | 承認・質問・仕様の確認・タスクスケジューラ・スキル・会話・btw・マージ / PR・Issue のステータス・通知・コンフリクトなど、機能ごとの使い方 |
| [エージェントとオーケストレーション](docs/agents.ja.md) | Claude Code / Codex / Antigravity / Gemini / Cursor / OpenCode / Copilot / Amp / Pi / Droid の違い、Pipeline・競争 |
| [設定](docs/settings.ja.md) | プロジェクト別の Dev Container 設定（実験的）。信頼できるリポジトリでのみ有効にしてください。コンテナが隔離境界となり、内部では Codex のサンドボックスが無効になります。plan は使用できず、acceptEdits では承認の確認が減る場合があります。コンテナ内のコードはプロジェクトのログイン用ボリュームにアクセスできます。セットアップ・後片付け・実行スクリプトと補助 AI 呼び出しはホストで動きます。 |
| [連携](docs/integrations.ja.md) | GitLab・Linear・Jira・Slack の設定、できることとできないこと |
| [遠隔操作](docs/remote.ja.md) | 別の PC から SSH トンネルでボードを操作する手順と、つながらないときの直し方 |
| [スマホから使う](docs/mobile.ja.md) | 外からスマホのブラウザでボードを操作する手順（Cloudflare Tunnel）と、つながらないときの直し方 |
| [CLI と MCP](docs/cli.ja.md) | `wtk` と MCP サーバーで、スクリプトやエージェントからタスクを作る・操作する（ほかの PC からも） |
| [常駐モード](docs/headless.ja.md) | ウィンドウを開かずに動かし続ける（Linux のサーバーでも）。スケジューラ・Slack・Issue の監視・遠隔操作のホスト |
| [インストール](docs/install.ja.md) | インストール・アップデート・アンインストール、Windows で WSL のリポジトリを使う |
| [開発者向け](docs/development.ja.md) | ソースから動かす・ビルド・リリース・アプリのしくみ・テスト |
| [Vibe Kanban から移る方法](https://kazuya83.github.io/worktree-kanban/migrate-from-vibe-kanban.ja.html) | Vibe Kanban に起きたこと・引き継げるもの・移行の手順 |
| [Conductor から移る方法](https://kazuya83.github.io/worktree-kanban/migrate-from-conductor.ja.html) | Conductor に起きていること・Cloud のデータの書き出し・引き継げるもの・移行の手順 |

## 連絡先

- **GitHub**: [@kazuya83](https://github.com/kazuya83)
- **メール**: [kzy83ishi15@gmail.com](mailto:kzy83ishi15@gmail.com)
- **Issues**: [worktree-kanban/issues](https://github.com/kazuya83/worktree-kanban/issues)（不具合・機能のご要望）

## ライセンス

[Functional Source License 1.1（FSL-1.1-ALv2）](LICENSE) で公開しています。競合する商用の製品・サービスにする場合を除いて、利用・改変・再配布ができます。各版は、公開から2年後に Apache License 2.0 でも使えるようになります。
