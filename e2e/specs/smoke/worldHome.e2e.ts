/**
 * ワールドのホームのタブ（アイコン・サーバーの種類とバージョン）と，ワールド一覧の周辺の機能
 */
import { expect, test } from '../../fixtures/app';
import { openedUrls, reserveOpenDialog } from '../../fixtures/nativeStubs';
import { captureScreen } from '../../fixtures/screenshot';
import { createCustomMapFolder, createPng } from '../../fixtures/testData';
import { ConsoleTab } from '../../pages/ConsoleTab';
import { PlayerTab } from '../../pages/Tabs';
import { WorldPage } from '../../pages/WorldPage';

test('アイコンに画像を設定すると一覧のアイコンが置き換わる', async ({
  session,
}, testInfo) => {
  const name = await session.layout.createWorld();
  await captureScreen(session.page, 'world-home');
  const image = await createPng(
    testInfo.outputPath('icon.png'),
    128,
    [200, 30, 30]
  );
  const icon = session.layout.worldItemIcon(name);
  const before = (await icon.getAttribute('src')) ?? '';

  await reserveOpenDialog(session.app, [image]);
  const world = new WorldPage(session.page);
  await world.chooseIcon();
  await captureScreen(session.page, 'icon-dialog');
  await world.registerIcon();

  // 一覧のアイコンが，選んだ画像に置き換わる
  await expect(icon).not.toHaveAttribute('src', before);
});

test('サーバーの種類とバージョンの変更は保存され，再起動後も残る', async ({
  session,
  launchApp,
}) => {
  const world = new WorldPage(session.page);
  const name = await session.layout.createWorld();
  await world.selectServerType('PaperMC');
  await world.selectVersion('1.20.1');
  await expect(world.serverTypeSelect).toHaveValue(/PaperMC/);
  await captureScreen(session.page, 'world-home-papermc');

  const relaunched = await launchApp();
  await relaunched.layout.selectWorld(name);
  const reloaded = new WorldPage(relaunched.page);
  await expect(reloaded.serverTypeSelect).toHaveValue(/PaperMC/);
  await expect(reloaded.versionSelect).toHaveValue(/^1\.20\.1/);
});

test('応援のダイアログから応援先のページを開ける', async ({ session }) => {
  const donation = await session.layout.openDonation();
  await expect(donation).toBeVisible();
  await captureScreen(session.page, 'donation-dialog');
  await session.layout.supportButtons(donation).first().click();
  await expect.poll(async () => openedUrls(session.app)).toHaveLength(1);
});

test('配布ワールドのフォルダを選ぶと，そのバージョンの新しいワールドとして導入される', async ({
  session,
}, testInfo) => {
  const map = await createCustomMapFolder(testInfo.outputPath('maps'), {
    levelName: 'DistributedMap',
    versionName: '1.20.1',
  });

  await session.layout.addWorld('既存のワールドを導入');
  await captureScreen(session.page, 'custom-map-importer', {
    // シングルプレイのワールドの一覧は，実行環境の Minecraft Launcher の内容によって変わる
    mask: [session.layout.singlePlayerWorlds],
  });
  await reserveOpenDialog(session.app, [map]);
  await session.layout.importWorldFromFolder();

  await expect(session.layout.worldItems).toHaveCount(1);
  // 最後に遊ばれたバージョンのサーバーになる
  await expect(new WorldPage(session.page).versionSelect).toHaveValue(
    /^1\.20\.1/
  );
});

test('サーバーとプレイヤーのタブを，サーバーを起動せずに表示できる', async ({
  session,
}) => {
  const world = new WorldPage(session.page);
  const name = await session.layout.createWorld();
  await world.openTab('サーバー');
  await expect(new ConsoleTab(session.page).startButton(name)).toBeVisible();
  await captureScreen(session.page, 'world-console-stopped');
  await world.openTab('プレイヤー');
  await expect(new PlayerTab(session.page).searchBox).toBeVisible();
  await captureScreen(session.page, 'world-player');
});
