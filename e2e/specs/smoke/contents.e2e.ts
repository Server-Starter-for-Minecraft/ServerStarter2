/**
 * 追加コンテンツのタブ（データパックの導入・削除と，サーバーの種類による出し分け）
 */
import { expect, test } from '../../fixtures/app';
import { reserveOpenDialog } from '../../fixtures/nativeStubs';
import { captureScreen } from '../../fixtures/screenshot';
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
  await captureScreen(session.page, 'contents-datapack-empty');
  await reserveOpenDialog(session.app, [pack]);
  await contents.addFromFolder();
  await expect(contents.installed('E2EPack')).toBeVisible();
  await captureScreen(session.page, 'contents-datapack-installed');

  // 起動したことのないワールドでは，確認なしで削除される
  await contents.remove('E2EPack');
  await expect(contents.installed('E2EPack')).toHaveCount(0);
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
