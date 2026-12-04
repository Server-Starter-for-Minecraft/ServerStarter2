/**
 * E2E テストの設定
 *
 * - smoke: Minecraft サーバーを起動しない代表経路（PR ごとに実行）
 * - full: 実際にサーバーを起動する経路（マージキューで実行）
 *
 * アプリは単一インスタンスのロックを持つため，テストは 1 つずつ実行する。
 * 実行方法・テストの書き方は e2e/README.md を参照
 */
import { defineConfig } from '@playwright/test';

const isCI = process.env.CI !== undefined;

export default defineConfig({
  testMatch: '**/*.e2e.ts',
  outputDir: './work/results',
  // 成功したテストの出力（操作の記録・生成したテスト用データ）は残さない
  preserveOutput: 'failures-only',
  workers: 1,
  fullyParallel: false,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: [
    [isCI ? 'github' : 'list'],
    ['html', { open: 'never', outputFolder: './work/report' }],
  ],
  expect: { timeout: 15_000 },
  // 操作の対象が見つからない場合に，テスト全体の時間切れ（full は長い）まで待たずに失敗させる
  use: { actionTimeout: 30_000 },
  projects: [
    {
      name: 'smoke',
      testDir: './specs/smoke',
      timeout: 90_000,
    },
    {
      name: 'full',
      testDir: './specs/full',
      // サーバーの準備（jar のダウンロード・Spigot のビルドなど）を含むため長めに取る
      timeout: 60 * 60_000,
      // CI でテスト単位に複数のジョブへ分けられるようにする（--shard はファイルではなくテスト単位で分かれる）。
      // ワーカーは 1 つのため，同時に起動するアプリは 1 つのまま
      fullyParallel: true,
      // 1 本が長いため，再試行するとジョブの制限時間を超える
      retries: 0,
    },
  ],
});
