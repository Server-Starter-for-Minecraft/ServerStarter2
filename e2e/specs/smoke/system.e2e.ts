/**
 * システム設定（言語・ワールドフォルダ・システム情報）
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../fixtures/app';
import { openedPaths, reserveOpenDialog } from '../../fixtures/nativeStubs';
import { captureScreen } from '../../fixtures/screenshot';
import { OthersTab, SystemSettings } from '../../pages/Tabs';
import { WorldPage } from '../../pages/WorldPage';

test('表示言語を英語に切り替えると，画面が英語で表示される', async ({
  session,
}) => {
  await session.layout.openSystemSettings();
  await captureScreen(session.page, 'system-general');
  await new SystemSettings(session.page).changeLanguage('English');
  await expect(session.page.getByText('System Settings')).toBeVisible();
  await captureScreen(session.page, 'system-general-en');
});

test('ワールドフォルダを非表示にすると，そのフォルダのワールドが一覧から消える', async ({
  session,
}, testInfo) => {
  const second = testInfo.outputPath('second-container');
  await mkdir(second, { recursive: true });
  const settings = new SystemSettings(session.page);
  await session.layout.openSystemSettings();
  await settings.openTab('ワールドフォルダ');
  await captureScreen(session.page, 'system-folder', {
    // シングルプレイのワールドの読み込み先は，実行環境の Minecraft Launcher の設定によって変わる
    mask: [
      session.page
        .getByRole('group')
        .filter({ has: session.page.getByText('自動検出') }),
    ],
  });
  await reserveOpenDialog(session.app, [second]);
  await settings.addWorldFolder('second');

  // 追加したフォルダに 1 つ，既定のフォルダに 1 つのワールドを置く
  await session.layout.createWorld();
  const moved = await session.layout.createWorld();
  await new WorldPage(session.page).openTab('その他の設定');
  await new OthersTab(session.page).moveTo('second');

  await session.layout.openSystemSettings();
  await settings.openTab('ワールドフォルダ');
  await settings.toggleWorldFolderVisible('second');
  await expect(session.layout.worldItems).toHaveCount(1);
  await expect(session.layout.worldItem(moved)).toHaveCount(0);
});

test('システム情報にバージョンが表示され，ログのフォルダを開ける', async ({
  session,
}) => {
  await session.layout.openSystemSettings();
  const settings = new SystemSettings(session.page);
  await settings.openTab('システム情報');
  await expect(session.page.getByText(/^\d+\.\d+\.\d+$/)).toBeVisible();
  await captureScreen(session.page, 'system-info', {
    mask: [session.page.getByText(/^最終更新日/)],
  });
  await session.page.getByRole('button', { name: 'ログを開く' }).click();
  await expect
    .poll(async () => openedPaths(session.app))
    .toContainEqual(join(session.userDataDir, 'serverstarter', 'log'));
});
