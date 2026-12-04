/**
 * E2E テストで使うパス（ビルド成果物・作業フォルダ・キャッシュ）を解決する
 */
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** リポジトリのルート */
export const repoRoot = resolve(import.meta.dirname, '../..');

/** E2E テストの作業フォルダ（gitignore 対象。テスト結果・一時データを置く） */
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

/** Spigot の BuildTools が作業フォルダのパスに含まれると実行を拒む文字 */
const BUILD_TOOLS_REJECTED_CHARS = /['#~()]/;

/**
 * テストで使う userData を置くフォルダ（一時フォルダの下）
 *
 * Windows の一時フォルダは 8.3 形式の短い名前（例：GitHub Actions の `C:\Users\RUNNER~1\...`）で渡されることがある。
 * `~` を含むパスでは Spigot の BuildTools が起動直後に終了するため，長い名前に展開してから使う
 */
export const userDataRoot = join(realpathSync.native(tmpdir()), 'ss2-e2e');

/**
 * userData の置き場所のパスで Spigot をビルドできない理由
 *
 * 展開しても BuildTools が拒む文字が残る場合，Spigot の準備は必ず失敗する。
 * Spigot と関係のないテストは実行できるよう，Spigot を準備するテストだけがこれを確かめる
 *
 * @returns ビルドできない場合はその理由（ビルドできる場合は undefined）
 */
export function spigotUnbuildableReason(): string | undefined {
  if (!BUILD_TOOLS_REJECTED_CHARS.test(userDataRoot)) return undefined;
  // 一時フォルダは Windows では TEMP / TMP，それ以外では TMPDIR で決まる
  const envNames = process.platform === 'win32' ? 'TEMP / TMP' : 'TMPDIR';
  return `userData を置くフォルダのパスに，Spigot の BuildTools が拒む文字（' # ~ ( )）が含まれます（${userDataRoot}）。環境変数 ${envNames} を変更してください`;
}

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
