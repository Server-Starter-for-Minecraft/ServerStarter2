import { assertOk } from 'app/test/util/assert';
import { describe, expect, test } from 'vitest';
import { Failable } from 'app/src-electron/schema/error';
import { SpigotVersion, VanillaVersion } from 'app/src-electron/schema/version';
import { Path } from 'app/src-electron/util/binary/path';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { isError } from 'app/src-electron/util/error/error';
import { sleep } from 'app/src-electron/util/promise/sleep';
import { JsonSourceHandler } from 'app/src-electron/util/wrapper/jsonFile';
import { getJarPath, ReadyVersion } from './base';
import {
  getVersionJsonObj,
  getVersionJsonPath,
  VersionJson,
} from './utils/versionJson';

/** キャッシュ生成処理の実行状況の記録 */
type GenerationRecord = {
  /** 生成処理が実行された回数 */
  count: number;
  /** 実行中の生成処理の数 */
  running: number;
  /** 同時に実行された生成処理の最大数 */
  maxRunning: number;
};

/**
 * キャッシュの生成に時間がかかるサーバーを模したテスト用の実装
 *
 * 生成処理の実行状況を，コンストラクタで渡された記録に書き込む
 */
class SlowReadyVersion extends ReadyVersion<VanillaVersion> {
  constructor(
    version: VanillaVersion,
    cacheFolder: Path,
    private record: GenerationRecord
  ) {
    super(version, cacheFolder);
  }

  get serverID() {
    return this._version.id;
  }

  protected async generateVersionJson(): Promise<Failable<VersionJson>> {
    return {
      download: { url: 'https://example.com/server.jar' },
      arguments: ['-jar', { embed: 'JAR_PATH' }],
    };
  }

  protected async generateCachedJar(
    _verJsonHandler: JsonSourceHandler<VersionJson>
  ): Promise<Failable<void>> {
    this.record.count++;
    this.record.running++;
    this.record.maxRunning = Math.max(
      this.record.maxRunning,
      this.record.running
    );
    try {
      await sleep(300);
      await getJarPath(this.cachePath).writeText('jar');
    } finally {
      this.record.running--;
    }
  }
}

describe('ReadyVersion', async () => {
  const workPath = new Path(__dirname).child('work', 'base');
  await workPath.emptyDir();
  const cacheFolder = workPath.child('cache');

  test('同じバージョンを同時に準備しても，キャッシュの生成は1度だけ行われる', async () => {
    const version = VanillaVersion.parse({
      type: 'vanilla',
      id: '26.3',
      release: true,
    });
    const serverPaths = [workPath.child('server1'), workPath.child('server2')];
    const record: GenerationRecord = { count: 0, running: 0, maxRunning: 0 };

    // 複数のワールドを同時に起動した状況を再現する
    const results = await Promise.all(
      serverPaths.map(async (serverPath) =>
        new SlowReadyVersion(
          version,
          cacheFolder,
          record
        ).completeReady4VersionFiles(serverPath, async () => {})
      )
    );

    // どちらの準備も成功し，それぞれにJarが設置されるはず
    for (const res of results) expect(isError(res)).toBe(false);
    for (const serverPath of serverPaths) {
      expect(await getJarPath(serverPath).exists()).toBe(true);
    }
    // キャッシュの生成は重ならず，2回目は生成済みのキャッシュを利用するはず
    expect(record.maxRunning).toBe(1);
    expect(record.count).toBe(1);
  });
});

/**
 * version.json の Java の指定（javaVersion）だけを変えられる，テスト用の実装
 */
class JavaVersionReadyVersion extends ReadyVersion<VanillaVersion> {
  constructor(
    version: VanillaVersion,
    cacheFolder: Path,
    private javaVersion: VersionJson['javaVersion']
  ) {
    super(version, cacheFolder);
  }

  get serverID() {
    return this._version.id;
  }

  protected async generateVersionJson(): Promise<Failable<VersionJson>> {
    return {
      download: { url: 'https://example.com/server.jar' },
      arguments: ['-jar', { embed: 'JAR_PATH' }],
      javaVersion: this.javaVersion,
    };
  }

  protected async generateCachedJar(): Promise<Failable<void>> {
    await getJarPath(this.cachePath).writeText('jar');
  }
}

describe('サーバーの起動に使うランタイム', async () => {
  const workPath = new Path(__dirname).child('work', 'base-runtime');
  await workPath.emptyDir();

  test.each([
    {
      id: 'runtime-1',
      title:
        'Minecraft が配布するランタイムの名前があれば，そのランタイムを使う',
      javaVersion: { component: 'java-runtime-delta', majorVersion: 21 },
      expected: { type: 'minecraft', version: 'java-runtime-delta' },
    },
    {
      id: 'runtime-2',
      title: '知らないランタイムの名前の場合は，Java のバージョンで指定する',
      javaVersion: { component: 'java-runtime-unknown', majorVersion: 25 },
      expected: { type: 'universal', majorVersion: 25 },
    },
    {
      id: 'runtime-3',
      title: 'ランタイムの名前が無い場合は，Java のバージョンで指定する',
      javaVersion: { majorVersion: 17 },
      expected: { type: 'universal', majorVersion: 17 },
    },
    {
      id: 'runtime-4',
      title: 'Java の指定が無い場合は，古いバージョン向けのランタイムを使う',
      javaVersion: undefined,
      expected: { type: 'minecraft', version: 'jre-legacy' },
    },
  ])('$title', async ({ id, javaVersion, expected }) => {
    const version = VanillaVersion.parse({
      type: 'vanilla',
      id,
      release: true,
    });
    const caseFolder = workPath.child(id);
    const res = await new JavaVersionReadyVersion(
      version,
      caseFolder.child('cache'),
      javaVersion
    ).completeReady4VersionFiles(caseFolder.child('server'), async () => {});

    assertOk(res);
    expect(res.runtime).toEqual(expected);
  });
});

