import { GroupProgressor } from 'app/src-electron/common/progress';
import { Failable } from 'app/src-electron/schema/error';
import { isError, isValid } from 'app/src-electron/util/error/error';
import { ignoreError } from 'app/src-electron/util/error/ignore';
import { InfinitMap } from 'app/src-electron/util/helper/infinitMap';
import { PromiseSpooler } from 'app/src-electron/util/promise/spool';
import { JsonSourceHandler } from 'app/src-electron/util/wrapper/jsonFile';
import {
  JavaComponent,
  JavaMajorVersion,
  Runtime,
} from '../../../schema/runtime';
import { UnknownVersion, Version } from '../../../schema/version';
import { Path } from '../../../util/binary/path';
import { sourceLoggers } from '../../sourceLogger';
import { getLog4jArg, saveLog4JPatch } from './utils/log4j';
import {
  generateVersionJsonHandler,
  readVersionJsonSchemaVersion,
  replaceEmbedArgs,
  VersionJson,
} from './utils/versionJson';

/**
 * キャッシュフォルダ（絶対パス）ごとに準備処理を直列化するためのプール
 *
 * `Path`クラス内部のプールとは別に管理し，キャッシュ内のファイル操作と待ち合わせて停止しないようにする
 */
const cacheSpoolers = InfinitMap.primitiveKeyWeakValue(
  (_key: string) => new PromiseSpooler()
);

/**
 * サーバーJarファイルのパスを返す
 */
export function getJarPath(cwdPath: Path) {
  return cwdPath.child('version.jar');
}

export type ExecRuntime = (options: {
  runtime?: Runtime;
  args: string[];
  currentDir: Path;
  onOut: (line: string) => void;
}) => Promise<Failable<void>>;

export type ReadyReturnInfo = {
  runtime: Runtime;
  getCommand: (option: { jvmArgs: string[] }) => string[];
};

/**
 * 各サーバーバージョンに関連するファイルの操作をするための抽象クラス
 */
abstract class BaseVersionProcess<V extends Exclude<Version, UnknownVersion>> {
  /**
   * 対象とするバージョンの情報
   */
  protected _version: V;
  /**
   * キャッシュデータ一式を格納するフォルダ
   */
  protected _cacheFolder: Path;
  /**
   * 「サーバーJar」や「log4Jのパッチファイル」といった主要なキャッシュファイル以外で対象とすべきキャッシュファイル群
   *
   * 各サーバーでこのほかに必要なファイルがある場合はコンストラクタの引数で指定する
   */
  protected _cachedSecondaryFiles: (string | RegExp)[];

  constructor(
    version: V,
    cacheFolder: Path,
    cachedSecondaryFiles?: (string | RegExp)[]
  ) {
    this._version = version;
    this._cacheFolder = cacheFolder;
    this._cachedSecondaryFiles = [
      'libraries',
      'eula.txt',
      ...(cachedSecondaryFiles ?? []),
    ];
  }

  /**
   * 各サーバーを一意に特定するためのID
   *
   * バニラはVersionIDそのままでOKだが，Forge等ではVersionIDのほかにビルド番号を考慮する必要がある
   */
  abstract get serverID(): string;

  /**
   * 各サーバー別のキャッシュファイルの保存先
   */
  get cachePath() {
    return this._cacheFolder.child(`${this._version.type}/${this.serverID}`);
  }
}

/**
 * `server.jar`やその関連するサーバーファイルを設置する
 *
 * インスタンスはサーバーの準備ごとに生成されうるため，同じキャッシュに対する排他はインスタンスの外（`cacheSpoolers`）で行う
 */
export abstract class ReadyVersion<
  V extends Exclude<Version, UnknownVersion>,
