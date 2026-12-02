# CLAUDE.md

このファイルは、本リポジトリで Claude Code が作業する際に必ず守るべきルールを定めたものです。
常に読み込まれるため、作業中に常に必要な情報だけを置く（レビュー観点は `.claude/agents/reviewer.md`、E2E テストの詳細は `e2e/README.md`）。

## プロジェクト概要

- Minecraft サーバーをワンクリックで起動するためのデスクトップアプリ（Quasar + Vue 3 + Electron）
- 実行環境は Bun（`packageManager: bun`）
- 主なディレクトリ
  - `src/` : フロントエンド（Vue / Quasar）
  - `src-electron/` : バックエンド（Electron メインプロセス、サーバー起動・ワールド管理など）
  - `src-electron/source/version/readyVersions/` : サーバー種別ごとの準備処理（vanilla / spigot / papermc / forge / neoForge / fabric / mohistmc）
  - `test/` : テスト用リソース
  - `e2e/` : ビルドしたアプリを操作する E2E テスト（Playwright）
- 主なコマンド
  - `bun run dev` : 開発モードで起動
  - `bun run test --run` : Vitest によるテスト実行（テストファイルは `*.test.ts`）
  - `bun run build:e2e` → `bun run e2e:smoke` / `bun run e2e:full` : E2E テスト（smoke はサーバーを起動しない代表経路、full は実際にサーバーを起動する）
  - `bun run lint` / `bun run typecheck` / `bun run format`

## コーディング時に守る規約

以下の多くは lint で検査しているが、知らずに書くと手戻りになるため、書く前に把握しておく。

- 失敗系は Result 型（`Failable` / `WithError`）で返し、例外（try/catch）は外部ライブラリや OS・Electron の API を呼ぶ最下層でのみ Result 型へ変換する（`safeExec` / `fromRuntimeError` など）。エラーは握りつぶさず、意図して無視する場合は `ignoreError(エラー, '理由')` で明示する。
- ログは原則として API の監視（`ipc/util.ts`）で取る。`console.*` は使わない。
- ソースコード内の `eslint-disable` などのコメントは無効化されている。lint の例外は `eslint-rules/config.js` の `LINT_EXCEPTIONS` と `eslint.config.js` にのみ、理由とともに置ける。
- 新しい規約違反を見つけたら、テストを追加する前に、まず lint で検出できないかを検討する。

## 作業ルール

### 1. コーディング完了後のレビュー（必須）

コーディング作業が完了したら、**必ず `reviewer` エージェント（`.claude/agents/reviewer.md`）を立てて、作成・変更したコードのレビューを行うこと。**

- 依頼には、作業目的・変更したファイル・差分の範囲を明示して渡す。
- 指摘事項は修正し、修正後に必要であれば再レビューを行う。
- 指摘のうち、仕様や設計方針などユーザーの判断が必要なものは、修正前にユーザーへ確認する。
- 自己レビューや PR レビューへの対応でも、`reviewer` エージェントのレビュー観点を使う。

### 2. PR 作成時の対応

PR を出した場合は、以下を必ず行うこと。

- **CI の実行結果を確認する**（Vitest・Linter・Formatter・Typecheck・E2E などの GitHub Actions）。失敗している場合は原因を調査し修正する。
  - E2E の full（実際にサーバーを起動するテスト）はマージキューでのみ実行される。サーバーの起動・操作に関わる変更では、PR を出す前に手元で関係する full のテストを実行しておく。
  - E2E の smoke が画面の変化を PR にコメントした場合は、意図した変更かを確認する。
- **CodeRabbit のレビューを確認する**。指摘内容を `reviewer` エージェントのレビュー観点も踏まえて精査し、必要な修正を行う。
- ただし、以下のような**ユーザーの確認が必要な指摘は、修正前に必ずユーザーへ確認する**こと。
  - 仕様・挙動の変更を伴うもの
  - 設計方針の変更や大規模なリファクタリングを伴うもの
  - 指摘が妥当かどうか判断が分かれるもの、または対応しないと判断したもの
- 修正を push した後も、再度 CI と CodeRabbit の結果を確認する。

### 3. バグ修正時のテスト追加

バグ修正の作業時には、**当該バグが再発しないようにテストを追加することを基本とする。**

- 修正前のコードでは失敗し、修正後のコードで成功するテストを追加する。
- テストは、バグの原因となった実装詳細ではなく、期待される振る舞いを検証する形にする。
- どの層のテスト（バックエンド・フロントの単体テストか E2E か）で確認するかは、`e2e/README.md` の「テストの所掌」に従う。UI の描画や複数の層の結線の不具合など、単体テストで再現できないものは E2E での再発防止を検討する。
- テストの追加が困難な場合は、その理由をユーザーへ報告する。
