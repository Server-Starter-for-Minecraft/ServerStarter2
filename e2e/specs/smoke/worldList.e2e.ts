/**
 * ワールド一覧での，ワールドの作成・選択・検索・名前変更・複製・削除
 */
import { expect, test } from '../../fixtures/app';
import { WorldPage } from '../../pages/WorldPage';

test('新規作成したワールドは一覧に追加され，再起動後も残る', async ({
  session,
  launchApp,
}) => {
  const name = await session.layout.createWorld();
  await expect(session.layout.worldItem(name)).toBeVisible();

  const relaunched = await launchApp();
  await expect(relaunched.layout.worldItem(name)).toBeVisible();
});

test('ワールド名を変更すると一覧に反映され，再起動後も残る', async ({
  session,
  launchApp,
}) => {
  const world = new WorldPage(session.page);
  await session.layout.createWorld();
  await world.rename('RenamedWorld');
  await expect(session.layout.worldItem('RenamedWorld')).toBeVisible();

  const relaunched = await launchApp();
  await expect(relaunched.layout.worldItem('RenamedWorld')).toBeVisible();
});

test('使用できない名前に変更しようとするとエラーが表示される', async ({
  session,
}) => {
  const world = new WorldPage(session.page);
  const first = await session.layout.createWorld();
  await session.layout.createWorld();
  // 同じフォルダにある別のワールドと同じ名前
  await world.worldNameInput.fill(first);
  await expect(world.worldNameError).toBeVisible();
});

test('ワールドを検索すると一致するワールドだけが表示される', async ({
  session,
}) => {
  const world = new WorldPage(session.page);
  // 起動時に作られたワールドなど，テストの前からあるワールドの数
  const before = await session.layout.worldItems.count();
  await session.layout.createWorld();
  await world.rename('AlphaWorld');
  await session.layout.createWorld();
  await world.rename('BetaWorld');

  await session.layout.searchBox.fill('Alpha');
  await expect(session.layout.worldItems).toHaveCount(1);
  await expect(session.layout.worldItem('AlphaWorld')).toBeVisible();

  await session.layout.searchBox.fill('');
  await expect(session.layout.worldItems).toHaveCount(before + 2);
});

test('表示中のワールドを複製すると，設定を引き継いだワールドが追加される', async ({
  session,
}) => {
  const world = new WorldPage(session.page);
  await session.layout.createWorld();
  await world.rename('Original');
  await world.selectVersion('1.20.1');
  const before = await session.layout.worldItems.count();

  await session.layout.addWorld('表示中のワールドを複製');
  await expect(session.layout.worldItems).toHaveCount(before + 1);
  // 複製したワールドが表示され，元のワールドのバージョンを引き継いでいる
  await expect(world.worldNameInput).not.toHaveValue('Original');
  await expect(world.versionSelect).toHaveValue('1.20.1');
});

test('ワールドを削除すると一覧から消え，再起動後も戻らない', async ({
  session,
  launchApp,
}) => {
  const world = new WorldPage(session.page);
  await session.layout.createWorld();
  await world.rename('ToBeDeleted');
  await world.deleteWorld();
  await expect(session.layout.worldItem('ToBeDeleted')).toHaveCount(0);

  const relaunched = await launchApp();
  await expect(relaunched.layout.worldItem('ToBeDeleted')).toHaveCount(0);
});
