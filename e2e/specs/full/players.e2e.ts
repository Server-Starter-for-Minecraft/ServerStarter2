/**
 * プレイヤーの登録・OP 権限・グループと，参加中のプレイヤーの表示
 *
 * プレイヤーの検索に Mojang の API を使い，設定の反映を実際のサーバーで確認するため full で実行する
 */
import { expect, test } from '../../fixtures/app';
import { joinBot, leaveBot } from '../../fixtures/bot';
import {
  readServerJson,
  readServerProperties,
  worldDir,
} from '../../fixtures/serverFiles';
import { ConsoleTab } from '../../pages/ConsoleTab';
import {
  OthersTab,
  PlayerTab,
  PropertyTab,
  SystemSettings,
} from '../../pages/Tabs';
import { WorldPage } from '../../pages/WorldPage';

/** 検索・登録に使う実在のプレイヤー */
const PLAYER = { name: 'Notch', uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5' };

/**
 * ボット（mineflayer）が対応している最新のバージョン
 *
 * mineflayer は最新の Minecraft への対応が遅れることがあるため，対応済みのバージョンで確認する
 * （mineflayer を更新したら，対応する最新のバージョンに上げる）
 */
const BOT_VERSION = '26.1';

test('登録したプレイヤーの OP 権限が，起動したサーバーに反映される', async ({
  session,
  launchApp,
}) => {
  const world = new WorldPage(session.page);
  const name = await session.layout.createWorld();
  await world.openTab('その他の設定');
  await new OthersTab(session.page).memorySize.fill('1');
  await world.openTab('プレイヤー');
  const players = new PlayerTab(session.page);
  await players.register(PLAYER.name);
  await players.setOpLevel(PLAYER.name, 4);
  await players.createGroup([PLAYER.name]);
  await expect(players.group('NewGroup')).toBeVisible();

  const consoleTab = new ConsoleTab(session.page);
  await world.openTab('サーバー');
  await consoleTab.startAndWait(name);
  await consoleTab.stop();
  expect(
    await readServerJson(worldDir(session.userDataDir, name), 'ops.json')
  ).toEqual([expect.objectContaining({ uuid: PLAYER.uuid, level: 4 })]);

  // プレイヤーとグループは再起動後も残る
  const relaunched = await launchApp();
  await relaunched.layout.selectWorld(name);
  await new WorldPage(relaunched.page).openTab('プレイヤー');
  const reloaded = new PlayerTab(relaunched.page);
  await expect(reloaded.registered(PLAYER.name)).toBeVisible();
  await expect(reloaded.group('NewGroup')).toBeVisible();
});

test('登録済みのプレイヤーが参加すると参加中と表示され，退出すると消える', async ({
  session,
}) => {
  const world = new WorldPage(session.page);
  const name = await session.layout.createWorld();
  await world.selectVersion(BOT_VERSION);
  await world.openTab('その他の設定');
  await new OthersTab(session.page).memorySize.fill('1');
  await world.openTab('プロパティ');
  // ボットは正規のアカウントを持たないため，認証を無効にする
  // （認証が無効なサーバーでは，参加したプレイヤーの自動登録は行われない。自動登録の判定は単体テストで確認している）
  await new PropertyTab(session.page).setBoolean('online-mode', false);
  await world.openTab('プレイヤー');
  const players = new PlayerTab(session.page);
  await players.register(PLAYER.name);

  const consoleTab = new ConsoleTab(session.page);
  await world.openTab('サーバー');
  await consoleTab.startAndWait(name);
  const port = Number(
    (await readServerProperties(worldDir(session.userDataDir, name)))[
      'server-port'
    ]
  );

  // 登録済みのプレイヤーと同じ名前で参加する
  const bot = await joinBot({
    port,
    username: PLAYER.name,
    version: BOT_VERSION,
  });
  await world.openTab('プレイヤー');
  await expect(players.onlineBadge(PLAYER.name)).toBeVisible();

  await leaveBot(bot);
  await expect(players.onlineBadge(PLAYER.name)).toBeHidden();
  await world.openTab('サーバー');
  await consoleTab.stop();
});

test('オーナープレイヤーを登録すると，システム設定に表示される', async ({
  session,
}) => {
  await session.layout.openSystemSettings();
  await session.page
    .getByRole('button', { name: 'オーナープレイヤーの登録' })
    .click();
  const owner = session.page
    .getByRole('dialog')
    .filter({ hasText: 'オーナープレイヤー設定' });
  await owner.getByRole('textbox').fill(PLAYER.name);
  await owner
    .getByRole('button', { name: 'このプレイヤーを登録' })
    .click({ timeout: 60_000 });
  await owner.getByRole('button', { name: 'オーナーを登録' }).click();
  await expect(owner).toBeHidden();
  await new SystemSettings(session.page).openTab('共有設定');
  await expect(
    session.page.getByText(PLAYER.name, { exact: true })
  ).toBeVisible();
});
