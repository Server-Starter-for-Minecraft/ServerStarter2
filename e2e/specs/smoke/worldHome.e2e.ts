/**
 * ワールドのホームのタブ（アイコン・サーバーの種類とバージョン）と，ワールド一覧の周辺の機能
 */
import { expect, test } from '../../fixtures/app';
import { openedUrls, reserveOpenDialog } from '../../fixtures/nativeStubs';
import { captureScreen } from '../../fixtures/screenshot';
import { createCustomMapFolder, createPng } from '../../fixtures/testData';
import { dialog } from '../../pages/Tabs';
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
  await session.page.getByRole('button', { name: 'アイコンを変更' }).click();
  const iconDialog = dialog(session.page, 'サーバーアイコンの設定');
  await iconDialog.getByRole('button', { name: '画像を選択' }).click();
  await captureScreen(session.page, 'icon-dialog');
  await iconDialog.getByRole('button', { name: '登録' }).click();
  await expect(iconDialog).toBeHidden();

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
  await donation.getByRole('button', { name: '応援する' }).first().click();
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
  const importer = dialog(session.page, '各種ワールドの導入');
  await captureScreen(session.page, 'custom-map-importer', {
    // シングルプレイのワールドの一覧は，実行環境の Minecraft Launcher の内容によって変わる
    // （一覧の領域には名前が無いため，見出しを含む区画を Quasar のカードの区画のクラスで探す）
    mask: [
      importer
        .locator('.q-card__section')
        .filter({ hasText: 'シングルワールドを導入' }),
    ],
  });
  await reserveOpenDialog(session.app, [map]);
  await importer.getByRole('button', { name: 'フォルダを選択' }).click();

  await expect(importer).toBeHidden({ timeout: 60_000 });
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
  await expect(
    session.page.getByRole('button', { name: `${name} を起動` })
  ).toBeVisible();
  await captureScreen(session.page, 'world-console-stopped');
  await world.openTab('プレイヤー');
  await expect(
    session.page.getByPlaceholder('ゲーム中のプレイヤー名を入力')
  ).toBeVisible();
  await captureScreen(session.page, 'world-player');
});
