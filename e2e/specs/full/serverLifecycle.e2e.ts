/**
 * 1 つのワールドを繰り返し起動する操作（種類・バージョンの変更，バックアップと復元，並び順）
 */
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type AppSession, expect, test } from '../../fixtures/app';
import { reserveOpenDialog } from '../../fixtures/nativeStubs';
import { listBackups, worldDir } from '../../fixtures/serverFiles';
import { ConsoleTab } from '../../pages/ConsoleTab';
import { dialog, OthersTab, PropertyTab } from '../../pages/Tabs';
import { WorldPage } from '../../pages/WorldPage';
import { LATEST, SERVER_TYPES, type ServerType } from '../../serverMatrix';

/**
 * ワールドのシード値をサーバーに問い合わせる（ワールドのデータが引き継がれたかの確認に使う）
 *
 * @param consoleTab サーバーのタブ
 * @returns シード値
 */
async function querySeed(consoleTab: ConsoleTab) {
  await consoleTab.sendCommand('seed');
  const line = consoleTab.output.getByText(/Seed: \[-?\d+\]/).last();
  await expect(line).toBeVisible();
  return (await line.innerText()).match(/Seed: \[(-?\d+)\]/)?.[1];
}

/** サーバーの種類とバージョンの組 */
interface ServerSetting {
  type: ServerType;
  version: string;
}

/**
 * ワールドのサーバーの種類・バージョンを変えて起動し，シード値を返す（停止まで行う）
 *
 * @param page 画面
 * @param name ワールド名
 * @param setting 起動する種類とバージョン
 * @param previous 前回起動したときの種類とバージョン（初回の起動では undefined）
 * @returns シード値
 */
async function runAs(
  page: Page,
  name: string,
  setting: ServerSetting,
  previous: ServerSetting | undefined
) {
  const world = new WorldPage(page);
  const consoleTab = new ConsoleTab(page);
  await world.openTab('ホーム');
  if (setting.type !== (previous?.type ?? 'vanilla')) {
    await world.selectServerType(SERVER_TYPES[setting.type]);
    // 起動したことのあるワールドの種類を変えると，危険性の確認が出る
    if (previous !== undefined) await world.confirmDangerousChange();
  }
  await world.selectVersion(setting.version);
  await world.openTab('サーバー');
  // EULA への同意は初回の起動でのみ求められる（種類やバージョンを変えても引き継がれる）
  await consoleTab.startAndWait(name, { agreeEula: previous === undefined });
  const seed = await querySeed(consoleTab);
  await consoleTab.stop();
  return seed;
}

/**
 * 新しいワールドを，種類・バージョンを順に変えながら起動し，各回のシード値を返す
 *
 * @param session 起動したアプリ
 * @param settings 順に起動する種類とバージョン
 * @returns 各回のシード値
 */
async function runInOrder(session: AppSession, settings: ServerSetting[]) {
  const name = await session.layout.createWorld();
  await new WorldPage(session.page).openTab('その他の設定');
  await new OthersTab(session.page).memorySize.fill('1');
  const seeds: (string | undefined)[] = [];
  for (const [i, setting] of settings.entries()) {
    seeds.push(
      await test.step(`${setting.type} ${setting.version}`, async () =>
        runAs(session.page, name, setting, settings[i - 1]))
    );
  }
  return seeds;
}

/**
 * 種類やバージョンを変えても同じワールドを起動できる組み合わせ
 *
 * どの組み合わせでも，最初に作られたワールド（同じシード値）が使われ続けることを確認する
 */
const SUPPORTED_CHANGES: { title: string; settings: ServerSetting[] }[] = [
  {
    title: 'バージョンを上げ，Bukkit 系（PaperMC）に変える',
    settings: [
      { type: 'vanilla', version: '1.20.1' },
      { type: 'vanilla', version: LATEST },
      { type: 'papermc', version: LATEST },
    ],
  },
  {
    title: 'MOD サーバー（Fabric）に変える',
    settings: [
      { type: 'vanilla', version: LATEST },
      { type: 'fabric', version: LATEST },
    ],
  },
];

