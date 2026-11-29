/**
 * Runtimeを生成するためのファクトリー
 *
 * Runtimeに関する情報（＝Manifest）とその処理を各Runtimeごとに実装することを想定
 */
import { z } from 'zod';
import { GroupProgressor } from 'app/src-electron/common/progress';
import { Failable } from 'app/src-electron/schema/error';
import {
  ManifestContent,
  ManifestDirectory,
  ManifestFile,
  ManifestLink,
} from 'app/src-electron/schema/manifest';
import { OsPlatform } from 'app/src-electron/schema/os';
import { Runtime, RuntimeManifest } from 'app/src-electron/schema/runtime';
import { BytesData } from 'app/src-electron/util/binary/bytesData';
import { Path } from 'app/src-electron/util/binary/path';
import { CacheableAccessor } from 'app/src-electron/util/cache';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { isError } from 'app/src-electron/util/error/error';
import { runtimeLoggers, RuntimeMeta } from './base';

type JavaExecName = {
  java: string;
  javaw: string;
};

export abstract class JavaRuntimeInstaller<
  RM extends RuntimeManifest,
  R extends Runtime,
> {
  /** RuntimeのManifestファイルを操作 */
  private accessor: CacheableAccessor<RM>;
  /** 設定するRuntimeの名前 */
  static readonly manifestName: Runtime['type'];

  protected constructor(accessor: CacheableAccessor<RM>) {
    this.accessor = accessor;
  }

  /**
   * Manifestのハンドラーを生成
   *
   * 以下のプログラムを継承先で実装すること
   * ```ts
   * static setRuntimeManifest(
   *   validator: z.ZodDefault<z.ZodType<AllManifest, any>>,
   *   manifestPath: Path,
   *   manifestUrl: string
   * ) {
   *   return new RuntimeManifest(
   *     this.getCacheableAccessor(validator, manifestPath, manifestUrl)
   *   );
   * }
   * ```
   *
   * このメソッドを呼び出すことで、RuntimeManifestのインスタンスを生成する
   */
  static setRuntimeManifest(
    _manifestPath: Path,
    _manifestUrl: string
  ): unknown {
    // 継承先で実装する（基底クラスのものを呼んだ場合は実装漏れであることを示す）
    return errorMessage.system.assertion({
      message: 'setRuntimeManifest() not implemented',
    });
  }

  /**
   * キャッシュに指定したデータを取得する
   */
  async getCache(): Promise<Failable<RM>> {
    return this.accessor.get();
  }

  protected static getCacheableAccessor<RM extends RuntimeManifest>(
    validator: z.ZodType<RM>,
    manifestPath: Path,
    manifestUrl: string
  ) {
    const getter = async (): Promise<Failable<RM>> => {
      const urlRes = await BytesData.fromUrlOrPath(manifestPath, manifestUrl);
      if (isError(urlRes)) return urlRes;
      return urlRes.json(validator);
    };

    const setter = async (value: RM): Promise<Failable<void>> => {
      return manifestPath.writeJson(value);
    };

    return new CacheableAccessor(getter, setter);
  }

  /**
   * Runtimeのバージョン（`java-runtime-alpha`など）を指定する
   */
  abstract getRuntimeVersion(runtime: R): string;

  /**
   * Runtime特有のManifestから標準的な表現である`ManifestContent`に整形する
   */
  protected abstract getManifestContent(
    manifest: RuntimeManifest,
    runtime: R,
    osPlatForm: OsPlatform
  ): Promise<Failable<ManifestContent>>;

  /**
   * Java実行ファイル名をOS別に指定する
   */
  protected abstract getRuntimeFileNames(osPlatForm: OsPlatform): JavaExecName;

  /**
   * 各Runtimeに対応したManifestから生成した必要なファイル一覧を`manifest`引数に渡すことで，
   * 必要なファイルの展開が実行される
   */
  protected async extractFilesFromManifest(
    installPath: Path,
    manifest: ManifestContent,
    progress?: GroupProgressor
  ): Promise<Failable<void>> {
    return _extractFilesFromManifest(installPath, manifest, progress);
  }

  /**
   * JavaRuntimeをダウンロードしておく場所
   */
  protected getInstallPath(
    installBasePath: Path,
    runtime: R,
    osPlatform: OsPlatform
  ): Path {
    return installBasePath.child(
      runtime.type,
      this.getRuntimeVersion(runtime),
      osPlatform
    );
  }

  /**
   * Manifestによって展開されたファイル群の中からJava実行ファイルのパスを取得する
   *
   * 第１戻値に`java`, 第２戻値に`javaw`が入る
   */
  protected manifest2JavaPath(
    manifestContent: ManifestContent,
    javaExecName: JavaExecName
  ): Failable<[[string, ManifestFile], [string, ManifestFile]]> {
    const java = Object.entries(manifestContent.files).find(
      (entry): entry is [string, ManifestFile] =>
        entry[0].endsWith(javaExecName.java) && entry[1].type === 'file'
    );
    if (java === undefined)
      return errorMessage.data.path.notFound({
        type: 'file',
        path: 'MISSING JAVA RUNTIME FILE PATH',
      });

    const javaw = Object.entries(manifestContent.files).find(
      (entry): entry is [string, ManifestFile] =>
        entry[0].endsWith(javaExecName.javaw) && entry[1].type === 'file'
    );
    if (javaw === undefined)
      return errorMessage.data.path.notFound({
        type: 'file',
        path: 'MISSING JAVAW RUNTIME FILE PATH',
      });

    return [java, javaw];
  }

  /**
   * `installBasePath`に指定した場所を基準にRuntimeをインストールする
   */
  async install(
    installBasePath: Path,
    runtime: R,
    osPlatform: OsPlatform,
    progress?: GroupProgressor
  ): Promise<Failable<RuntimeMeta>> {
    const logger = runtimeLoggers().install({
      installBasePath: installBasePath.path,
      runtime,
      osPlatform,
    });

    // RuntimeのManifestを取得
    const allManifest = await this.getCache();
    if (isError(allManifest)) return allManifest;
    logger.info('Get `all-manifest` successfully');

    // 取得したManifestから対象のOSのManifestを取得
    const osManifest = await this.getManifestContent(
      allManifest,
      runtime,
      osPlatform
    );
    if (isError(osManifest)) return osManifest;
    logger.info('Get a manifest for target OS successfully');

    // 取得したManifestから必要なファイル類を生成する
    const installPath = this.getInstallPath(
      installBasePath,
      runtime,
      osPlatform
    );
    const extractRes = await this.extractFilesFromManifest(
      installPath,
      osManifest,
      progress
    );
    if (isError(extractRes)) {
      logger.error('Extract files from manifest failed', extractRes);
      return errorMessage.core.runtime.installFailed({
        runtimeType: runtime.type,
        targetOs: osPlatform,
        version: this.getRuntimeVersion(runtime),
      });
    }
    logger.info('Extract files from manifest successfully');

    // 生成したファイル群の中から実行パスを特定する
    const runtimeFileNames = this.getRuntimeFileNames(osPlatform);
    const javaPaths = this.manifest2JavaPath(osManifest, runtimeFileNames);
    if (isError(javaPaths)) return javaPaths;
    logger.info('Get java path successfully And completed installation');

    return {
      base: { path: installPath.path },
      java: {
        path: installPath.child(javaPaths[0][0]).path,
        sha1: javaPaths[0][1].downloads.raw.sha1,
      },
      javaw: {
        path: installPath.child(javaPaths[1][0]).path,
        sha1: javaPaths[1][1].downloads.raw.sha1,
      },
    };
  }
}

