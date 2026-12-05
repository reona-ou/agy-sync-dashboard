# Antigravity Sync Dashboard (`agy-sync-dashboard`)

[简体中文](README.md) | [English](README.en.md) | [日本語](README.ja.md)

Antigravity ネイティブ右サイドバー（補助ペイン）プラグインです。ローカルの `~/.gemini/antigravity` SQLite 会話データベース（読み取り専用）とローカル `language_server` RPC クォータを直接読み取り、**Syncthing / クラウド共有フォルダ** または **WebDAV（Jianguoyun / Alist / Nextcloud 等）** 経由で複数端末のスナップショットを安全に交換し、**マルチデバイス合算統計（本日 / 14日間推移 / 累計 / モデル別 / 最近の会話 / 5時間・週間枠の残量予測）** を表示します。日本語 / 簡体字中国語 / 英語の3言語に対応した設定画面を内蔵しています。

## 主な特徴

- **ネイティブサイドバー統合**：Antigravity プラグインおよび Sidecar 仕様（`SIDECAR_UI_ENTRYPOINT_AUX_PANE`）に準拠し、`app.asar` の改変や DOM 注入を行いません。
- **アクティブな会話コンテキスト表示**：実行中のすべての会話（待機中は最新の会話へフォールバック）のコンテキスト上限（`maxContextTokens`）と現在の使用量（API 実測の `promptTokens + responseTokens`、生成中はローカル推定値へフォールバック）を一覧でリアルタイム表示。複数会話の同時実行時も順序を固定してチラつきを防ぎ、使用率に応じたプログレスバーと残量を表示します。
- **期間別集計＆クロスフィルタリング**：**デバイス** と **モデル** タブで `5h` / `今日` / `7d` / `累計` の 4 期間集計に対応（15 分粒度 `bySlotModel` スライス＋旧スナップショットへのフォールバック）。使用量のあるモデルでのデバイス絞り込みやデバイス別のモデル表示、さらに `High` / `XHigh` / `Medium` / `Low` など推論ティアの識別にも対応しています。
- **視覚階層＆カスタムコントロール設計（純 CSS・依存関係ゼロ・ビルド不要）**：Midnight Nocturne（ダーク）と Opal Pearl（ライト）の 2 テーマに加え、`color-mix(in oklab, ...)` サーフェストークンと `@supports (appearance: base-select)` によるカスタムドロップダウンを採用。14 日トレンドは平方根スケール＋ピーク/中位ガイドラインを備え、コントラストは WCAG AA（4.5:1 以上）、`prefers-reduced-motion`・`forced-colors`・幅 200px までの狭いペインに対応しています。
- **Python / Conda 不要のシンプル構成**：インストーラ（`install.ps1` / `install.sh`）およびライフサイクル管理 CLI（`manage.mjs`）もすべて標準 Node.js のみで動作し、Antigravity 同梱の Node（`agy-node` / `v22.5+`）を自動再利用するため、システム Python・Conda・外部パッケージ（`node_modules`）は一切不要です。
- **日 / 中 / 英 3言語対応（`ja` / `zh-CN` / `en`）**：フロントエンド UI、設定項目、OS ネイティブフォルダ選択ダイアログまで3言語に対応し、設定画面からリアルタイムに切り替え可能です。
- **ビジュアル設定画面を内蔵（初期状態はすべて空欄）**：初回インストール時は個人パス・端末名上書き・WebDAV 認証情報を一切プリセットせず、安全な **ローカルのみ** モードで起動します。サイドバーの **設定** タブ（または `http://127.0.0.1:17920/settings`）でいつでも設定できます：
  - **同期フォルダ（Syncthing / クラウドドライブ）**：OS 標準のフォルダ選択ダイアログ呼び出しと読み書きテストに対応。
  - **WebDAV クラウド同期**：依存ライブラリ不要の WebDAV クライアントとテンプレート（Jianguoyun / Alist / Nextcloud）を内蔵。接続テスト、リモートフォルダ自動作成、パスワード保護（空欄維持）に対応。
  - **フォルダ + WebDAV の同時併用**、またはオフライン時の **ローカルのみ** モード。
  - **自動更新間隔のカスタマイズ**：`3秒 – 86400秒` で設定可能。ローカル DB / 同期フォルダのファイル監視（Watcher）と軽量 `/api/version` ハートビートにより低負荷でリアルタイム更新します。
