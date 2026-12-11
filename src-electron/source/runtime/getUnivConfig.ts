import { z } from 'zod';
import { Failable } from 'app/src-electron/schema/error';
import { OsPlatform } from 'app/src-electron/schema/os';
import {
  JavaComponent,
  JavaMajorVersion,
  McRuntimeManifest,
  Runtime,
  UniversalRuntime,
} from 'app/src-electron/schema/runtime';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { fromEntries, toEntries } from '../../util/obj/obj';
import { runtimeLoggers } from './base';

const logger = runtimeLoggers().univConfig();

// betaとgammaはメジャーバージョンが共に17のため，より新しいgammaを優先する
// minecraft-java-exe（Windows のみ，バージョン 14）はランチャー用の実行ファイル（MinecraftJava.exe）のみを含み，
// java.exe を含まないため，サーバーの起動には使えない
const EXCLUDE_COMPONENTS = [
  'java-runtime-beta',
  'java-runtime-gamma-snapshot',
  'minecraft-java-exe',
] as const;
const McTargetComponent = z.string();
type McTargetComponent = z.infer<typeof McTargetComponent>;

// minecraft のランタイムに基づいてコンポーネント名を返却する
const McRuntimeComponent = z.record(z.number(), McTargetComponent);
type McRuntimeComponent = z.infer<typeof McRuntimeComponent>;
const McRuntimeComponents = z.partialRecord(OsPlatform, McRuntimeComponent);
type McRuntimeComponents = z.infer<typeof McRuntimeComponents>;

/**
 * 対応している全OSに対して，一般的なバージョン番号からコンポーネント名の対応関係を生成
 */
function getConvertersJdk2Component(
  mcRuntimeManifest: McRuntimeManifest
): McRuntimeComponents {
  // URLから取得した生データであるMcRuntimeManifestを
  // JDKバージョンとコンポーネント名を紐づけたオブジェクトに変換
  const configEntries: [string, McRuntimeComponent][] = toEntries(
    mcRuntimeManifest
  ).map(([os, config]) => {
    const vers = toEntries(config)
      .map(([componentName, obj]): [number, McTargetComponent] | undefined => {
        if (!obj || obj.length === 0) return undefined;
        if (EXCLUDE_COMPONENTS.some((c) => c === componentName))
          return undefined;
        const majorVersion = parseInt(obj[0].version.name.split('.')[0]);
        return [majorVersion, componentName];
      })
      .filter((o) => o !== undefined);
    return [os, fromEntries(vers)];
  });
  const tmpResult = fromEntries(configEntries);

  // linuxはすべて同じ
  tmpResult['redhat'] = tmpResult['linux'];
  tmpResult['debian'] = tmpResult['linux'];
  delete tmpResult['linux'];

  // TODO: 下記を削除してWindows-arm64に対応する & OsPlatformの型定義を変更
  delete tmpResult['windows-arm64'];

  return tmpResult;
}

/**
 * 指定した Java のバージョンを満たすランタイムのうち，最も近い（古い）もののコンポーネント名を返す
 *
 * 指定より古いランタイムを選ぶと起動できないため，指定のバージョンが配布されていない場合は新しい側を選ぶ
 * （Java は古いバージョン向けのクラスも実行できる）。
 * 指定を満たすランタイムが無い場合や，バージョンの指定が無い場合は，最も新しいランタイムを選ぶ
 *
 * @param availableVersions Java のメジャーバージョンとコンポーネント名の対応
 * @param targetVersion 必要な Java のメジャーバージョン
 * @returns コンポーネント名（ランタイムが 1 つも無い場合は undefined）
 */
function selectRuntimeComponent(
  availableVersions: McRuntimeComponent | undefined,
  targetVersion: number | undefined
): McTargetComponent | undefined {
  if (!availableVersions) return undefined;

  // 昇順でソート（オブジェクトのキーは文字列のため，数値に直して比べる）
  const sortedVersions = toEntries(availableVersions)
    .map(([version, component]): [number, McTargetComponent] => [
      Number(version),
      component,
    ])
    .sort((a, b) => a[0] - b[0]);
  const latest = sortedVersions.at(-1)?.[1];

  if (targetVersion === undefined) return latest;
  const satisfying = sortedVersions.find(
    ([version]) => version >= targetVersion
  );
  return satisfying?.[1] ?? latest;
}

/**
 * Java17のような一般バージョン番号から「'java-runtime-gamma'」のようなコンポーネント名を返す
 *
 * 指定したバージョン以上で最も近いランタイムを返す。
 * `majorVersion`が指定されていない場合や，指定を満たすランタイムが無い場合は、最新のランタイムを返す
 *
 * TODO: OuterResourceからの取得に差替える
 * TODO: MinecraftランタイムからCorrettoに差替える（フォールバックにする？）
 */
