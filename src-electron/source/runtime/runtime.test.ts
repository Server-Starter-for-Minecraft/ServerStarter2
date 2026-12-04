import { assertOk } from 'app/test/util/assert';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { JavaMajorVersion, Runtime } from 'app/src-electron/schema/runtime';
import { BytesData } from 'app/src-electron/util/binary/bytesData';
import { Path } from 'app/src-electron/util/binary/path';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { isError } from 'app/src-electron/util/error/error';
import { sleep } from 'app/src-electron/util/promise/sleep';
import { minecraftRuntimeManifestUrl } from './minecraft';
import { RuntimeContainer } from './runtime';

// runtime.ts の in-source テスト（work/runtime）とは別のフォルダを使う（並列に実行しても互いのファイルを消さないため）
const workPath = new Path(__dirname).child(
  'work',
  new Path(__filename).stemname()
);

/** 導入するランタイム（Minecraft 公式が配布する Java） */
const RUNTIME = {
  type: 'minecraft',
  version: 'java-runtime-epsilon',
} as const satisfies Runtime;

/** 対象の OS のランタイムのファイル一覧（マニフェスト）の URL */
const OS_MANIFEST_URL =
  'https://example.com/java-runtime-epsilon/manifest.json';

/** 配布されるファイルの URL と内容 */
const FILES = {
  java: { url: 'https://example.com/bin/java.exe', content: 'java binary' },
  javaw: { url: 'https://example.com/bin/javaw.exe', content: 'javaw binary' },
};

/** ファイルの取得にかかる時間（並行した導入が重なるようにする） */
const DOWNLOAD_DELAY_MS = 100;

/** URL ごとの取得回数 */
let fetchCounts: Map<string, number>;

/** 文字列の SHA-1 を求める */
async function sha1(text: string) {
  const data = await BytesData.fromText(text);
  assertOk(data);
  const hash = await data.hash('sha1');
  assertOk(hash);
  return hash;
}

/**
 * 配布元の代わりに，ランタイムのマニフェストとファイルを返すようにする
 *
 * 1 種類のランタイム（windows-x64 の java-runtime-epsilon）だけを配布する
 */
async function serveRuntime() {
  const allManifest = {
    linux: {},
    'mac-os': {},
    'mac-os-arm64': {},
    'windows-arm64': {},
    'windows-x64': {
      [RUNTIME.version]: [
        {
          manifest: { sha1: '', size: 0, url: OS_MANIFEST_URL },
          version: { name: '25.0.1', released: '2025-10-21T00:00:00+00:00' },
        },
      ],
    },
  };
  const file = async ({ url, content }: { url: string; content: string }) => ({
    type: 'file',
    executable: true,
    downloads: {
      raw: { url, sha1: await sha1(content), size: content.length },
    },
  });
  const osManifest = {
    files: {
      bin: { type: 'directory' },
      'bin/java.exe': await file(FILES.java),
      'bin/javaw.exe': await file(FILES.javaw),
    },
  };
  const responses = new Map<string, string>([
    [minecraftRuntimeManifestUrl, JSON.stringify(allManifest)],
    [OS_MANIFEST_URL, JSON.stringify(osManifest)],
    [FILES.java.url, FILES.java.content],
    [FILES.javaw.url, FILES.javaw.content],
  ]);

  vi.spyOn(BytesData, 'fromURL').mockImplementation(async (url: string) => {
    fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
    await sleep(DOWNLOAD_DELAY_MS);
    const body = responses.get(url);
    if (body === undefined) {
      return errorMessage.data.url.fetch({
        url,
        status: 0,
        statusText: 'URL is not mocked in this test',
      });
    }
    return BytesData.fromText(body);
  });
}

/** ランタイムの導入先（キャッシュ）を空にした状態のコンテナを用意する */
async function createContainer() {
  const cachePath = workPath.child('cache');
  const emptied = await cachePath.emptyDir();
  expect(isError(emptied)).toBe(false);
  // universal（メジャーバージョン指定）は，配布している唯一のランタイムに対応させる
  return new RuntimeContainer(cachePath, async () => RUNTIME);
}

beforeEach(async () => {
  fetchCounts = new Map();
  await serveRuntime();
});

describe('RuntimeContainer.ready', () => {
  test('同じランタイムを同時に要求しても，すべての要求が導入されたランタイムを受け取る', async () => {
    const container = await createContainer();

    // 複数のワールドを同時に起動した場合と同じく，同じランタイムを並行して要求する
    // （メジャーバージョンでの指定も，同じランタイムの要求になる）
    const results = await Promise.all([
      container.ready(RUNTIME, 'windows-x64', true),
      container.ready(RUNTIME, 'windows-x64', true),
      container.ready(
        { type: 'universal', majorVersion: JavaMajorVersion.parse(25) },
        'windows-x64',
        true
      ),
    ]);

    for (const result of results) {
      assertOk(result);
      expect(await result.readText()).toBe(FILES.javaw.content);
    }
    // 導入は 1 回だけ行い，後から要求されたものは導入済みのランタイムを使う
    expect(fetchCounts.get(FILES.javaw.url)).toBe(1);
  });

  test('導入済みのランタイムは，再び導入せずに使う', async () => {
    const container = await createContainer();

    const first = await container.ready(RUNTIME, 'windows-x64', true);
    assertOk(first);
    const second = await container.ready(RUNTIME, 'windows-x64', false);
    assertOk(second);

    expect(await second.readText()).toBe(FILES.java.content);
    expect(fetchCounts.get(FILES.java.url)).toBe(1);
  });
});
