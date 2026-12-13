import { GroupProgressor } from 'app/src-electron/common/progress';
import { OsPlatform } from 'app/src-electron/schema/os';
import {
  AllRuntimeManifests,
  JavaMajorVersion,
  McRuntimeManifest,
  Runtime,
  UniversalRuntime,
} from 'app/src-electron/schema/runtime';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { ignoreError } from 'app/src-electron/util/error/ignore';
import { InfinitMap } from 'app/src-electron/util/helper/infinitMap';
import { PromiseSpooler } from 'app/src-electron/util/promise/spool';
import { BytesData } from '../../util/binary/bytesData';
import { Path } from '../../util/binary/path';
import { isError, isValid } from '../../util/error/error';
import { Failable } from '../../util/error/failable';
import { RuntimeMeta } from './base';
import { JavaRuntimeInstaller } from './manifest';
import {
  MinecraftRuntimeInstaller,
  minecraftRuntimeManifestUrl,
} from './minecraft';

/**
 * ランタイムごと（メタファイルの絶対パスごと）の導入・削除を直列に実行するための待機列
 *
 * 複数のワールドを同時に起動すると，同じランタイムの導入が並行して要求される。
 * 導入処理は導入先のフォルダを空にしてからファイルを展開するため，並行すると互いのファイルを消し合って失敗する。
 * 後から要求された処理は先の処理の完了を待ち，導入済みであればそれを使う。
 * `Path`クラス内部のプールとは別に管理し，導入中のファイル操作と待ち合わせて停止しないようにする
 */
const runtimeSpoolers = InfinitMap.primitiveKeyWeakValue(
  (_key: string) => new PromiseSpooler()
);

/**
 * universal（Java のバージョンでの指定）から実体のランタイムを選ぶ方法の版
 *
 * 選んだランタイムはメタファイルに記録して次回以降も使うため，選び方（`getUniversalConfig`）を変えた場合は版を上げて，
 * 以前の選び方で記録したメタを選び直させる
 *
 * - 0（記録なし）: 指定以下で最も近いランタイムを選ぶ
 * - 1: 指定以上で最も近いランタイムを選ぶ（指定より古い Java で起動して失敗しないようにする）
 */
const UNIVERSAL_SELECTION_VERSION = 1;

export class RuntimeContainer {
  private metaDirPath: Path;
  private binDirPath: Path;
  private installerMap: {
    [
      R in Exclude<Runtime, UniversalRuntime> as R['type']
    ]: JavaRuntimeInstaller<AllRuntimeManifests[R['type']], R>;
  };

  /**
   * @param getUniversalConfig universalのjavaの実体を返す OuterResourcesから取得する構成
   */
  constructor(
    private cacheDirPath: Path,
    private getUniversalConfig: (
      osPlatform: OsPlatform,
      mcRuntimeManifest: McRuntimeManifest,
      majorVersion: JavaMajorVersion | undefined
    ) => Promise<Failable<Exclude<Runtime, UniversalRuntime>>>
  ) {
    this.metaDirPath = cacheDirPath.child('meta');
    this.binDirPath = cacheDirPath.child('bin');
    this.installerMap = {
      minecraft: MinecraftRuntimeInstaller.setRuntimeManifest(
        cacheDirPath.child('minecraft', 'manifest.json'),
        minecraftRuntimeManifestUrl
      ),
    };
  }

  /**
   * 指定したOS，RuntimeTypeにおける最新版のRuntime情報を返す
   */
  async getLatestRuntime(osPlatform: OsPlatform): Promise<Failable<Runtime>> {
    const mcRuntimeManifest = await this.installerMap.minecraft.getCache();
    if (isError(mcRuntimeManifest)) return mcRuntimeManifest;
    return this.getUniversalConfig(osPlatform, mcRuntimeManifest, undefined);
  }