- **5時間枠 / 週間枠の残量＆持続時間（Runway）予測**：モデルファミリー別（Gemini / Claude & GPT / Argon）に今周期・前周期の複数端末合計消費量を集計し、推定残量トークン数と消費速度に基づく持続予測を算出します。
- **外部ランタイム依存ゼロ**：Antigravity 同梱の Node.js（`node:sqlite` + 標準 `fetch`）のみで完結し、`npm install` や Python / Conda 環境構築は不要です。
- **端末別ファイル追記方式（上書き競合なし）**：
  - 各端末は自身の `devices/<deviceId>.json` のみを書き込みます（フォルダ同期時は `.syncthing.*.tmp` によるアトミックリネーム、WebDAV は `PUT` + ETag キャッシュ）。
  - 一時ファイルや `.sync-conflict` ファイルを自動除外し、ローカル重複（`responseId` / `messageId`）も排除します。
- **ターン終了時の自動同期**：`Stop` Hook（`hooks/on-stop.mjs`）を内蔵し、会話ターン終了ごとにバックグラウンド同期を自動トリガーします。

---

## 動作要件

1. **Antigravity デスクトップクライアント**（Node.js `v22.5+` / `v24+` 同梱。Antigravity 未使用環境で単独実行する場合はシステム Node.js `v22.5+`）
2. **Syncthing / クラウド共有フォルダ または WebDAV サーバー**（任意：未設定でも **ローカルのみ** モードで動作します）

---

## 🤖 AI Agent ワンクリック導入プロンプト（そのままコピー可能）

新しい端末で AI Agent にセットアップを任せる場合は、以下のプロンプトをそのままコピーして送信してください。Python / Conda 環境を一切使わず（Antigravity 同梱の Node またはシステム Node.js `v22.5+` を再利用）、**個人設定はすべて空欄のまま**安全に導入・テストまで完了します：

```text
agy-sync-dashboard プラグインを以下の手順とルールに従ってセットアップしてください：
1. Python / Conda 環境は作成・使用しない：本プラグインの導入と実行はすべて標準 Node.js（Antigravity 同梱の `agy-node` またはシステム Node.js 22.5+）のみで完結します。Python / Conda 環境やグローバルパッケージの追加は不要です。
2. ローカルディレクトリへリポジトリをクローン（既存の場合は最新の `main` を pull）：
   - `gh repo clone reona-ou/agy-sync-dashboard` または `git clone https://github.com/reona-ou/agy-sync-dashboard.git`
3. 個人設定はすべて空欄のままにする：インストール時に個人の syncDir、deviceName 上書き、WebDAV 認証情報などは一切指定せず、デフォルトの `local-only` モードで導入してください。
   - Windows (PowerShell): `.\install.ps1`
   - macOS / Linux (Bash): `chmod +x install.sh && ./install.sh`
4. 全テストとステータス確認を実行：
   - `npm test`
   - `node manage.mjs status`
5. 完了後、テスト結果・プラグインのインストール先・`status` の Node 実行環境情報を報告し、Antigravity デスクトップクライアントを一度再起動したうえで、サイドバーの「設定」タブから同期フォルダ / WebDAV と表示言語（日本語 / 简体中文 / English）を設定するよう案内してください。
```

---

## 手動セットアップ手順

### 1. リポジトリのクローン

```bash
# 方法 A：GitHub CLI（推奨）
gh repo clone reona-ou/agy-sync-dashboard
cd agy-sync-dashboard

# 方法 B：HTTPS Git
git clone https://github.com/reona-ou/agy-sync-dashboard.git
cd agy-sync-dashboard
```

### 2. プラグインの導入と有効化

インストールスクリプトは Antigravity 同梱の Node（`agy-node` / `node.exe`）またはシステムの Node.js `22.5+` を自動検出し、プラグインの導入・有効化・初回スキャンを実行します。

#### Windows（PowerShell）

```powershell
# プラグインを導入・有効化し、初回同期を実行（個人設定はすべて空欄）
.\install.ps1

