/**
 * プロパティのタブと，システム設定の規定プロパティ
 */
import { expect, test } from '../../fixtures/app';
import { captureScreen } from '../../fixtures/screenshot';
import { PropertyTab, SystemSettings } from '../../pages/Tabs';
import { WorldPage } from '../../pages/WorldPage';

test('プロパティの変更は保存され，再起動後も残る', async ({
  session,
  launchApp,
}) => {
  const name = await session.layout.createWorld();
  await new WorldPage(session.page).openTab('プロパティ');
  await captureScreen(session.page, 'world-property');
  await new PropertyTab(session.page).set('motd', 'E2E Test Server');

  const relaunched = await launchApp();
  await relaunched.layout.selectWorld(name);
  await new WorldPage(relaunched.page).openTab('プロパティ');
  const property = new PropertyTab(relaunched.page);
  await property.searchBox.fill('motd');
  await expect(property.field('motd')).toHaveValue('E2E Test Server');
});

test('規定プロパティを変更すると，新しく作るワールドに引き継がれる', async ({
  session,
}) => {
  await session.layout.openSystemSettings();
  const settings = new SystemSettings(session.page);
  await settings.openTab('規定プロパティ');
  await captureScreen(session.page, 'system-property');
  await new PropertyTab(session.page).set('motd', 'Default MOTD');

  await session.layout.createWorld();
  await new WorldPage(session.page).openTab('プロパティ');
  const property = new PropertyTab(session.page);
  await property.searchBox.fill('motd');
  await expect(property.field('motd')).toHaveValue('Default MOTD');
});