  /**
   * 指定されたランタイムを導入して実行パスを返す
   *
   * キャッシュに存在する場合はそれを使用
   *
   * @param useJavaw windowsのみ効果あり javaw.exeのパスを返す
   */
  async ready(
    runtime: Runtime,
    osPlatform: OsPlatform,
    useJavaw: boolean,
    progress?: GroupProgressor
  ): Promise<Failable<Path>> {
    progress?.title({ key: 'server.readyJava.title' });
    return this._ready(runtime, osPlatform, useJavaw, progress);
  }

  /**
   * 指定されたランタイムを導入して実行パスを返す（`ready()`の本体）
   *
   * 同じランタイムに対する導入・削除とは直列に実行する
   */
  private async _ready(
    runtime: Runtime,
    osPlatform: OsPlatform,
    useJavaw: boolean,
    progress?: GroupProgressor
  ): Promise<Failable<Path>> {
    const metaPath = this.metaPath(runtime, osPlatform);
    return runtimeSpoolers
      .get(metaPath.absolute().path)
      .spool(async () =>
        this.readyExclusively(metaPath, runtime, osPlatform, useJavaw, progress)
      );
  }

  /**
   * 導入済みならその実行パスを，未導入なら導入して実行パスを返す
   *
   * 同じランタイム（`metaPath`）に対して並列に実行されないことを前提とする
   *
   * @param metaPath 導入したランタイムの情報を記録するメタファイルのパス
   */
  private async readyExclusively(
    metaPath: Path,
    runtime: Runtime,
    osPlatform: OsPlatform,
    useJavaw: boolean,
    progress?: GroupProgressor
  ): Promise<Failable<Path>> {
    // すでにインストール済み（universal は，現在の選び方で選んだランタイムのみ使う）
    const current = await this.checkExists(metaPath, useJavaw);
    if (isError(current)) {
      ignoreError(
        current,
        'インストールされていない場合は，これからインストールする'
      );
    } else if (
      runtime.type !== 'universal' ||
      (current.meta.selectionVersion ?? 0) >= UNIVERSAL_SELECTION_VERSION
    ) {
      return current.path;
    }

    // universalの場合はそれに対応するほかのランタイムをインストール
    const mcRuntimeManifest = await this.installerMap.minecraft.getCache();
    if (isError(mcRuntimeManifest)) return mcRuntimeManifest;
    if (runtime['type'] === 'universal')
      return this.readyUniversal(
        mcRuntimeManifest,
        runtime,
        osPlatform,
        useJavaw
      );

    const installer = this.installerMap[runtime['type']];
    const meta = await installer.install(
      this.binDirPath,
      runtime,
      osPlatform,
      progress
    );
    if (isError(meta)) return meta;

    const writeRes = await metaPath.writeJson(meta);
    if (isError(writeRes)) return writeRes;

    return new Path(meta[useJavaw ? 'javaw' : 'java']['path']);
  }

  /**
   * universalだけ特殊
   *
   * universal の待機列の中で，対応する実体のランタイムの待機列に入る（入れ子になる）。
   * 待機列に入る向きを universal → 実体の一方向に限ることで，互いに待ち合うことを防ぐ
   * （実体のランタイムの処理から universal の待機列に入らないこと）
   */
  private async readyUniversal(
    mcRuntimeManifest: McRuntimeManifest,
    runtime: UniversalRuntime,
    osPlatform: OsPlatform,
    useJavaw: boolean
  ) {
    const refRuntimeOrError = await this.getUniversalConfig(
      osPlatform,
      mcRuntimeManifest,
      runtime.majorVersion
    );
    if (isError(refRuntimeOrError)) return refRuntimeOrError;
    const refRuntime = refRuntimeOrError;

    const refInstallResult = await this._ready(
      refRuntime,
      osPlatform,
      useJavaw
    );
    if (isError(refInstallResult)) return refInstallResult;

    // 参照しているメタファイルの内容に，選び方の版を付けて記録する
    const refMeta = await this.metaPath(refRuntime, osPlatform).readJson(
      RuntimeMeta
    );
    if (isError(refMeta)) return refMeta;
    const written = await this.metaPath(runtime, osPlatform).writeJson({
      ...refMeta,
      selectionVersion: UNIVERSAL_SELECTION_VERSION,
    } satisfies RuntimeMeta);
    if (isError(written)) return written;

    return refInstallResult;
  }

