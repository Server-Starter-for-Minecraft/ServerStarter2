import { ZodType } from 'zod';
import { Failable } from 'app/src-electron/schema/error';
import { Path } from 'app/src-electron/util/binary/path';
import { isError } from 'app/src-electron/util/error/error';
import { ignoreError } from 'app/src-electron/util/error/ignore';
import { JsonSourceHandler } from 'app/src-electron/util/wrapper/jsonFile';
import { AllVersion, Version, VersionType } from '../../../schema/version';
import { getVersionMainfest } from './manifest';

const ALL_VERSION_JSON_NAME = 'all.json';
export function getVersionCacheFilePath(
  cachePath: Path,
  verType: Version['type']
) {
  return cachePath.child(`${verType}/${ALL_VERSION_JSON_NAME}`);
}

/**
 * 各バージョン情報を収集する機能を集約する
 *
 * |関数名|説明|
 * |:---:|:---|
 * |`getFromCache()`  | 各サーバーのキャッシュデータである`all.json`からバージョン一覧を取得|
 * |`getFromURL()`    | リモートAPI（バニラは`version_manifest_v2.json`）からバージョン一覧を取得|
 * |`write4Cache(obj)`| 取得した一覧情報`obj`を`all.json`に保存し，そのHashデータは`versions/config.json`に保存する|
 */
export abstract class VersionListLoader<T extends VersionType> {
  protected cachePath: Path;
  protected allVersHandler: JsonSourceHandler<AllVersion<T>>;
  constructor(
    cachePath: Path,
    verType: Version['type'],
    T: ZodType<AllVersion<T>>
  ) {
    this.cachePath = cachePath;
    this.allVersHandler = JsonSourceHandler.fromPath(
      getVersionCacheFilePath(cachePath, verType),
      T
    );
  }
  /**
   * キャッシュデータからバージョン一覧を取得する
   */
  async getFromCache(): Promise<Failable<AllVersion<T>>> {
    return this.allVersHandler.read();
  }
  /**
   * 外部データからバージョン一覧を取得する
   */
  abstract getFromURL(): Promise<Failable<AllVersion<T>>>;
  /**
   * 与えたオブジェクトをキャッシュに記録する
   */
  async write4Cache(obj: AllVersion<T>): Promise<Failable<void>> {
    return this.allVersHandler.write(obj);
  }
  /**
   * HTMLから取得したID一覧をManifestに掲載の順番で並び替える
   *
   * cf) 処理工数がかかるため，不必要に実行しない
   */
  protected async sortIds(ids: string[]) {
    const manifest = await getVersionMainfest(this.cachePath, true);
    if (isError(manifest)) {
      // 並び替えできなくても一覧は使えるため，取得した順のままとする
      ignoreError(manifest, 'Manifest を取得できない場合は並び替えない');
      return;
    }

    // Manifest掲載のバージョン順を取得
    const entries: [string, number][] = manifest.versions.map(
      (version, index) => [version.id, index]
    );
    const versionIndexMap = Object.fromEntries(entries);

    // 取得したバージョン順で`ids`を並び替え
    // Manifestに掲載のないバージョンは最新扱いとして先頭に置く
    const indexOf = (id: string) => versionIndexMap[id] ?? -1;
    ids.sort((a, b) => indexOf(a) - indexOf(b));
  }
}

/**
 * 各バージョンの一覧を返す
 *
 * 各バージョンは専用の`loader`を作成し，それをこの関数に与えることで適切な一覧を返すことができる
 */
export async function getVersionlist<T extends VersionType>(
  useCache: boolean,
  loader: VersionListLoader<T>
): Promise<Failable<AllVersion<T>>> {
  if (useCache) {
    const cacheRes = await loader.getFromCache();
    if (!isError(cacheRes)) return cacheRes;
    ignoreError(cacheRes, 'キャッシュを読み込めない場合は URL から取得する');
  }

  // cacheを利用しなかった or cacheの読み取りに失敗した 場合はURLからデータを取得
  const allVers = await loader.getFromURL();
  if (isError(allVers)) return allVers;

  // 結果を各サーバーのバージョン一覧（`all.json`）に保存
  // キャッシュを保存できなくても，取得した一覧は使える（次回の取得時に保存し直す）
  const writeAllJsonRes = await loader.write4Cache(allVers);
  if (isError(writeAllJsonRes)) {
    ignoreError(
      writeAllJsonRes,
      'キャッシュは次回の取得時に保存し直せるため，保存できなくても取得した一覧を返す'
    );
  }

  // TODO: v2版のloggerに登録？
  // logger.success('load from remote');
  return allVers;
}
