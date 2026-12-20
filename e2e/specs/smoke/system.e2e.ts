/**
 * システム設定（言語・ワールドフォルダ・システム情報）
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../fixtures/app';
import { openedPaths, reserveOpenDialog } from '../../fixtures/nativeStubs';
import { OthersTab, SystemSettings } from '../../pages/Tabs';
import { WorldPage } from '../../pages/WorldPage';

test('表示言語を英語に切り替えると，画面が英語で表示される', async ({
  session,
}) => {
  await session.layout.openSystemSettings();
  await new SystemSettings(session.page).changeLanguage('English');
  await expect(
    new SystemSettings(session.page).text('System Settings')
  ).toBeVisible();
});

test('ワールドフォルダを非表示にすると，そのフォルダのワールドが一覧から消える', async ({
  session,
}, testInfo) => {
  const second = testInfo.outputPath('second-container');
  await mkdir(second, { recursive: true });
  const settings = new SystemSettings(session.page);
  await session.layout.openSystemSettings();
  await settings.openTab('ワールドフォルダ');
  await reserveOpenDialog(session.app, [second]);
  await settings.addWorldFolder('second');

  // 追加したフォルダに 1 つ，既定のフォルダに 1 つのワールドを置く
  // （既定のフォルダには，起動時に作られたワールドなど，テストの前からあるワールドもある）
  const before = await session.layout.worldItems.count();
  await session.layout.createWorld();
  const moved = await session.layout.createWorld();
  await new WorldPage(session.page).openTab('その他の設定');
  await new OthersTab(session.page).moveTo('second');

  await session.layout.openSystemSettings();
  await settings.openTab('ワールドフォルダ');
  await settings.toggleWorldFolderVisible('second');
  await expect(session.layout.worldItems).toHaveCount(before + 1);
  await expect(session.layout.worldItem(moved)).toHaveCount(0);
});

test('システム情報にバージョンが表示され，ログのフォルダを開ける', async ({
  session,
}) => {
  await session.layout.openSystemSettings();
  const settings = new SystemSettings(session.page);
  await settings.openTab('システム情報');
  await expect(settings.appVersion).toBeVisible();
  await settings.openLogFolder();
  await expect
    .poll(async () => openedPaths(session.app))
    .toContainEqual(join(session.userDataDir, 'serverstarter', 'log'));
});
