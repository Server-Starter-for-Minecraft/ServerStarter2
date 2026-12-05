/**
 * 追加コンテンツのタブ（データパックの導入・削除と，サーバーの種類による出し分け）
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../fixtures/app';
import { reserveOpenDialog } from '../../fixtures/nativeStubs';
import { worldDir } from '../../fixtures/serverFiles';
import { createDatapackFolder } from '../../fixtures/testData';
import { ContentsTab } from '../../pages/Tabs';
import { WorldPage } from '../../pages/WorldPage';

test('データパックをフォルダから導入すると一覧に表示され，削除すると消える', async ({
  session,
}, testInfo) => {
  const world = new WorldPage(session.page);
  const contents = new ContentsTab(session.page);
  await session.layout.createWorld();
  const pack = await createDatapackFolder(
    testInfo.outputPath('packs'),
    'E2EPack',
    'E2E test datapack'
  );

  await world.openContentsTab('データパック');
  await reserveOpenDialog(session.app, [pack]);
  await contents.addFromFolder();
  await expect(contents.installed('E2EPack')).toBeVisible();

  // 起動したことのないワールドでは，確認なしで削除される
  await contents.remove('E2EPack');
  await expect(contents.installed('E2EPack')).toHaveCount(0);
});

// 読み込みの失敗を一覧の項目にする処理と，エラーの内容は単体テスト（additionalContents/base.test.ts）で確認する。
// ここでは，保存先で壊れたコンテンツが画面の一覧に表示される結線を確認する（#325）
test('保存先に置かれた読み込めないデータパックは，読み込めない旨とともに一覧に表示される', async ({
  session,
}) => {
  const world = new WorldPage(session.page);
  const contents = new ContentsTab(session.page);
  const name = await session.layout.createWorld();

  // pack.mcmeta の無いフォルダは，データパックとして読み込めない
  await mkdir(
    join(
      worldDir(session.userDataDir, name),
      'world',
      'datapacks',
      'BrokenPack'
    ),
    { recursive: true }
  );

  // タブを開くと保存先から読み込み直す
  await world.openContentsTab('データパック');
  await expect(contents.failed('BrokenPack')).toBeVisible();
  // 読み込めないコンテンツは，導入済みのコンテンツとしては操作できない
  await expect(contents.installed('BrokenPack')).toHaveCount(0);
});

// 種類ごとの対応（どの種類でどのコンテンツを使えるか）は src/logic/contents の単体テストで確認する。
// ここでは，種類を変えるとタブのメニューが切り替わる結線だけを確認する
test('サーバーの種類を変えると，追加コンテンツのメニューが切り替わる', async ({
  session,
}) => {
  const world = new WorldPage(session.page);
  await session.layout.createWorld();
  expect(await world.availableContentsKinds()).not.toContain('プラグイン');

  await world.selectServerType('PaperMC');
  expect(await world.availableContentsKinds()).toContain('プラグイン');
});
