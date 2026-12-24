import { assertOk } from 'app/test/util/assert';
import { describe, expect, test } from 'vitest';
import { Failable } from 'app/src-electron/schema/error';
import { AllVanillaVersion } from 'app/src-electron/schema/version';
import { Path } from 'app/src-electron/util/binary/path';
import { getVersionlist, VersionListLoader } from './base';

const VERSIONS = AllVanillaVersion.parse([{ id: '26.3', release: true }]);

/** URL からの取得を固定の一覧で置き換えた，テスト用の実装 */
class FixedVersionListLoader extends VersionListLoader<'vanilla'> {
  constructor(cachePath: Path) {
    super(cachePath, 'vanilla', AllVanillaVersion);
  }

  async getFromURL(): Promise<Failable<AllVanillaVersion>> {
    return VERSIONS;
  }
}

describe('getVersionlist', async () => {
  const workPath = new Path(__dirname).child('work', 'base');
  await workPath.emptyDir();

  test('キャッシュを保存できなくても，取得した一覧を返す', async () => {
    const cachePath = workPath.child('cache');
    // キャッシュの保存先のフォルダの位置にファイルを置き，all.json を書き込めなくする
    assertOk(await cachePath.child('vanilla').writeText('not a directory'));

    const res = await getVersionlist<'vanilla'>(
      false,
      new FixedVersionListLoader(cachePath)
    );

    assertOk(res);
    expect(res).toEqual(VERSIONS);
  });
});
