/**
 * E2E テストで導入するデータ（配布ワールド・データパック・アイコン画像）を作る
 *
 * バイナリのファイルをリポジトリに置かないよう，テストの実行時に最小限の内容で生成する
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { writeUncompressed } from 'prismarine-nbt';

/** 配布ワールドの情報 */
export interface CustomMapSpec {
  /** ワールド名（level.dat の LevelName） */
  levelName: string;
  /** 最後に遊んだバージョン（level.dat の Version.Name） */
  versionName: string;
}

/**
 * 配布ワールド（level.dat を持つフォルダ）を作る
 *
 * @param dir 作成先の親フォルダ
 * @param spec ワールドの情報
 * @returns 作成したワールドのフォルダ
 */
export async function createCustomMapFolder(dir: string, spec: CustomMapSpec) {
  const worldDir = join(dir, spec.levelName);
  await mkdir(worldDir, { recursive: true });
  // NBT の long は [上位 32 ビット, 下位 32 ビット] で表す
  const now = Date.now();
  const levelDat = writeUncompressed({
    type: 'compound',
    name: '',
    value: {
      Data: {
        type: 'compound',
        value: {
          LevelName: { type: 'string', value: spec.levelName },
          Version: {
            type: 'compound',
            value: { Name: { type: 'string', value: spec.versionName } },
          },
          LastPlayed: {
            type: 'long',
            value: [Math.floor(now / 2 ** 32), (now % 2 ** 32) | 0],
          },
          GameType: { type: 'int', value: 1 },
          hardcore: { type: 'byte', value: 0 },
          Difficulty: { type: 'byte', value: 2 },
        },
      },
    },
  });
  await writeFile(join(worldDir, 'level.dat'), gzipSync(levelDat));
  return worldDir;
}

// ---- データパック ----

/**
 * データパック（pack.mcmeta を持つフォルダ）を作る
 *
 * @param dir 作成先の親フォルダ
 * @param name データパックの名前（フォルダ名）
 * @param description データパックの説明
 * @returns 作成したデータパックのフォルダ
 */
export async function createDatapackFolder(
  dir: string,
  name: string,
  description: string
) {
  const packDir = join(dir, name);
  await mkdir(join(packDir, 'data'), { recursive: true });
  await writeFile(
    join(packDir, 'pack.mcmeta'),
    JSON.stringify({ pack: { pack_format: 15, description } })
  );
  return packDir;
}

// ---- PNG 画像 ----

/**
 * 単色の PNG 画像を作る
 *
 * @param path 保存先
 * @param size 一辺の大きさ（ピクセル）
 * @param rgb 色
 * @returns 保存先のパス
 */
export async function createPng(
  path: string,
  size: number,
  rgb: [number, number, number]
) {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < size * size; i++) {
    png.data.set([...rgb, 255], i * 4);
  }
  await writeFile(path, PNG.sync.write(png));
  return path;
}
