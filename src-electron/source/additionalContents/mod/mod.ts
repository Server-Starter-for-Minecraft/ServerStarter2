import { ModData } from 'app/src-electron/schema/filedata';
import { MOD_CACHE_PATH } from 'app/src-electron/source/const';
import { Path } from 'app/src-electron/util/binary/path';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { isError } from 'app/src-electron/util/error/error';
import { Failable } from 'app/src-electron/util/error/failable';
import { ServerAdditionalFiles } from '../base';

/**
 * MOD を読み込む
 *
 * mods フォルダには MOD の設定などを置くフォルダが作られる場合があるため，導入済みの一覧（force=false）では
 * フォルダを MOD として扱わずに無視し，導入するとき（force=true）はフォルダをエラーにする
 *
 * @param force MOD として扱えないものをエラーにするか（false の場合，フォルダは undefined を返す）
 */
async function loader(path: Path, force: true): Promise<Failable<ModData>>;
async function loader(
  path: Path,
  force: false
): Promise<Failable<ModData | undefined>>;
async function loader(
  path: Path,
  force: boolean
): Promise<Failable<ModData | undefined>> {
  const isPathDir = await path.isDirectory();
  if (isError(isPathDir)) return isPathDir;
  if (isPathDir) {
    if (!force) return undefined;
    return errorMessage.data.path.invalidContent.invalidMod({
      path: path.path,
      type: 'directory',
    });
  }

  if (path.extname() !== '.jar' && path.extname() !== '.zip')
    return errorMessage.data.path.invalidContent.invalidMod({
      path: path.path,
      type: 'file',
    });

  return {
    kind: 'mod',
  };
}

async function installer(
  sourcePath: Path,
  targetPath: Path
): Promise<Failable<void>> {
  return sourcePath.copyTo(targetPath);
}

export const modFiles = new ServerAdditionalFiles<ModData>(
  'mod',
  MOD_CACHE_PATH,
  'mods',
  loader,
  installer
);
