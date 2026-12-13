import { assertOk } from 'app/test/util/assert';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { WorldID } from 'app/src-electron/schema/world';
import { LEVEL_NAME } from 'app/src-electron/source/const';
import { Path } from 'app/src-electron/util/binary/path';
import { genUUIDOf } from 'app/src-electron/util/random/uuid';

const workPath = new Path(__dirname).child('work', 'base');

// 導入したコンテンツはキャッシュにもコピーされるため，開発用のキャッシュを汚さないように作業フォルダへ差し替える
vi.mock('app/src-electron/source/const', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('app/src-electron/source/const')>();
  const { Path } = await import('app/src-electron/util/binary/path');
  const base = new Path(__dirname).child('work', 'base', 'cache');
  return {
    ...original,
    DATAPACK_CACHE_PATH: base.child('datapacks'),
    PLUGIN_CACHE_PATH: base.child('plugins'),
    MOD_CACHE_PATH: base.child('mods'),
  };
});
// キャッシュへのコピーに失敗した場合の通知はテストでは送らない
vi.mock('app/src-electron/core/api', () => ({
  api: { send: { Error: vi.fn() } },
}));

const { modFiles } = await import('./mod/mod');
const { datapackFiles } = await import('./datapack/datapack');

const sourceDir = workPath.child('source');
const serverPath = workPath.child('server');
const cachePath = workPath.child('cache');

beforeEach(async () => {
  await workPath.emptyDir();
  await sourceDir.mkdir(true);
  await serverPath.mkdir(true);
});

describe('追加コンテンツのワールドへの導入', () => {
  test('jar ファイルの MOD を導入でき，キャッシュにもコピーされる', async () => {
    const jarPath = sourceDir.child('SampleMod.jar');
    await jarPath.writeText('dummy jar');
    const newMod = await modFiles.loadNew(jarPath);
    assertOk(newMod);

    const saved = await modFiles.save(serverPath, [newMod]);

    expect(saved.errors).toEqual([]);
    expect(await serverPath.child('mods', 'SampleMod.jar').readText()).toBe(
      'dummy jar'
    );
    // キャッシュへのコピーは待機せずに行われるため，完了を待つ
    await vi.waitFor(async () => {
      expect(await cachePath.child('mods', 'SampleMod.jar').exists()).toBe(
        true
      );
    });
  });

  test('同名のコンテンツを新しく導入すると，ワールドとキャッシュのコンテンツを上書きする', async () => {
    // 同名の古い MOD が，ワールドとキャッシュの両方にある
    await serverPath.child('mods', 'SampleMod.jar').writeText('old jar');
    await cachePath.child('mods', 'SampleMod.jar').writeText('old jar');

    const jarPath = sourceDir.child('SampleMod.jar');
    await jarPath.writeText('new jar');
    const newMod = await modFiles.loadNew(jarPath);
    assertOk(newMod);

    const saved = await modFiles.save(serverPath, [newMod]);

    expect(saved.errors).toEqual([]);
    expect(await serverPath.child('mods', 'SampleMod.jar').readText()).toBe(
      'new jar'
    );
    // キャッシュへのコピーは待機せずに行われるため，完了を待つ
    await vi.waitFor(async () => {
      expect(await cachePath.child('mods', 'SampleMod.jar').readText()).toBe(
        'new jar'
      );
    });
  });

  test('フォルダのデータパックを導入でき，導入元に余計なフォルダを作らない', async () => {
    const packPath = sourceDir.child('SamplePack');
    await packPath
      .child('pack.mcmeta')
      .writeText(
        JSON.stringify({ pack: { pack_format: 48, description: 'sample' } })
      );
    const newPack = await datapackFiles.loadNew(packPath);
    assertOk(newPack);

    const saved = await datapackFiles.save(serverPath, [newPack]);

    expect(saved.errors).toEqual([]);
    const installed = serverPath.child(LEVEL_NAME, 'datapacks', 'SamplePack');
    expect(await installed.child('pack.mcmeta').exists()).toBe(true);
    // 導入元・導入先のデータパックの中身は pack.mcmeta のみのまま
    await vi.waitFor(async () => {
      // フォルダの作成後に中身がコピーされるため，中身のコピーの完了を待つ
      expect(
        await cachePath.child('datapacks', 'SamplePack', 'pack.mcmeta').exists()
      ).toBe(true);
    });
    for (const dir of [packPath, installed]) {
      const children = await dir.iter();
      assertOk(children);
      expect(children.map((p) => p.basename())).toEqual(['pack.mcmeta']);
    }
  });

  test('有効なコンテンツでないものは導入せずエラーを返す', async () => {
    const textPath = sourceDir.child('NotMod.txt');
    await textPath.writeText('not a mod');

    const saved = await modFiles.save(serverPath, [
      {
        kind: 'mod',
        type: 'new',
        name: 'NotMod',
        ext: '.txt',
        path: textPath.path,
        isFile: true,
      },
    ]);

    expect(saved.errors).toHaveLength(1);
    expect(await serverPath.child('mods', 'NotMod.txt').exists()).toBe(false);
  });
});