  /**
   * 指定されたランタイムをキャッシュから削除
   */
  async remove(
    runtime: Runtime,
    osPlatform: OsPlatform
  ): Promise<Failable<void>> {
    const metapath = this.metaPath(runtime, osPlatform);
    // 導入中のランタイムを消さないよう，同じランタイムに対する導入とは直列に実行する
    return runtimeSpoolers
      .get(metapath.absolute().path)
      .spool(async () => this.removeExclusively(metapath));
  }

  /**
   * 指定されたメタファイルが指すランタイムを削除する（`remove()`の本体）
   *
   * 同じランタイム（`metapath`）に対して並列に実行されないことを前提とする
   */
  private async removeExclusively(metapath: Path): Promise<Failable<void>> {
    if (!(await metapath.exists())) return;

    const metaJson = await metapath.readJson(RuntimeMeta);
    if (isError(metaJson)) return metaJson;

    const removed = await new Path(metaJson.base.path).remove();
    if (isError(removed)) return removed;
    return metapath.remove();
  }

  /**
   * メタファイルが指すランタイムが導入済みかを確かめる
   *
   * @returns 導入済みの場合は実行パスとメタファイルの内容（未導入・壊れている場合はエラー）
   */
  private async checkExists(
    metapath: Path,
    useJavaw: boolean
  ): Promise<Failable<{ path: Path; meta: RuntimeMeta }>> {
    if (!(await metapath.exists())) {
      return errorMessage.data.path.notFound({
        type: 'file',
        path: metapath.path,
      });
    }

    const metaJson = await metapath.readJson(RuntimeMeta);
    if (isError(metaJson)) return metaJson;

    const info = metaJson[useJavaw ? 'javaw' : 'java'];
    const { path, sha1 } = info;
    const binPath = new Path(path);
    const binData = await BytesData.fromPath(binPath);
    if (isError(binData)) return binData;
    const binHash = await binData.hash('sha1');
    if (isError(binHash)) return binHash;

    if (binHash !== sha1) {
      return errorMessage.data.hashNotMatch({
        hashtype: 'sha1',
        type: 'url',
        path,
      });
    }

    return { path: binPath, meta: metaJson };
  }

