import { isContentsExists } from './contentsPage';

describe('サーバーの種類ごとに導入できる追加コンテンツ', () => {
  test('すべての種類でデータパックを導入できる', () => {
    for (const contents of Object.values(isContentsExists)) {
      expect(contents.datapack).toBe(true);
    }
  });

  test.each([
    ['vanilla', { plugin: false, mod: false }],
    ['spigot', { plugin: true, mod: false }],
    ['papermc', { plugin: true, mod: false }],
    ['forge', { plugin: false, mod: true }],
    ['neoforge', { plugin: false, mod: true }],
    ['fabric', { plugin: false, mod: true }],
    ['mohistmc', { plugin: true, mod: true }],
  ] as const)('%s', (type, expected) => {
    expect(isContentsExists[type]).toMatchObject(expected);
  });
});
