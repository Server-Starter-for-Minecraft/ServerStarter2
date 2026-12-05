import { z } from 'zod';
import { Failable } from 'app/src-electron/schema/error';
import { BytesData } from 'app/src-electron/util/binary/bytesData';
import { Path } from 'app/src-electron/util/binary/path';
import { isError, isValid } from 'app/src-electron/util/error/error';
import { asBrand } from 'app/src-electron/util/zod/brand';
import { AllMohistmcVersion, VersionId } from '../../../schema/version';
import { VersionListLoader } from './base';

// Mohistのバージョン一覧を返すURLとその解析パーサー
const mohistAllVersionsURL = 'https://api.mohistmc.com/project/mohist/versions';
const mohistAllVersionsZod = z.object({ name: z.string() }).array();

// 各バージョンのビルド情報一覧を返すURLとその解析パーサー
const mohistEachVersionURL = (versionName: string) =>
  `https://api.mohistmc.com/project/mohist/${versionName}/builds`;
const mohistEachVersionZod = z
  .object({
    id: z.number(),
    file_sha256: z.string().optional(),
    build_date: z.string().optional(),
    commit: z.object({
      hash: z.string(),
      changelog: z.string(),
      author: z.string(),
      commit_date: z.string(),
    }),
    loader: z
      .object({
        forge_version: z.string().optional(),
        neoforge_version: z.string().optional(),
      })
      .optional(),
  })
  .array()
  .min(1);

// Jarのダウンロードリンク
const mohistJarURL = (versionName: string, buildId: number) =>
  `https://api.mohistmc.com/project/mohist/${versionName}/builds/${buildId}/download`;

/**
 * Mohist版のVersionLoaderを作成
 */
export class MohistMCVersionLoader extends VersionListLoader<'mohistmc'> {
  constructor(cachePath: Path) {
    super(cachePath, 'mohistmc', AllMohistmcVersion);
  }

  async getFromURL() {
    // 全バージョンのメタ情報を読み込み
    const allVerMeta = await this.loadAllVersion();
    if (isError(allVerMeta)) return allVerMeta;

    // メタ情報を各バージョンオブジェクトに変換
    const results = await Promise.all(
      allVerMeta.reverse().map(loadEachVersion)
    );
    return results.filter(isValid);
  }

  /**
   * 全てのバージョンのメタ情報を収集
   */
  private async loadAllVersion(): Promise<Failable<string[]>> {
    const jsonBytes = await BytesData.fromURL(mohistAllVersionsURL);
    if (isError(jsonBytes)) return jsonBytes;
    const parsedJson = await jsonBytes.json(mohistAllVersionsZod);
    if (isError(parsedJson)) return parsedJson;

    const versions = parsedJson.map((v) => v.name);

    // idsをバージョン順に並び替え
    await this.sortIds(versions);
    return versions.reverse();
  }
}

/**
 * メタ情報から当該バージョンのオブジェクトを生成
 */
async function loadEachVersion(
  versionName: string
): Promise<Failable<AllMohistmcVersion[number]>> {
  const jsonBytes = await BytesData.fromURL(mohistEachVersionURL(versionName));
  if (isError(jsonBytes)) return jsonBytes;
  const parsedEachVerJson = await jsonBytes.json(mohistEachVersionZod);
  if (isError(parsedEachVerJson)) return parsedEachVerJson;

  const builds = sortBuildsNewestFirst(
    parsedEachVerJson
      .filter((b) => b.id)
      .map((b) => {
        return {
          id: b.id,
          name: b.commit.hash,
          forge_version: b.loader?.forge_version,
          jar: {
            sha256: b.file_sha256,
            url: mohistJarURL(versionName, b.id),
          },
        };
      })
  );

  return {
    id: asBrand(VersionId, versionName),
    builds,
  };
}

/**
 * ビルドを新しい順（ビルド番号の降順）に並べる
 *
 * 画面とサーバーの準備では先頭のビルドを最新（推奨）として扱う。
 * APIの返す順序は保証されていない（以前は古い順，現在は公開日の新しい順で，公開日とビルド番号の順も一部食い違う）ため，
 * サーバー側で採番されるビルド番号で並べる
 *
 * @param builds ビルドの一覧
 * @returns 新しい順に並べた一覧（元の一覧は変更しない）
 */
function sortBuildsNewestFirst<T extends { id: number }>(builds: T[]): T[] {
  return [...builds].sort((a, b) => b.id - a.id);
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;
  const assertDefined: typeof assertions.assertDefined =
    assertions.assertDefined;
  test('API の返す順序によらず，ビルドは新しい順（ビルド番号の降順）に並ぶ', async () => {
    // 1.16.5 のAPIの返す順序（公開日の新しい順で，ビルド番号の順とは一部食い違う）
    const apiOrder = [362, 175, 105, 96, 92, 91, 62, 63, 64, 65];
    const response = apiOrder.map((id) => ({
      id,
      commit: { hash: `hash${id}`, changelog: '', author: '', commit_date: '' },
    }));
    const spy = vi
      .spyOn(BytesData, 'fromURL')
      .mockImplementation(async () =>
        BytesData.fromBuffer(Buffer.from(JSON.stringify(response)))
      );
    try {
      const version = await loadEachVersion('1.16.5');
      assertOk(version);
      // 画面とサーバーの準備では，先頭のビルドを最新（推奨）として扱う
      expect(version.builds.map((b) => b.id)).toEqual([
        362, 175, 105, 96, 92, 91, 65, 64, 63, 62,
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  test(
    'mohist correct jar download',
    { tags: ['network'], timeout: 60 * 10 ** 3 },
    async () => {
      const ver = '1.20.1';
      const build = 157;

      // バージョンの中のビルド一覧を取得
      const allVers = await loadEachVersion(ver);
      assertOk(allVers);

      // ビルド一覧から対象のビルドを取得
      const targetVer = allVers.builds.find((b) => b.id === build);
      assertDefined(targetVer, `build ${build} not found`);

      // ビルドのjarをダウンロード（テスト対象は必ずHashを有しているため，Undefinedを握りつぶす）
      const hash = {
        type: 'sha256' as const,
        value: targetVer.jar.sha256 ?? '',
      };
      const jar = await BytesData.fromURL(targetVer.jar.url, hash);

      // Hashの検証まで含めて正常にデータがダウンロードできたことを確認
      expect(isError(jar)).toBe(false);
    }
  );
}