export async function getUniversalConfig(
  osPlatform: OsPlatform,
  mcRuntimeManifest: McRuntimeManifest,
  majorVersion: JavaMajorVersion | undefined
): Promise<Failable<Exclude<Runtime, UniversalRuntime>>> {
  const converters = getConvertersJdk2Component(mcRuntimeManifest);

  const runtimeComponentName = selectRuntimeComponent(
    converters[osPlatform],
    majorVersion
  );
  if (runtimeComponentName) {
    const parsedComponentName = JavaComponent.safeParse(runtimeComponentName);
    if (parsedComponentName.success) {
      return Promise.resolve({
        type: 'minecraft',
        version: parsedComponentName.data,
      });
    } else {
      // サポート外のコンポーネント（最新版等）が出現した際には，警告を出して続行する
      logger.warn(`Unsupported Java component name: ${runtimeComponentName}`);
      return Promise.resolve({
        type: 'minecraft',
        version: runtimeComponentName,
      });
    }
  } else {
    // TODO: 「/path/to/install にインストールしてください」というエラーメッセージに変更
    return Promise.resolve(
      errorMessage.core.runtime.installFailed({
        runtimeType: 'universal',
        targetOs: osPlatform,
        version: majorVersion?.toString() ?? 'LATEST RUNTIME VERSION',
      })
    );
  }
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;

  describe('selectRuntimeComponent', () => {
    const available = {
      8: 'jre-legacy',
      17: 'java-runtime-gamma',
      21: 'java-runtime-delta',
    };

    test('指定したバージョンのランタイムを選ぶ', () => {
      expect(selectRuntimeComponent(available, 17)).toBe('java-runtime-gamma');
    });

    test('指定したバージョンが無い場合は，指定以上で最も近いランタイムを選ぶ', () => {
      // 古い側（Java 8）を選ぶと，Java 11 を必要とするサーバーが起動できない
      expect(selectRuntimeComponent(available, 11)).toBe('java-runtime-gamma');
      expect(selectRuntimeComponent(available, 18)).toBe('java-runtime-delta');
    });

    test('指定を満たすランタイムが無い場合は，最も新しいランタイムを選ぶ', () => {
      expect(selectRuntimeComponent(available, 25)).toBe('java-runtime-delta');
    });

    test('バージョンの指定が無い場合は，最も新しいランタイムを選ぶ', () => {
      expect(selectRuntimeComponent(available, undefined)).toBe(
        'java-runtime-delta'
      );
    });
  });

  describe('getConvertersJdk2Component', () => {
    /** 指定したバージョン名のコンポーネントを 1 つ持つ，マニフェストの項目 */
    const entry = (name: string) => [
      {
        availability: { group: 0, progress: 0 },
        manifest: { sha1: '', size: 0, url: 'https://example.com' },
        version: { name, released: '2021-01-01T00:00:00+00:00' },
      },
    ];

    test('java.exe を含まない minecraft-java-exe は候補にせず，Java 11 の指定では Java 16 のランタイムを選ぶ', () => {
      const manifest = McRuntimeManifest.parse({
        linux: {},
        'mac-os': {},
        'mac-os-arm64': {},
        'windows-arm64': {},
        'windows-x64': {
          'jre-legacy': entry('8u51'),
          'java-runtime-alpha': entry('16.0.1.9.1'),
          'java-runtime-gamma': entry('17.0.21.1-1'),
          'minecraft-java-exe': entry('14'),
        },
      });

      const converters = getConvertersJdk2Component(manifest);

      expect(selectRuntimeComponent(converters['windows-x64'], 11)).toBe(
        'java-runtime-alpha'
      );
    });
  });

  describe('getUniversalConfig', { tags: ['network'] }, async () => {
    const { BytesData } = await import('../../util/binary/bytesData');
    const { isError } = await import('../../util/error/error');
    const { minecraftRuntimeManifestUrl } = await import('./minecraft');

    // テスト収集時ではなく各テストの中で取得する
    // (取得に失敗した場合にテストが失敗として扱われ，`network`タグの再試行の対象になるようにする)
    const loadManifest = async () => {
      const bytesManifest = await BytesData.fromURL(
        minecraftRuntimeManifestUrl
      );
      if (isError(bytesManifest)) return bytesManifest;
      return bytesManifest.json(McRuntimeManifest);
    };

    test('getUniversalConfig', async () => {
      const mcRuntimeManifest = await loadManifest();
      assertOk(mcRuntimeManifest);

      // get Java17
      const runtime1 = await getUniversalConfig(
        'windows-x64',
        mcRuntimeManifest,
        JavaMajorVersion.parse(17)
      );
      assertOk(runtime1);
      expect(runtime1).toEqual({
        type: 'minecraft',
        version: 'java-runtime-gamma',
      });
      
      // get Java21 (Converted from Java23)
      const runtime2 = await getUniversalConfig(
        'windows-x64',
        mcRuntimeManifest,
        JavaMajorVersion.parse(23)
      );
      assertOk(runtime2);
      expect(runtime2).toEqual({
        type: 'minecraft',
        version: 'java-runtime-delta',
      });
    });

    test('check runtime universal versions', async () => {
      const { fromEntries } = await import('../../util/obj/obj');
      const mcRuntimeManifest = await loadManifest();
      assertOk(mcRuntimeManifest);

      // 検証用データに整形
      const cleanConfig = (obj: (typeof mcRuntimeManifest)['linux']) => {
        const runtimeComponentName = Object.keys(obj).filter(
          (k) =>
            !EXCLUDE_COMPONENTS.some((c) => c === k) &&
            (obj[k]?.length ?? 0) > 0
        );
        return fromEntries(
          runtimeComponentName.map((n) => [
            obj[n]?.[0].version.name?.match(/^(\d+)/)?.[1] ?? 'undefined',
            n,
          ])
        );
      };
      const linuxConfig = cleanConfig(mcRuntimeManifest.linux);
      const macConfig = cleanConfig(mcRuntimeManifest['mac-os']);
      const mac64Config = cleanConfig(mcRuntimeManifest['mac-os-arm64']);
      const winConfig = cleanConfig(mcRuntimeManifest['windows-x64']);

      // Manifestデータが正常に必要なObjectに変換されることを確認
      expect(getConvertersJdk2Component(mcRuntimeManifest)).toEqual({
        debian: linuxConfig,
        redhat: linuxConfig,
        'mac-os': macConfig,
        'mac-os-arm64': mac64Config,
        'windows-x64': winConfig,
      });
    });
  });
}
