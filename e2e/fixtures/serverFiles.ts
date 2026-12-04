/**
 * サーバーが書き出したファイル（server.properties・ops.json など）を読む
 *
 * アプリの設定がサーバーへ反映されたことを，サーバーが実際に使うファイルで確認するために使う
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * ワールドのフォルダ（既定のワールドフォルダ `servers` の中）
 *
 * @param userDataDir アプリの userData
 * @param worldName ワールド名
 */
export function worldDir(userDataDir: string, worldName: string) {
  return join(userDataDir, 'servers', worldName);
}

/**
 * server.properties を読む
 *
 * @param dir ワールドのフォルダ
 * @returns プロパティ名と値の組
 */
export async function readServerProperties(dir: string) {
  const text = await readFile(join(dir, 'server.properties'), 'utf8');
  return Object.fromEntries(
    text
      .split(/\r?\n/)
      .filter((line) => line !== '' && !line.startsWith('#'))
      .map((line) => {
        const i = line.indexOf('=');
        return [line.slice(0, i), line.slice(i + 1)];
      })
  );
}

/**
 * サーバーの JSON のファイル（ops.json・whitelist.json など）を読む
 *
 * @param dir ワールドのフォルダ
 * @param file ファイル名
 * @returns ファイルの内容（ファイルが無い場合は空の配列）
 */
export async function readServerJson(
  dir: string,
  file: string
): Promise<unknown> {
  const text = await readFile(join(dir, file), 'utf8').catch(() => '[]');
  return JSON.parse(text);
}

/**
 * ワールドフォルダの中のバックアップのファイル
 *
 * @param containerDir ワールドフォルダ
 * @returns バックアップのファイルのパス
 */
export async function listBackups(containerDir: string) {
  const dir = join(containerDir, '#backups');
  const files = await readdir(dir).catch(() => []);
  return files.map((file) => join(dir, file));
}