> extends BaseVersionProcess<V> {
  /**
   * VersionJsonを扱うJsonHandlerを格納する
   */
  protected handler: JsonSourceHandler<VersionJson> | undefined;

  /**
   * バージョン関連のファイル操作を完全に完了する
   */
  async completeReady4VersionFiles(
    targetPath: Path,
    execRuntime: ExecRuntime,
    progress?: GroupProgressor
  ): Promise<Failable<ReadyReturnInfo>> {
    progress?.title({
      key: 'server.readyVersion.title',
      args: { version: this._version },
    });

    // STEP1: `version.json`の生成
    if (!this.handler) {
      // handlerを生成
      this.handler = generateVersionJsonHandler(
        this._cacheFolder,
        this._version.type,
        this.serverID
      );

      const current = await this.handler.read();
      if (isError(current) || (await this.needsRegenerateVersionJson())) {
        // `version.json`のオブジェクトを生成
        const verJson = await this.generateVersionJson(progress);
        if (isValid(verJson)) {
          const res = await this.handler.write(verJson);
          if (isError(res)) return res;
        } else if (isError(current)) {
          return verJson;
        } else {
          // 作り直しにはネットワークを使うため，オフラインでは失敗しうる。
          // 以前の指定のまま起動し，次回の起動で改めて作り直す
          // （以前の指定は起動に必要な Java を満たさないことがあり，起動の失敗を調べられるよう記録する）
          sourceLoggers()
            .version.regenerateVersionJson({
              type: this._version.type,
              serverID: this.serverID,
            })
            .warn(verJson);
        }
      }
    }

    // STEP2: キャッシュデータを整備
    const copyFiles = await this.readyCache(
      this.handler,
      execRuntime,
      progress
    );
    if (isError(copyFiles)) return copyFiles;

    // STEP3: ファイルをキャッシュから移動
    const setRes = await this.setFiles(copyFiles, targetPath);
    if (isError(setRes)) return setRes;

    // STEP4: 戻り値を生成
    return this.generateReadyVersionReturns(this.handler, targetPath);
  }

  /**
   * キャッシュを準備する
   *
   * サーバー実行に必要なパスの一覧を返す
   */
  protected async readyCache(
    verJsonHandler: JsonSourceHandler<VersionJson>,
    execRuntime: ExecRuntime,
    progress?: GroupProgressor
  ): Promise<Failable<Path[]>> {
    // 同じキャッシュを対象とする準備処理は直列に実行する
    // （複数のワールドを同時に起動した際に，キャッシュの生成処理同士が作業ファイルを壊し合わないようにする）
    return cacheSpoolers
      .get(this.cachePath.absolute().path)
      .spool(async () =>
        this.readyCacheExclusively(verJsonHandler, execRuntime, progress)
      );
  }

  /**
   * キャッシュを準備する（`readyCache()`の本体実装）
   *
   * 同じキャッシュに対して並列に実行されないことを前提とする
   */
  private async readyCacheExclusively(
    verJsonHandler: JsonSourceHandler<VersionJson>,
    execRuntime: ExecRuntime,
    progress?: GroupProgressor
  ): Promise<Failable<Path[]>> {
    // Jarの生成
    const cachedJarPath = getJarPath(this.cachePath);
    if (!(await this.isCacheReady())) {
      // Jarのダウンロードとファイルへの書き出し
      const generateJarRes = await this.generateCachedJar(
        verJsonHandler,
        execRuntime,
        progress
      );
      if (isError(generateJarRes)) return generateJarRes;
    }
    const paths = [cachedJarPath];

    // Log4J対応
    const log4JPatchPath = await saveLog4JPatch(
      this._version,
      this.cachePath,
      progress
    )();
    if (isError(log4JPatchPath)) return log4JPatchPath;
    if (log4JPatchPath !== null) paths.push(log4JPatchPath);

    // その他のキャッシュファイル
    const cachedMatchFiles = await getMatchFiles(
      this.cachePath,
      this._cachedSecondaryFiles
    );
    if (isError(cachedMatchFiles)) return cachedMatchFiles;
    paths.push(...cachedMatchFiles);

    return paths;
  }

  /**
   * キャッシュの準備（`generateCachedJar()`）が完了しているかを判定する
   *
   * 既定ではサーバーJarの有無で判定する。キャッシュの整合性を追加で確認する必要があるサーバーでは上書きする
   *
   * @returns 準備済みで`generateCachedJar()`を実行する必要がなければ`true`
   */
  protected async isCacheReady(): Promise<boolean> {
    return getJarPath(this.cachePath).exists();
  }

  /**
   * キャッシュをコピーする
   */
  protected async setFiles(
    paths: Path[],
    targetPath: Path
  ): Promise<Failable<void>> {
    const results = await Promise.all(
      paths.map(async (p) => p.copyTo(targetPath.child(p.basename())))
    );
    return results.find(isError);
  }

  /**
   * 各バージョンに関するダウンロードURLや起動時引数等の情報を持つ`version.json`を生成する
   */
  protected abstract generateVersionJson(
    progress?: GroupProgressor
  ): Promise<Failable<VersionJson>>;

  /**
   * 作成済みの`version.json`を作り直す必要があるかを判定する
   *
   * スキーマの移行（データの変換）では直せない内容（Jar の解析や配布元の情報が必要なもの）を直すために，サーバーの種類ごとに上書きする
   *
   * @returns 作り直す場合は`true`（既定では作り直さない）
   */
  protected async needsRegenerateVersionJson(): Promise<boolean> {
    return false;
  }

  /**
   * 作成済みの`version.json`のスキーマの版が，指定した版より古いかを判定する
   *
   * @param version 比較するスキーマの版
   * @returns 古い場合は`true`（読み込めない場合は`false`）
   */
  protected async isVersionJsonOlderThan(version: number): Promise<boolean> {
    const stored = await readVersionJsonSchemaVersion(this.cachePath);
    if (isError(stored)) {
      ignoreError(
        stored,
        '読み込めない version.json は，読み込みの失敗として作り直される'
      );
      return false;
    }
    return stored < version;
  }

  /**
   * キャッシュされたJarを生成する
   */
  protected abstract generateCachedJar(
    verJsonHandler: JsonSourceHandler<VersionJson>,
    execRuntime: ExecRuntime,
    progress?: GroupProgressor
  ): Promise<Failable<void>>;

  /**
   * 当該サーバーにおけるRuntimeオブジェクトを生成する
   *
   * @param verJsonHandler version.json
   * @returns サーバーの起動に使うランタイム（version.json に指定が無い場合は jre-legacy）
   */
  protected async getRuntime(
    verJsonHandler: JsonSourceHandler<VersionJson>
  ): Promise<Failable<Runtime>> {
    const verJson = await verJsonHandler.read();
    if (isError(verJson)) return verJson;

    // Minecraft が配布するランタイムの名前（component）を優先し，component が無い・未知の名前の場合は Java のバージョンで指定する
    const component = JavaComponent.safeParse(verJson.javaVersion?.component);
    if (component.success) {
      return { type: 'minecraft', version: component.data };
    }
    const majorVersion = JavaMajorVersion.safeParse(
      verJson.javaVersion?.majorVersion
    );
    if (majorVersion.success) {
      return { type: 'universal', majorVersion: majorVersion.data };
    }

    // fall back
    return {
      type: 'minecraft',
      version: 'jre-legacy',
    };
  }

  /**
   * `readyVerison()`で要求される戻り値を生成する
   */
  protected async generateReadyVersionReturns(
    verJsonHandler: JsonSourceHandler<VersionJson>,
    targetPath: Path
  ): Promise<Failable<ReadyReturnInfo>> {
    const verJson = await verJsonHandler.read();
    if (isError(verJson)) return verJson;

    const runtime = await this.getRuntime(verJsonHandler);
    if (isError(runtime)) return runtime;

    return {
      runtime: runtime,
      getCommand: (option: { jvmArgs: string[] }) => {
        const log4jArg = getLog4jArg(this._version);
        return replaceEmbedArgs(verJson.arguments, {
          JAR_PATH: [getJarPath(targetPath).path],
          JVM_ARGUMENT: option.jvmArgs,
          LOG4J_ARG: log4jArg ? [log4jArg] : [],
        });
      },
    };
  }
}