# 任意：表示言語（ja / zh-CN / en）や同期フォルダを同時に指定する場合
.\install.ps1 -Language ja -SyncDir "<同期フォルダパス>\agy-sync-dashboard" -DeviceName "Workstation-Win"
```

#### macOS / Linux（Bash / Zsh）

```bash
chmod +x install.sh
./install.sh

# 任意：表示言語（ja / zh-CN / en）や同期フォルダを同時に指定する場合
./install.sh --language ja --sync-dir "$HOME/Sync/agy-sync-dashboard" --device-name "Linux-Desktop"
```

#### `manage.mjs` を手動実行する場合

```bash
node manage.mjs install
node manage.mjs sync
node manage.mjs status
```

### 3. 内蔵設定画面で同期方式と言語を設定

1. インストールまたは更新後、**Antigravity デスクトップクライアントを一度完全に再起動**してください。
2. 右側の補助ペインで **AGY Sync Dashboard** を開き、**設定** タブへ移動します（ブラウザで確認する場合は `node manage.mjs preview` 実行後に `http://127.0.0.1:17920/settings` を開きます）：
   - **表示言語**：`日本語` / `简体中文` / `English` を即座に切り替え可能。
   - **同期フォルダモード**：**選択…** ボタンからフォルダを選択（または手動入力）し、**フォルダテスト** で書き込み可否を確認して **保存して今すぐ同期** をクリックします。
   - **WebDAV モード**（Jianguoyun / Alist / Nextcloud 等）：`WebDAV` または `フォルダ + WebDAV` を選択し、サーバー URL・リモートサブディレクトリ（既定 `/agy-sync-dashboard`）・ユーザー名・アプリパスワードを入力して **接続テスト** 後に保存します（次回以降、他の設定を変更する際はパスワード欄を空欄のままにすると保存済みパスワードが維持されます）。
3. 他端末の `<deviceId>.json` が同期されると、**概要 / デバイス / モデル** タブに統合データが表示されます。

### WebDAV の安全性とプライバシー

- **ゼロ設定のエンドツーエンド暗号化**：初回起動時に X25519 鍵ペアを生成し、公開鍵を `devices/<deviceId>.pub` に公開、既知の端末向けに AES-256-GCM でスナップショットを暗号化します。サーバーから見えるのはファイル名・サイズ・時刻のみです。秘密鍵はローカルの `device.json`（0600）に留まり、パスフレーズ入力や再設定は不要です。
- **そのまま移行**：既存の平文スナップショットは引き続き読めます。更新後の各端末は初回同期で自分のスナップショットを暗号化して上書きします。暗号化ファイルを読むには全端末の更新が必要です。`deviceId`・リモートパス・履歴は維持されます。
- **認証情報**：WebDAV パスワードは Windows DPAPI / macOS Keychain / Linux Secret Service に移行し（利用できない場合は 0600 ファイル）、`config.json` からは削除されます。
- **HTTP は警告のみ**：HTTPS または Tailscale を推奨します。暗号化をオフにすると、会話タイトルはアップロード前に `ref-xxxxxxxx` へマスクされます。
- **TOFU の注意**：初回に見た公開鍵を固定し、変更時は拒否して通知します。再ペアリングは `webdav-known-keys.json` を削除してください。初回接続時に悪意あるサーバーが鍵を差し替える攻撃までは防げません。

---

## リモートワークステーション / ヘッドレス収集（任意）

Remote-SSH ウィンドウでは Antigravity のエージェントと会話データベースは**リモートホスト側**にあるため、ローカルのパネルにはローカルの使用量しか出ません。そのホストで収集スクリプトを一度実行すれば、通常のデバイスとして統合表示に加わります：

```bash
./scripts/install-remote-collector.sh \
  --device-name GPU-Workstation \
  --webdav-url http://198.51.100.10/webdav \
  --webdav-path /agy-sync-dashboard \
  --webdav-user <username> \
  --every 10
```

利用可能な Node（システム / `agy` 同梱 / リモートサーバー内蔵）を検出し、`config.json` を書き込み、即座に 1 回スキャンして公開したうえで **systemd user timer** または **crontab** を登録します。WebDAV に到達できない場合は `--sync-mode folder --sync-dir <マウント済み共有>` を使い、`--uninstall` で定期実行を解除できます。単発実行は `node sidecars/dashboard/sync-cli.mjs`（`--test` で経路を先に検証）。

