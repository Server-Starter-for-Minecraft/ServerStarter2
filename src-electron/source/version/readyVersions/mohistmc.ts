import { GroupProgressor } from 'app/src-electron/common/progress';
import { Failable } from 'app/src-electron/schema/error';
import { Runtime } from 'app/src-electron/schema/runtime';
import { MohistmcVersion, VersionId } from 'app/src-electron/schema/version';
import { BytesData, Hash } from 'app/src-electron/util/binary/bytesData';
import { Path } from 'app/src-electron/util/binary/path';
import { deepcopy } from 'app/src-electron/util/deepcopy';
import { isError } from 'app/src-electron/util/error/error';
import { JsonSourceHandler } from 'app/src-electron/util/wrapper/jsonFile';
import { asBrand } from 'app/src-electron/util/zod/brand';
import { sourceLoggers } from '../../sourceLogger';
import { ExecRuntime, getJarPath, ReadyVersion, RemoveVersion } from './base';
import { getRequiredJava, satisfyRequiredJava } from './utils/jarJava';
import { VersionJson } from './utils/versionJson';
import { getVanillaVersionJson } from './vanilla';

function getServerID(version: MohistmcVersion) {
  return `${version.id}_${version.buildId}`;
}

export class ReadyMohistMCVersion extends ReadyVersion<MohistmcVersion> {
  constructor(version: MohistmcVersion, cacheFolder: Path) {
    // キャッシュから本番環境へコピーするファイルを追加
    super(version, cacheFolder);
  }

  protected async generateVersionJson(): Promise<Failable<VersionJson>> {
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
    return returnVerJson;
  }

  protected async generateCachedJar(
    verJsonHandler: JsonSourceHandler<VersionJson>,
    execRuntime: ExecRuntime,
    progress?: GroupProgressor
  ): Promise<Failable<void>> {
    const p = progress?.subtitle({
      key: 'server.readyVersion.mohistmc.readyServerData',
    });

    const verJson = await verJsonHandler.read();
    if (isError(verJson)) return verJson;

    // Jarをダウンロード
    const hash: Hash | undefined = verJson.download.hash
      ? {
          type: 'sha256',
          value: verJson.download.hash,
        }
      : undefined;
    const downloadJar = await BytesData.fromURL(verJson.download.url, hash);
    if (isError(downloadJar)) return downloadJar;

    // Jarをキャッシュ先に書き出して終了
    p?.delete();
    return getJarPath(this.cachePath).write(downloadJar);
  }

  /**
   * MohistMC のビルドが必要とする Java で起動する
   *
   * MohistMC はバニラと異なる Java でビルドされていることがあり（1.16.5 はビルド 65 が Java 17，最新のビルド 362 が Java 11），
   * 配布元の API は必要な Java のバージョンを返さないため，ダウンロードした Jar から読み取る
   * （`version.json` に書き込まないことで，作成済みのキャッシュにも適用する）。
   * Java の要件は補正のための情報のため，読み取れない場合はログに残し，バニラと同じランタイムで起動を続ける
   */
  protected async getRuntime(
    verJsonHandler: JsonSourceHandler<VersionJson>
  ): Promise<Failable<Runtime>> {
    const runtime = await super.getRuntime(verJsonHandler);
    if (isError(runtime)) return runtime;

    const required = await getRequiredJava(getJarPath(this.cachePath));
    if (isError(required)) {
      sourceLoggers().version.mohistmc.getRuntime().warn(required);
      return runtime;
    }
    return satisfyRequiredJava(runtime, required);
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
      const ver16: MohistmcVersion = {
        type: 'mohistmc',
        id: asBrand(VersionId, '1.16'),
        buildId: 1,
        buildName: 'java17',
        jar: { url: 'https://example.com/mohist-java17.jar', sha256: '' },
      };
      const outputPath = serverFolder.child('java17');
      const readyOperator = new ReadyMohistMCVersion(ver16, cacheFolder);
      await readyOperator.cachePath.remove();

      // 前提: バニラの 1.16 は Java 8（jre-legacy）で起動する
      const vanilla = await getVanillaVersionJson(ver16.id, cacheFolder, false);
      assertOk(vanilla);
      expect(vanilla.javaVersion?.component).toBe('jre-legacy');

      const res = await readyOperator.completeReady4VersionFiles(
        outputPath,
        async (_runtime) => {}
      );
      assertOk(res);
      expect(res.runtime).toEqual({
        type: 'minecraft',
        version: 'java-runtime-gamma',
      });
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