  private metaPath(runtime: Runtime, osPlatform: OsPlatform): Path {
    const segments: string[] = [];
    switch (osPlatform) {
      case 'windows-x64':
        segments.push('windows', 'x64');
        break;
      case 'mac-os':
        segments.push('mac', 'x64');
        break;
      case 'mac-os-arm64':
        segments.push('mac', 'arm64');
        break;
      case 'debian':
      case 'redhat':
        segments.push('linux', 'x64');
        break;
    }

    if (runtime['type'] === 'universal') {
      segments.push('universal', `${runtime.majorVersion}.json`);
    } else {
      const installer = this.installerMap[runtime.type];
      segments.push(
        runtime.type,
        `${installer.getRuntimeVersion(runtime)}.json`
      );
    }

    return this.metaDirPath.child(...segments);
  }
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;
  describe('runtime installer', { tags: ['network'] }, async () => {
    // 一時使用フォルダを初期化
    const workPath = new Path(__dirname).child(
      'work',
      new Path(__filename).stemname()
    );
    await workPath.emptyDir();

    // 実際にはUrlにアクセスせず、url文字列を結果として返す
    // cf) Mockを使わない場合，テストがエラーになることがあるが，これはVitest上でTimeoutがうまく設定できていないことが原因
    // Electron(Chromium)上で動かす場合はTimeoutが２分程度に緩和されるため，テストではMockで代用
    // @see https://scrapbox.io/nwtgck/Google_Chrome%E3%81%AEfetch()%E3%81%AE%E3%82%BF%E3%82%A4%E3%83%A0%E3%82%A2%E3%82%A6%E3%83%88%E3%81%AE%E6%99%82%E9%96%93
    const urlCreateReadStreamSpy = vi.spyOn(BytesData, 'fromPathOrUrl');
    urlCreateReadStreamSpy.mockImplementation(async (path, url) => {
      // すでにダウンロード済みのデータがある場合は通常通り利用する
      const data = await BytesData.fromPath(path);
      if (isValid(data)) return data;

      // 全OSの全Runtime情報が記載されたのManifestのみ実データを使う
      let resData: Failable<BytesData>;
      if (url.startsWith('https://launchermeta')) {
        resData = await BytesData.fromURL(url);
      } else {
        resData = await BytesData.fromText(url);
      }
      if (isError(resData)) return resData;

      // 本来と同じように取得した（ことになっているデータ）はファイルに書き込む
      await path.parent().mkdir(true);
      await resData.write(path.path);
      return resData;
    });

    const _getUniversalConfig = async () => {
      return {
        type: 'minecraft',
        version: 'jre-legacy',
      } as const;
    };
    const runtimeContainer = new RuntimeContainer(
      workPath,
      _getUniversalConfig
    );

    const runtimes: (Runtime & { explain: string })[] = [
      { explain: 'jre-legacy', type: 'minecraft', version: 'jre-legacy' },
      {
        explain: 'java-runtime-alpha',
        type: 'minecraft',
        version: 'java-runtime-alpha',
      },
      {
        explain: 'java-runtime-beta',
        type: 'minecraft',
        version: 'java-runtime-beta',
      },
      {
        explain: 'java-runtime-gamma',
        type: 'minecraft',
        version: 'java-runtime-gamma',
      },
      {
        explain: 'java-runtime-delta',
        type: 'minecraft',
        version: 'java-runtime-delta',
      },
      {
        explain: 'universal-8',
        type: 'universal',
        majorVersion: JavaMajorVersion.parse(21),
      },
    ];

    const osPlatforms: OsPlatform[] = [
      'windows-x64',
      'mac-os',
      'mac-os-arm64',
      'debian',
    ];

    // 公式がランタイムを提供していない組
    const missingCases: { os: OsPlatform; explain: string }[] = [
      { os: 'mac-os-arm64', explain: 'jre-legacy' },
      { os: 'mac-os-arm64', explain: 'java-runtime-alpha' },
      { os: 'mac-os-arm64', explain: 'java-runtime-beta' },
      { os: 'mac-os-arm64', explain: 'universal-8' },
    ];

    // テスト実行に時間がかかることに加え，APIサーバーからのキックが頻発するため，テストはSkip
    test.each(
      osPlatforms.flatMap((os) => runtimes.map((runtime) => ({ runtime, os })))
    )(
      '$os $runtime.explain',
      async (testCase) => {
        // インストール
        const readyResult = await runtimeContainer.ready(
          testCase.runtime,
          testCase.os,
          true
        );

        // ランタイムが提供されている組み合わせかどうかをチェック
        const isValidPair =
          missingCases.find(
            (x) =>
              x.os === testCase.os && x.explain === testCase.runtime.explain
          ) === undefined;
        // 失敗した場合に原因が分かるよう，結果の内容をメッセージに含める
        expect(isValid(readyResult), JSON.stringify(readyResult)).toBe(
          isValidPair
        );

        // アンインストール
        const removeResult = await runtimeContainer.remove(
          testCase.runtime,
          testCase.os
        );
        assertOk(removeResult);
      },
      1000 * 1000
    );
  });
}