// テスト用に実装を分離
async function _extractFilesFromManifest(
  installPath: Path,
  manifest: ManifestContent,
  progress?: GroupProgressor
): Promise<Failable<void>> {
  const emptied = await installPath.emptyDir();
  if (isError(emptied)) return emptied;

  const entries = Object.entries(manifest.files);
  // 種類（ディレクトリ・リンク・ファイル）ごとに分ける
  const items = entries.map(([k, v]) => ({
    path: installPath.child(k),
    entry: v,
  }));
  const directory = items.filter(
    (x): x is { path: Path; entry: ManifestDirectory } =>
      x.entry.type === 'directory'
  );
  const link = items.filter(
    (x): x is { path: Path; entry: ManifestLink } => x.entry.type === 'link'
  );
  const file = items.filter(
    (x): x is { path: Path; entry: ManifestFile } => x.entry.type === 'file'
  );

  // progress 対応
  let processed = 0;
  const numeric = progress?.numeric('file', entries.length);
  const subtitle = progress?.subtitle({
    key: 'server.readyJava.file',
    args: {
      path: '',
    },
  });

  if (directory.length > 0) {
    const made = await Promise.all(
      directory.map(async ({ path }) => {
        subtitle?.setSubtitle({
          key: 'server.readyJava.file',
          args: { path: path.path },
        });
        const result = await path.mkdir();
        numeric?.setValue(processed++);
        return result;
      })
    );
    // 1つでも作成できなかった場合はエラーを返す
    const madeError = made.find(isError);
    if (madeError !== undefined) return madeError;
  }

  if (file.length > 0) {
    const res = await Promise.all(
      file.map(async ({ path, entry }) => {
        subtitle?.setSubtitle({
          key: 'server.readyJava.file',
          args: { path: path.path },
        });
        const result = await BytesData.fromPathOrUrl(
          path,
          entry.downloads.raw.url,
          { value: entry.downloads.raw.sha1, type: 'sha1' },
          false,
          undefined,
          entry.executable
        );
        numeric?.setValue(processed++);
        return result;
      })
    );
    const err = res.find(isError);
    if (err) return err;
  }

  if (link.length > 0) {
    const results = await Promise.all(
      link.map(async ({ path, entry }) => {
        subtitle?.setSubtitle({
          key: 'server.readyJava.file',
          args: { path: path.path },
        });
        // リンク先はリンクのあるフォルダからの相対パス（シンボリックリンクと同じ）
        const linked = await path.mklink(path.parent().child(entry.target));
        numeric?.setValue(processed++);
        return linked;
      })
    );
    const err = results.find(isError);
    if (err) return err;
  }
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;

  describe('runtime manifest base', async () => {
    const { Path } = await import('src-electron/util/binary/path');

    // 一時使用フォルダを初期化
    const workPath = new Path(__dirname).child('work', 'manifest');
    await workPath.emptyDir();

    // 実際にはUrlにアクセスせず、url文字列を結果として返す
    const urlCreateReadStreamSpy = vi.spyOn(BytesData, 'fromURL');
    urlCreateReadStreamSpy.mockImplementation(async function (url: string) {
      return BytesData.fromText(url);
    });

    const file = (url: string) => ({
      type: 'file' as const,
      executable: false,
      downloads: {
        raw: { url, sha1: '', size: 111 },
      },
    });
    const directory = { type: 'directory' as const };

    const testCases: TestCase[] = [
      {
        explain: 'file',
        manifest: { 'foo.txt': file('https://a.com/') },
        files: [{ path: 'foo.txt', value: 'https://a.com/' }],
      },
      {
        explain: 'subfile',
        manifest: {
          foo: directory,
          'foo/bar.txt': file('https://foo/bar.com/'),
          'bar.txt': file('https://bar.com/'),
          buz: directory,
        },
        files: [
          { path: 'foo/bar.txt', value: 'https://foo/bar.com/' },
          { path: 'bar.txt', value: 'https://bar.com/' },
        ],
        dirs: [{ path: 'foo' }, { path: 'buz' }],
      },
      {
        // リンク先は，リンクのあるフォルダからの相対パスで指定される（Java のランタイムのライセンスのファイルなど）
        explain: 'link',
        manifest: {
          legal: directory,
          'legal/java.base': directory,
          'legal/java.base/LICENSE': file('https://a.com/'),
          'legal/java.compiler': directory,
          'legal/java.compiler/LICENSE': {
            type: 'link',
            target: '../java.base/LICENSE',
          },
        },
        links: [
          { path: 'legal/java.compiler/LICENSE', value: 'https://a.com/' },
        ],
      },
      {
        // フォルダへのリンク（Linux の jre-legacy の man/ja など）
        explain: 'directory link',
        manifest: {
          man: directory,
          'man/ja_JP.UTF-8': directory,
          'man/ja_JP.UTF-8/java.1': file('https://man.com/'),
          'man/ja': { type: 'link', target: 'ja_JP.UTF-8' },
        },
        files: [{ path: 'man/ja/java.1', value: 'https://man.com/' }],
      },
    ];

    test.each(
      testCases.map((testCase, index) => ({
        explain: testCase.explain,
        testCase,
        index,
      }))
    )('$explain', async ({ testCase, index }) => {
      const dirPath = workPath.child(`${index}`);
      await dirPath.remove();
      const res = await _extractFilesFromManifest(dirPath, {
        files: testCase.manifest,
      });
      expect(isError(res)).toBe(false);

      for (const file of testCase.files ?? []) {
        expect(await dirPath.child(file.path).readText()).toBe(file.value);
      }
      // リンクはリンク先と同じ内容を持つ（ハードリンクのため，リンクの数が 2 以上になる）
      for (const link of testCase.links ?? []) {
        expect(await dirPath.child(link.path).readText()).toBe(link.value);
        const stat = await dirPath.child(link.path).stat();
        assertOk(stat);
        expect(stat.nlink).toBeGreaterThan(1);
      }
      for (const dir of testCase.dirs ?? []) {
        expect(await dirPath.child(dir.path).isDirectory()).toBe(true);
      }
    });

    type TestCase = {
      explain: string;
      manifest: ManifestContent['files'];
      files?: { path: string; value: string }[];
      links?: { path: string; value: string }[];
      dirs?: { path: string }[];
    };
  });
}
