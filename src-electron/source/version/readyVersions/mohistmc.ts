import { GroupProgressor } from 'app/src-electron/common/progress';
import { Failable } from 'app/src-electron/schema/error';
import { MohistmcVersion, VersionId } from 'app/src-electron/schema/version';
import { BytesData, Hash } from 'app/src-electron/util/binary/bytesData';
import { Path } from 'app/src-electron/util/binary/path';
import { deepcopy } from 'app/src-electron/util/deepcopy';
import { isError } from 'app/src-electron/util/error/error';
import { ignoreError } from 'app/src-electron/util/error/ignore';
import { JsonSourceHandler } from 'app/src-electron/util/wrapper/jsonFile';
import { asBrand } from 'app/src-electron/util/zod/brand';
import { ExecRuntime, getJarPath, ReadyVersion, RemoveVersion } from './base';
import { getRequiredJava } from './utils/jarJava';
import {
  generateVersionJsonHandler,
  getVersionJsonPath,
  REQUIRED_JAVA_SCHEMA_VERSION,
  VersionJson,
} from './utils/versionJson';
import { getVanillaVersionJson } from './vanilla';

function getServerID(version: MohistmcVersion) {
  return `${version.id}_${version.buildId}`;
}

export class ReadyMohistMCVersion extends ReadyVersion<MohistmcVersion> {
  constructor(version: MohistmcVersion, cacheFolder: Path) {
    // キャッシュから本番環境へコピーするファイルを追加
    super(version, cacheFolder);
  }

  /**
   * MohistMC の `version.json` を生成する
   *
   * MohistMC はバニラと異なる Java でビルドされていることがあり（1.16.5 はビルド 65 が Java 17，最新のビルド 362 が Java 11），
   * 配布元の API は必要な Java のバージョンを返さない。
   * そのため，Jar をダウンロードして必要な Java を読み取り，バニラより高い場合は `version.json` の Java の指定を置き換える
   * （Jar はキャッシュに書き出すため，`generateCachedJar()` で改めてダウンロードしない）
   */
  protected async generateVersionJson(
    progress?: GroupProgressor
  ): Promise<Failable<VersionJson>> {
    // バニラの情報をもとにMohistのversionJsonを生成
    const vanillaVerJson = await getVanillaVersionJson(
      this._version.id,
      this._cacheFolder,
      true
    );
    if (isError(vanillaVerJson)) return vanillaVerJson;

    // ダウンロードURLを更新
    const returnVerJson = deepcopy(vanillaVerJson);
    returnVerJson.download = {
      url: this._version.jar.url,
      hash: this._version.jar.sha256,
    };

    // 必要な Java を読み取るために Jar を用意する（`version.json` を作り直す場合は，キャッシュ済みの Jar を使う）
    const jarPath = getJarPath(this.cachePath);
    if (!(await jarPath.exists())) {
      const downloaded = await this.downloadJar(
        returnVerJson.download,
        progress
      );
      if (isError(downloaded)) return downloaded;
    }

    const required = await getRequiredJava(jarPath);
    if (isError(required)) {
      ignoreError(
        required,
        'Java の要件を読み取れない場合は，バニラと同じ Java で起動する'
      );
      return returnVerJson;
    }
    // Java の指定が無いバニラは Java 8 で起動する（`getRuntime()` の既定値）
    const vanillaJava = vanillaVerJson.javaVersion?.majorVersion ?? 8;
    if (required > vanillaJava) {
      returnVerJson.javaVersion = { majorVersion: required };
    }
    return returnVerJson;
  }

  /**
   * 以前のバージョンで作成した `version.json`（スキーマの版 1 より前）は，MohistMC のビルドが必要とする Java を反映していないため作り直す
   */
  protected async needsRegenerateVersionJson(): Promise<boolean> {
    return this.isVersionJsonOlderThan(REQUIRED_JAVA_SCHEMA_VERSION);
  }

