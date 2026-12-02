/**
 * 起動時の処理（初回起動のダイアログ・ワールドの読み込み）
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../fixtures/app';
import { openedPaths } from '../../fixtures/nativeStubs';
import { captureScreen } from '../../fixtures/screenshot';
import { FirstLaunch } from '../../pages/FirstLaunch';
import { WorldPage } from '../../pages/WorldPage';

test('初回起動で利用規約に同意すると一覧画面に進み，再起動後は同意を求められない', async ({
  launchApp,
}) => {
  const first = await launchApp({ completeFirstLaunch: false });
  const firstLaunch = new FirstLaunch(first.page);
  await expect(firstLaunch.welcomeDialog).toBeVisible();
  await captureScreen(first.page, 'first-launch-welcome');
  await firstLaunch.agreeTerms();
  await expect(firstLaunch.ownerDialog).toBeVisible();
  await captureScreen(first.page, 'first-launch-owner');
  await firstLaunch.skipOwner();
  await first.layout.waitForReady();

  const second = await launchApp({ completeFirstLaunch: false });
  await second.layout.waitForReady();
  await expect(new FirstLaunch(second.page).welcomeDialog).toBeHidden();
});

test('読み込めないワールドは失敗が表示され，保存場所を開ける', async ({
  userDataDir,
  launchApp,
}) => {
  // 設定ファイルが壊れたワールド
  const broken = join(userDataDir, 'servers', 'BrokenWorld');
  await mkdir(broken, { recursive: true });
  await writeFile(join(broken, 'server_settings.json'), '{ broken');

  const session = await launchApp();
  await session.layout.worldItem('BrokenWorld').click();
  const world = new WorldPage(session.page);
  await expect(world.loadFailure('BrokenWorld')).toBeVisible();
  await captureScreen(session.page, 'world-load-failed');

  await world.openFailedWorldFolder();
  await expect
    .poll(async () => openedPaths(session.app))
    .toContainEqual(broken);
});