/**
 * 起動の引数の組み立てを確かめるための，ダウンロードを行わない Spigot のテスト用の実装
 *
 * 引数は実際の Spigot と同じく，バニラ用の既定の引数を使う
 */
class OfflineSpigotVersion extends ReadyVersion<SpigotVersion> {
  get serverID() {
    return this._version.id;
  }

  protected async generateVersionJson(): Promise<Failable<VersionJson>> {
    return getVersionJsonObj('https://example.com/server.jar', true);
  }

  protected async generateCachedJar(): Promise<Failable<void>> {
    return getJarPath(this.cachePath).writeText('jar');
  }
}

describe('Bukkit 系のサーバーの起動の引数', async () => {
  const workPath = new Path(__dirname).child('work', 'base-bukkit');
  await workPath.emptyDir();

  const version = SpigotVersion.parse({ type: 'spigot', id: '1.12.2' });

  test('Spigot 1.12.2 は `nogui` で画面を開かないよう指定し，log4j の設定ファイルを差し替えずに起動する', async () => {
    const serverPath = workPath.child('server');
    const res = await new OfflineSpigotVersion(
      version,
      workPath.child('cache')
    ).completeReady4VersionFiles(serverPath, async () => {});
    assertOk(res);

    const command = res.getCommand({ jvmArgs: [] });
    // 1.12.2 の CraftBukkit は `--nogui` を認識せず停止する（#347）
    expect(command).toContain('nogui');
    expect(command).not.toContain('--nogui');
    // Mojang の log4j の設定ファイルを使うと，コンソールに出力されなくなる（#346）
    expect(command).toContain('-Dlog4j2.formatMsgNoLookups=true');
    expect(command.some((arg) => arg.includes('log4j.configurationFile'))).toBe(
      false
    );
    expect(await serverPath.child('log4j2_112-116.xml').exists()).toBe(false);
  });

  test('以前のバージョンで作成したキャッシュ（`--nogui` を含む version.json）でも，`--nogui` を付けずに起動する', async () => {
    const readyOperator = new OfflineSpigotVersion(
      version,
      workPath.child('old-cache')
    );
    // バージョンを記録する前の形式の version.json
    await getVersionJsonPath(readyOperator.cachePath).writeJson({
      download: { url: 'https://example.com/server.jar' },
      arguments: [
        { embed: 'JVM_ARGUMENT' },
        '-Dfile.encoding=UTF-8',
        { embed: 'LOG4J_ARG' },
        '-jar',
        { embed: 'JAR_PATH' },
        '--nogui',
        // キャッシュの version.json が使われたことを確かめる目印
        '--old-cache-marker',
      ],
    });

    const res = await readyOperator.completeReady4VersionFiles(
      workPath.child('old-cache-server'),
      async () => {}
    );
    assertOk(res);

    const command = res.getCommand({ jvmArgs: [] });
    expect(command).toContain('--old-cache-marker');
    expect(command).toContain('nogui');
    expect(command).not.toContain('--nogui');
  });
});

/**
 * 作成済みの `version.json` を作り直そうとして，オフラインのために失敗するサーバーのテスト用の実装
 */
class OfflineRegenerateVersion extends ReadyVersion<VanillaVersion> {
  get serverID() {
    return this._version.id;
  }

  protected async needsRegenerateVersionJson(): Promise<boolean> {
    return true;
  }

  protected async generateVersionJson(): Promise<Failable<VersionJson>> {
    return errorMessage.data.url.fetch({
      url: 'https://example.com/version.json',
      status: 0,
      statusText: 'offline',
    });
  }

  protected async generateCachedJar(): Promise<Failable<void>> {
    return getJarPath(this.cachePath).writeText('jar');
  }
}

describe('作成済みの version.json の作り直し', async () => {
  const workPath = new Path(__dirname).child('work', 'base-regenerate');
  await workPath.emptyDir();

  // Log4Shell の対策で設定ファイルを取得しない（通信しない）バージョンを使う
  const version = VanillaVersion.parse({
    type: 'vanilla',
    id: '1.20.4',
    release: true,
  });

  test('作り直しに失敗しても，作成済みの version.json があれば以前の指定のまま起動する', async () => {
    const readyOperator = new OfflineRegenerateVersion(
      version,
      workPath.child('cache')
    );
    await getVersionJsonPath(readyOperator.cachePath).writeJson(
      getVersionJsonObj('https://example.com/server.jar', true, undefined, {
        component: 'java-runtime-gamma',
      })
    );

    const res = await readyOperator.completeReady4VersionFiles(
      workPath.child('server'),
      async () => {}
    );
    assertOk(res);
    expect(res.runtime).toEqual({
      type: 'minecraft',
      version: 'java-runtime-gamma',
    });
  });

  test('version.json が無い場合は，作成の失敗をエラーとして返す', async () => {
    const res = await new OfflineRegenerateVersion(
      version,
      workPath.child('empty-cache')
    ).completeReady4VersionFiles(workPath.child('server2'), async () => {});
    expect(isError(res)).toBe(true);
  });
});
