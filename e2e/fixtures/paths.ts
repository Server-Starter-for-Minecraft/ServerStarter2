/**
 * E2E テストで使うパス（ビルド成果物・作業フォルダ・キャッシュ）を解決する
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** リポジトリのルート */
export const repoRoot = resolve(import.meta.dirname, '../..');

/** E2E テストの作業フォルダ（gitignore 対象。テスト結果・スクリーンショット・一時データを置く） */
export const workDir = join(repoRoot, 'e2e/work');

/**
 * サーバーの jar・Java ランタイムのキャッシュの置き場所
 *
 * テストごとに隔離した userData から参照させ，テストのたびに再ダウンロードしないようにする。
 * 環境変数 `E2E_CACHE_DIR` で変更できる（CI では actions/cache で保持する）
 */
export const sharedCacheDir = process.env.E2E_CACHE_DIR
  ? resolve(process.env.E2E_CACHE_DIR)
  : join(repoRoot, 'e2e/.cache');

/** スクリーンショットの出力先（画面差分の比較に使う。`e2e/tools/screenshotPreview.ts` を参照） */
export const screenshotDir = process.env.E2E_SCREENSHOT_DIR
  ? resolve(process.env.E2E_SCREENSHOT_DIR)
  : join(workDir, 'screenshots');

/**
 * 起動するアプリの実行ファイル（`bun run build:e2e` の成果物）を返す
 *
 * 環境変数 `E2E_APP_PATH` で任意の実行ファイルを指定できる
 *
 * @returns 実行ファイルのパス
 * @throws 実行ファイルが見つからない場合（先にビルドが必要）
 */
export function appExecutablePath(): string {
  if (process.env.E2E_APP_PATH) return resolve(process.env.E2E_APP_PATH);

  const packaged = join(repoRoot, 'dist/electron/Packaged');
  const candidates: Partial<Record<NodeJS.Platform, string>> = {
    win32: join(packaged, 'win-unpacked/ServerStarter2.exe'),
    linux: join(packaged, 'linux-unpacked/serverstarter2'),
    darwin: join(
      packaged,
      `mac${process.arch === 'arm64' ? '-arm64' : ''}/ServerStarter2.app/Contents/MacOS/ServerStarter2`
    ),
  };
  const path = candidates[process.platform];
  if (path === undefined || !existsSync(path)) {
    throw new Error(
      `アプリの実行ファイルが見つかりません（${path ?? process.platform}）。先に \`bun run build:e2e\` を実行してください`
    );
  }
  return path;
}