for (const { title, settings } of SUPPORTED_CHANGES) {
  test(`${title}と，同じワールドのまま起動できる`, async ({ session }) => {
    const seeds = await runInOrder(session, settings);
    expect(seeds[0]).toBeDefined();
    expect(new Set(seeds)).toEqual(new Set([seeds[0]]));
  });
}

// 既知の不具合（#345）：PaperMC で起動したワールドをバニラに戻すと，バニラが起動できない
// （"Missing data pack paper" / "Overworld settings missing"）。直ったら test.fail を外し，SUPPORTED_CHANGES に移す
test.fail(
  'PaperMC からバニラに戻しても，同じワールドのまま起動できる',
  async ({ session }) => {
    const seeds = await runInOrder(session, [
      { type: 'papermc', version: LATEST },
      { type: 'vanilla', version: LATEST },
    ]);
    expect(new Set(seeds)).toEqual(new Set([seeds[0]]));
  }
);

test('起動したワールドが一覧の先頭に並び，直前のログを確認できる', async ({
  session,
}) => {
  const world = new WorldPage(session.page);
  const consoleTab = new ConsoleTab(session.page);
  await session.layout.createWorld();
  await world.rename('FirstWorld');
  await session.layout.createWorld();
  await world.rename('SecondWorld');

  await session.layout.selectWorld('FirstWorld');
  await world.openTab('その他の設定');
  await new OthersTab(session.page).memorySize.fill('1');
  await world.openTab('サーバー');
  await consoleTab.startAndWait('FirstWorld');
  await consoleTab.stop();

  // 最後に遊んだワールドほど上に並ぶ
  await expect
    .poll(async () => session.layout.worldNames())
    .toEqual(['FirstWorld', 'SecondWorld']);

  await consoleTab.showLatestLog();
  await expect(consoleTab.output.getByText(/Done \(\d/).first()).toBeVisible();
});

test('バックアップから作ったワールドは，バックアップ時点の設定とデータで起動できる', async ({
  session,
}) => {
  const world = new WorldPage(session.page);
  const consoleTab = new ConsoleTab(session.page);
  const name = await session.layout.createWorld();
  await world.openTab('その他の設定');
  await new OthersTab(session.page).memorySize.fill('1');
  await world.openTab('プロパティ');
  await new PropertyTab(session.page).set('motd', 'Backup Marker');
  await world.openTab('サーバー');
  await consoleTab.startAndWait(name);
  const seed = await querySeed(consoleTab);
  await consoleTab.stop();

  await world.openTab('その他の設定');
  await session.page
    .getByRole('button', { name: 'バックアップを作成' })
    .click();
  await expect(
    session.page.getByText(`${name}のバックアップを作成しました`)
  ).toBeVisible({
    timeout: 120_000,
  });
  const [backup] = await listBackups(join(session.userDataDir, 'servers'));
  expect(backup).toBeDefined();

  await reserveOpenDialog(session.app, [backup]);
  await session.layout.addWorld('バックアップワールドを導入');
  const recover = dialog(session.page, 'バックアップデータから新規作成');
  await recover.getByRole('button', { name: '作成を開始' }).click();
  await expect(recover).toBeHidden({ timeout: 120_000 });
  await expect(session.layout.worldItems).toHaveCount(2);

  // 復元したワールド（表示中のワールド）が，バックアップ時点の設定とデータを持つ
  await world.openTab('ホーム');
  const restored = await world.currentName();
  expect(restored).not.toBe(name);
  const properties = await readFile(
    join(worldDir(session.userDataDir, restored), 'server.properties'),
    'utf8'
  );
  expect(properties).toContain('motd=Backup Marker');
  await world.openTab('サーバー');
  // バックアップ時点で EULA に同意済みのため，同意は求められない
  await consoleTab.startAndWait(restored, { agreeEula: false });
  expect(await querySeed(consoleTab)).toBe(seed);
  await consoleTab.stop();
});