describe('導入済みの追加コンテンツの読み込み', () => {
  test('コンテンツのフォルダを作れない場合は，空の一覧とエラーを返す', async () => {
    // ワールドのフォルダの位置に通常ファイルを置き，datapacks フォルダを作れなくする
    await serverPath.child(LEVEL_NAME).writeText('not a directory');

    const loaded = await datapackFiles.load(serverPath, genUUIDOf(WorldID));

    expect(loaded.value).toEqual({ contents: [], failed: [] });
    expect(loaded.errors).toHaveLength(1);
    expect(loaded.errors[0]).toMatchObject({
      key: 'data.path.creationFailed',
      arg: {
        type: 'directory',
        path: serverPath.child(LEVEL_NAME, 'datapacks').path,
      },
    });
  });
});

describe('読み込みに失敗した追加コンテンツ', () => {
  test('読み込めなかったコンテンツを，名前とエラーとともに一覧で返す', async () => {
    // pack.mcmeta の無いフォルダは，データパックとして読み込めない
    const datapacks = serverPath.child(LEVEL_NAME, 'datapacks');
    await datapacks.child('BrokenPack').mkdir(true);
    await datapacks
      .child('ValidPack', 'pack.mcmeta')
      .writeText(
        JSON.stringify({ pack: { pack_format: 48, description: 'valid' } })
      );

    const loaded = await datapackFiles.load(serverPath, genUUIDOf(WorldID));

    expect(loaded.value.contents.map((d) => d.name)).toEqual(['ValidPack']);
    expect(loaded.value.failed).toHaveLength(1);
    expect(loaded.value.failed[0]).toMatchObject({
      name: 'BrokenPack',
      ext: '',
      isFile: false,
      error: { key: 'data.path.notFound' },
    });
  });

  test('読み込めなかったコンテンツは，保存しても削除しない', async () => {
    const mods = serverPath.child('mods');
    await mods.child('Broken.txt').writeText('not a mod');

    // 画面には読み込めたコンテンツのみを表示するため，保存する一覧にも含まれない
    // （変更前から削除していなかったが，読み込みの結果の形を変えたため，削除の対象に入らないことを確かめる）
    await modFiles.save(serverPath, []);

    expect(await mods.child('Broken.txt').exists()).toBe(true);
  });

  test('保存先の外を指す名前を渡されても，保存先の外のものは削除しない', async () => {
    const outside = serverPath.child(LEVEL_NAME, 'OutsidePack');
    await outside.mkdir(true);

    const removed = await datapackFiles.removeFailed(serverPath, {
      name: '../OutsidePack',
      ext: '',
      isFile: false,
    });

    expect(removed).toMatchObject({ key: 'data.path.notFound' });
    expect(await outside.exists()).toBe(true);
  });

  test('読み込めなかったコンテンツを削除できる', async () => {
    const datapacks = serverPath.child(LEVEL_NAME, 'datapacks');
    await datapacks.child('BrokenPack').mkdir(true);

    const removed = await datapackFiles.removeFailed(serverPath, {
      name: 'BrokenPack',
      ext: '',
      isFile: false,
    });

    assertOk(removed);
    expect(await datapacks.child('BrokenPack').exists()).toBe(false);
  });

  test('読み込めるコンテンツは，読み込めないコンテンツとして削除しない', async () => {
    // 画面に表示した後に直された（読み込めるようになった）コンテンツは，誤って削除しない
    const datapacks = serverPath.child(LEVEL_NAME, 'datapacks');
    await datapacks
      .child('ValidPack', 'pack.mcmeta')
      .writeText(
        JSON.stringify({ pack: { pack_format: 48, description: 'valid' } })
      );

    const removed = await datapackFiles.removeFailed(serverPath, {
      name: 'ValidPack',
      ext: '',
      isFile: false,
    });

    expect(removed).toMatchObject({ key: 'data.path.notFound' });
    expect(await datapacks.child('ValidPack', 'pack.mcmeta').exists()).toBe(
      true
    );
  });

  test('読み込めなかったコンテンツを，同名の正常なコンテンツで上書きできる', async () => {
    const datapacks = serverPath.child(LEVEL_NAME, 'datapacks');
    await datapacks.child('Pack').mkdir(true);
    // 読み込めないことの前提確認
    const before = await datapackFiles.load(serverPath, genUUIDOf(WorldID));
    expect(before.value.failed.map((f) => f.name)).toEqual(['Pack']);

    const sourcePack = sourceDir.child('Pack');
    await sourcePack
      .child('pack.mcmeta')
      .writeText(
        JSON.stringify({ pack: { pack_format: 48, description: 'fixed' } })
      );
    const newPack = await datapackFiles.loadNew(sourcePack);
    assertOk(newPack);

    const saved = await datapackFiles.save(serverPath, [newPack]);

    expect(saved.errors).toEqual([]);
    const after = await datapackFiles.load(serverPath, genUUIDOf(WorldID));
    expect(after.value.failed).toEqual([]);
    expect(after.value.contents.map((d) => d.description)).toEqual(['fixed']);
  });

  test('mods フォルダの中のフォルダは，読み込みに失敗した MOD として扱わない', async () => {
    const mods = serverPath.child('mods');
    await mods.child('config').mkdir(true);
    await mods.child('SampleMod.jar').writeText('dummy jar');

    const loaded = await modFiles.load(serverPath, genUUIDOf(WorldID));

    expect(loaded.value.contents.map((m) => m.name)).toEqual(['SampleMod']);
    expect(loaded.value.failed).toEqual([]);
    expect(loaded.errors).toEqual([]);
  });
});
