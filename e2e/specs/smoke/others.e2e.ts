/**
 * その他の設定のタブ（保存場所・起動設定・ワールドフォルダの移動）
 */
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../fixtures/app';
import { openedPaths, reserveOpenDialog } from '../../fixtures/nativeStubs';
import { captureScreen } from '../../fixtures/screenshot';
import { OthersTab, SystemSettings } from '../../pages/Tabs';
import { WorldPage } from '../../pages/WorldPage';

test('保存場所を開くと，ワールドのフォルダが開かれる', async ({ session }) => {
  const name = await session.layout.createWorld();
  await new WorldPage(session.page).openTab('その他の設定');
  await captureScreen(session.page, 'world-others');
  await new OthersTab(session.page).openSaveFolder();
  await expect
    .poll(async () => openedPaths(session.app))
    .toContainEqual(join(session.userDataDir, 'servers', name, 'world'));
});

test('起動設定（メモリ・JVM 引数）の変更は保存され，再起動後も残る', async ({
  session,
  launchApp,
}) => {
  const name = await session.layout.createWorld();
  await new WorldPage(session.page).openTab('その他の設定');
  const others = new OthersTab(session.page);
  await others.memorySize.fill('3');
  await others.jvmArguments.fill('-XX:+UseG1GC');
  await others.jvmArguments.blur();

  const relaunched = await launchApp();
  await relaunched.layout.selectWorld(name);
  await new WorldPage(relaunched.page).openTab('その他の設定');
  const reloaded = new OthersTab(relaunched.page);
  await expect(reloaded.memorySize).toHaveValue('3');
  await expect(reloaded.jvmArguments).toHaveValue('-XX:+UseG1GC');
});

test('ワールドを別のワールドフォルダへ移動すると，ディスク上でも移動する', async ({
  session,
}, testInfo) => {
  const second = testInfo.outputPath('second-container');
  await mkdir(second, { recursive: true });
  await session.layout.openSystemSettings();
  await new SystemSettings(session.page).openTab('ワールドフォルダ');
  await reserveOpenDialog(session.app, [second]);
  await new SystemSettings(session.page).addWorldFolder('second');

  const name = await session.layout.createWorld();
  await new WorldPage(session.page).openTab('その他の設定');
  await new OthersTab(session.page).moveTo('second');

  const exists = async (path: string) =>
    access(path).then(
      () => true,
      () => false
    );
  await expect.poll(async () => exists(join(second, name))).toBe(true);
  await expect
    .poll(async () => exists(join(session.userDataDir, 'servers', name)))
    .toBe(false);
});