  protected async generateCachedJar(
    verJsonHandler: JsonSourceHandler<VersionJson>,
    execRuntime: ExecRuntime,
    progress?: GroupProgressor
  ): Promise<Failable<void>> {
    // `version.json` の生成時に書き出した Jar が消えた場合に，ダウンロードし直す
    const verJson = await verJsonHandler.read();
    if (isError(verJson)) return verJson;
    return this.downloadJar(verJson.download, progress);
  }

  /**
   * サーバーの Jar をダウンロードして，キャッシュに書き出す
   *
   * @param download `version.json` に記録する Jar のダウンロード先
   * @param progress 進捗の通知先
   * @returns 失敗した場合はエラー
   */
  private async downloadJar(
    download: VersionJson['download'],
    progress?: GroupProgressor
  ): Promise<Failable<void>> {
    const p = progress?.subtitle({
      key: 'server.readyVersion.mohistmc.readyServerData',
    });
    const hash: Hash | undefined = download.hash
      ? { type: 'sha256', value: download.hash }
      : undefined;
    const jar = await BytesData.fromURL(download.url, hash);
    p?.delete();
    if (isError(jar)) return jar;
    return getJarPath(this.cachePath).write(jar);
  }

  get serverID(): string {
    return getServerID(this._version);
  }
}

export class RemoveMohistMCVersion extends RemoveVersion<MohistmcVersion> {
  constructor(version: MohistmcVersion, cacheFolder: Path) {
    // キャッシュから本番環境へコピーするファイルを追加
    super(version, cacheFolder);
  }
  get serverID(): string {
    return getServerID(this._version);
  }
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;