/**
 * `server.jar`やその関連するサーバーファイルを削除する
 */
export abstract class RemoveVersion<
  V extends Exclude<Version, UnknownVersion>,
> extends BaseVersionProcess<V> {
  /**
   * サーバーファイル群をキャッシュに撤退させる
   */
  async completeRemoveVersion(targetPath: Path) {
    // server.jarを登録
    const paths = [getJarPath(targetPath)];

    // Log4J対応（対象ファイル名取得のみのため，`saveLog4JPatch()`にprogressは設定しない）
    const log4JPatchPath = await saveLog4JPatch(this._version, targetPath)();
    if (isValid(log4JPatchPath) && log4JPatchPath !== null) {
      paths.push(log4JPatchPath);
    }

    // その他のキャッシュファイル
    const cachedMatchFiles = await getMatchFiles(
      targetPath,
      this._cachedSecondaryFiles
    );
    if (isError(cachedMatchFiles)) return cachedMatchFiles;
    paths.push(...cachedMatchFiles);

    // ファイル群を削除してキャッシュに撤退
    return this.removeFiles(paths);
  }

  /**
   * サーバーファイル群をキャッシュに撤退させる
   */
  protected async removeFiles(paths: Path[]): Promise<Failable<void>> {
    // キャッシュに撤退（撤退できなかったファイルは失わないよう削除しない）
    const copied = await Promise.all(
      paths.map(async (p) => p.copyTo(this.cachePath.child(p.basename())))
    );
    const copyError = copied.find(isError);
    if (copyError !== undefined) return copyError;
    // 元ファイルを削除
    const removed = await Promise.all(paths.map(async (p) => p.remove()));
    return removed.find(isError);
  }
}

/**
 * 指定したカレントディレクトリに入っているファイルのうち，`patterns`にマッチするものを取得する
 */
async function getMatchFiles(
  cwd: Path,
  patterns: (string | RegExp)[]
): Promise<Failable<Path[]>> {
  const files = await cwd.iter();
  if (isError(files)) return files;

  return patterns
    .map((pattern) => {
      if (typeof pattern === 'string') {
        return cwd.child(pattern);
      } else {
        return files.filter((p) => pattern.test(p.basename()));
      }
    })
    .flat();
}