---

## 日常管理・テストコマンド

```bash
# インストール状態・Node パス・同期設定・deviceId・検出されたスナップショット一覧を確認
node manage.mjs status

# ローカル DB スキャンと同期を手動実行
node manage.mjs sync

# ブラウザ用スタンドアロンプレビューサーバーを起動（http://127.0.0.1:17920）
node manage.mjs preview --port 17920

# 全ユニットテストを実行
npm test

# プラグインを一時無効化（設定と同期データは保持）
node manage.mjs disable

# プラグインを再有効化
node manage.mjs enable

# 最新コード取得後の上書き更新（deviceId と個人設定は保持）
git pull
node manage.mjs install
```

---

## アンインストール

```bash
# ~/.gemini/config/plugins/agy-sync-dashboard を削除して設定を解除
# 既定ではローカルの device.json / config.json および共有フォルダ内の devices/*.json は保持されます
node manage.mjs uninstall

# ローカルの端末/設定データも削除する場合（共有 syncDir / WebDAV 側のファイルは絶対に削除されません）：
node manage.mjs uninstall --purge-data
```

> Antigravity 起動中にアンインストールしてサイドバーフォルダがロックされている場合は、Antigravity を終了してから再度実行してください。

---

## データ保存先とディレクトリ構成

- **プラグイン配置先**：`~/.gemini/config/plugins/agy-sync-dashboard/`
- **ホスト側有効化設定**：`~/.gemini/config/config.json` 内の `plugins["agy-sync-dashboard"]`
- **ローカル設定・端末識別子**：`~/.gemini/antigravity/sidecar_data/agy-sync-dashboard/dashboard/data/`
  - `device.json`：初回生成される永続 `deviceId`（表示名を変更しても ID は変わりません）
  - `config.json`：`syncMode`、`syncDir`、`webdav`、`deviceName`、`language`（`zh-CN` / `en` / `ja`）、`syncIntervalMs`
  - `quota-calibration.json`：クォータ容量の自動キャリブレーションキャッシュ
- **マルチデバイス共有データ**：`<syncDir>/devices/<deviceId>.json`（または WebDAV 上の `<remotePath>/devices/<deviceId>.json`）

### よくある質問 (FAQ)

1. **ヘッダーに「ローカルのみ」と表示されるのはなぜですか？**  
   同期フォルダまたは WebDAV がまだ設定されていないか、書き込み権限がない状態です。**設定** タブで同期方式を設定・テストして保存してください。
2. **デバイスタブに「Syncthing 競合ファイルを検出」と表示された場合は？**  
   Syncthing で同一ファイルが同時に変更された場合に `*sync-conflict*.json` が生成されることがあります。プラグイン側で自動的に除外していますが、`<syncDir>/devices/` 内の不要な競合ファイルを削除することをおすすめします。
3. **端末の表示名を変更すると重複カウントされますか？**  
   いいえ。`deviceId` は `device.json` に永続保存されているため、表示名を変更しても同一端末として扱われます。
4. **Remote-SSH で接続するとクォータが「稼働中のローカル Antigravity サービスが見つかりません」になりますが？**  
   会話データベースと `language_server` のクォータ RPC は Antigravity クライアントが動く**ローカル端末**にのみ存在し、リモートホストにはありません。VS Code 拡張は `ui` タイプとして宣言されているため、リモートウィンドウでもローカル側で動作します。もしリモート実行に固定している場合は、ユーザーの `settings.json` に `"remote.extensionKind": { "reona-ou.agy-sync-dashboard": "ui" }` を追加してウィンドウを再読み込みしてください。ネイティブのサイドバープラグインも、リモートホストの `~/.gemini/config/plugins` ではなくローカルにインストールしてください。補足：Antigravity 2.37 以降、ローカル API は `agy --hub` が提供し（`language_server` プロセスは存在しません）、プラグインは `~/.gemini/antigravity/daemon/hub_*.json` のポートと CSRF トークンを使って接続します。

---

## ライセンス

本プロジェクトは [MIT License](LICENSE) のもとで公開されています。