  describe('mohistmc version', async () => {
    // 一時使用フォルダを初期化
    const workPath = new Path(__dirname).child(
      'work',
      new Path(__filename).stemname()
    );
    await workPath.emptyDir();

    const cacheFolder = workPath.child('cache');
    const serverFolder = workPath.child('servers');

    const ver20: MohistmcVersion = {
      type: 'mohistmc',
      id: asBrand(VersionId, '1.20.1'),
      buildId: 157,
      buildName: '2c49e69c7d50fa5ba8210c8648cc8d0f9135fe22',
      jar: {
        url: 'https://api.mohistmc.com/project/mohist/1.20.1/builds/157/download',
        sha256:
          '922f21008d63230033e85565fbff959f2a5158e23021ef4c5343c51d096757d0',
      },
    };

    const { createFromURLMock } = await import('../test/fromURLMock.fixtures');
    vi.spyOn(BytesData, 'fromURL').mockImplementation(
      createFromURLMock([
        { suffix: '/download', fileName: 'sample.jar' },
        { suffix: '-java17.jar', fileName: 'sample-java17.jar' },
        // Jar として読めないファイル
        { suffix: '-broken.jar', fileName: 'sample.xml' },
      ])
    );

    // Java 17 でビルドされた MohistMC
    const ver16Java17: MohistmcVersion = {
      type: 'mohistmc',
      id: asBrand(VersionId, '1.16'),
      buildId: 1,
      buildName: 'java17',
      jar: { url: 'https://example.com/mohist-java17.jar', sha256: '' },
    };

    test('Jar から必要な Java を読み取れない場合は，バニラと同じ Java で起動する', async () => {
      const broken: MohistmcVersion = {
        type: 'mohistmc',
        id: asBrand(VersionId, '1.16'),
        buildId: 2,
        buildName: 'broken',
        jar: { url: 'https://example.com/mohist-broken.jar', sha256: '' },
      };
      const readyOperator = new ReadyMohistMCVersion(broken, cacheFolder);
      await readyOperator.cachePath.remove();

      const res = await readyOperator.completeReady4VersionFiles(
        serverFolder.child('broken'),
        async (_runtime) => {}
      );
      assertOk(res);
      expect(res.runtime).toEqual({ type: 'minecraft', version: 'jre-legacy' });
    });

    test('バニラが Java 8 のバージョンでも，Java 17 でビルドされた MohistMC は Java 17 で起動する', async () => {
      // MohistMC 1.16.5 のビルド 65 は，バニラ（Java 8）と異なり Java 17 でビルドされている（#348）
      const outputPath = serverFolder.child('java17');
      const readyOperator = new ReadyMohistMCVersion(ver16Java17, cacheFolder);
      await readyOperator.cachePath.remove();

      // 前提: バニラの 1.16 は Java 8（jre-legacy）で起動する
      const vanilla = await getVanillaVersionJson(
        ver16Java17.id,
        cacheFolder,
        false
      );
      assertOk(vanilla);
      expect(vanilla.javaVersion?.component).toBe('jre-legacy');

      const res = await readyOperator.completeReady4VersionFiles(
        outputPath,
        async (_runtime) => {}
      );
      assertOk(res);
      expect(res.runtime).toEqual({ type: 'universal', majorVersion: 17 });

      // 必要な Java は version.json に書き込まれ，次回以降の起動では Jar を読み直さない
      const verJson = await generateVersionJsonHandler(
        cacheFolder,
        'mohistmc',
        readyOperator.serverID
      ).read();
      assertOk(verJson);
      expect(verJson.javaVersion).toEqual({ majorVersion: 17 });
    });

    test('Java の要件を書き込む前に作成した version.json は，キャッシュ済みの Jar から作り直す', async () => {
      const outputPath = serverFolder.child('java17-old-cache');
      // ダウンロードし直すと Java の要件を読み取れない Jar が返り，バニラと同じ Java で起動する
      const oldCacheVer: MohistmcVersion = {
        ...ver16Java17,
        buildId: 3,
        buildName: 'old-cache',
        jar: { url: 'https://example.com/mohist-old-broken.jar', sha256: '' },
      };
      const readyOperator = new ReadyMohistMCVersion(oldCacheVer, cacheFolder);
      const cachePath = readyOperator.cachePath;
      await cachePath.remove();

      // 以前のバージョンで作成したキャッシュ（スキーマの版を記録する前の version.json と，Java 17 でビルドされた Jar）
      const vanilla = await getVanillaVersionJson(
        oldCacheVer.id,
        cacheFolder,
        true
      );
      assertOk(vanilla);
      await getVersionJsonPath(cachePath).writeJson({
        ...vanilla,
        download: { url: oldCacheVer.jar.url },
      });
      assertOk(
        await new Path(__dirname)
          .child('../test/sample-java17.jar')
          .copyTo(getJarPath(cachePath))
      );

      const res = await readyOperator.completeReady4VersionFiles(
        outputPath,
        async (_runtime) => {}
      );
      assertOk(res);
      // キャッシュ済みの Jar（Java 17）を解析して作り直す
      expect(res.runtime).toEqual({ type: 'universal', majorVersion: 17 });
    });

    test('setMohistJar', { timeout: 1000 * 60 }, async () => {
      const outputPath = serverFolder.child(ver20.id);
      const readyOperator = new ReadyMohistMCVersion(ver20, cacheFolder);
      const cachePath = readyOperator.cachePath;

      // 条件をそろえるために，ファイル類を削除する
      await outputPath.remove();
      // キャッシュの威力を試したいときは以下の行をコメントアウト
      await cachePath?.remove();

      const res = await readyOperator.completeReady4VersionFiles(
        outputPath,
        async (_runtime) => {}
      );
      assertOk(res);

      // 戻り値の検証
      expect(res.getCommand({ jvmArgs: ['replaceArg'] })[0]).toBe('replaceArg');

      // ファイルの設置状況の検証
      expect(await getJarPath(outputPath).exists()).toBe(true);
      // Jarを実行しないと生成されないため，今回はTestの対象外
      // expect((await outputPath.child('libraries').exists())).toBe(true);

      // 実行後にファイル削除
      const remover = new RemoveMohistMCVersion(ver20, cacheFolder);
      await remover.completeRemoveVersion(outputPath);

      // 削除後の状態を確認
      expect(await getJarPath(outputPath).exists()).toBe(false);
      expect(cachePath && (await getJarPath(cachePath).exists())).toBe(true);
    });
  });
}
