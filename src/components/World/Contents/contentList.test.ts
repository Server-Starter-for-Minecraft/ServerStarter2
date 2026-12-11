import { describe, expect, test } from 'vitest';
import {
  excludeInstalled,
  findSameContents,
  removeContent,
  replaceContent,
} from './contentList';

/** テスト用の追加コンテンツ */
const pack = (name: string, ext = '.zip') => ({ name, ext });

describe('removeContent', () => {
  test('同じ名前のフォルダーとファイルがある場合は、指定した方のみを取り除く', () => {
    const folder = { name: 'foo', ext: '', type: 'world' };
    const file = { name: 'foo', ext: '.zip', type: 'world' };
    const list = [folder, file];

    removeContent(list, { ...file });

    expect(list).toEqual([folder]);
  });

  test('一覧に無い追加コンテンツを指定した場合は何も取り除かない', () => {
    const list = [pack('A'), pack('B')];

    removeContent(list, pack('C'));

    expect(list.map((c) => c.name)).toEqual(['A', 'B']);
  });
});

describe('excludeInstalled', () => {
  test('導入済みのものと同じ追加コンテンツを候補から除く', () => {
    const candidates = [pack('A'), pack('B'), pack('C')];

    const result = excludeInstalled(candidates, [pack('A')]);

    expect(result.map((c) => c.name)).toEqual(['B', 'C']);
  });

  test('名前が同じでも拡張子が異なる（フォルダとファイルなど）ものは除かない', () => {
    const candidates = [pack('A', ''), pack('B', '.jar')];

    const result = excludeInstalled(candidates, [pack('A'), pack('B')]);

    expect(result).toEqual(candidates);
  });
});

describe('findSameContents', () => {
  test('導入済みのもの・読み込みに失敗したものから，名前と拡張子が同じものを探す', () => {
    const installed = [pack('A'), pack('B')];
    const failed = [pack('B'), pack('C')];

    expect(findSameContents(pack('B'), installed, failed)).toEqual({
      installed: pack('B'),
      failed: pack('B'),
    });
    expect(findSameContents(pack('C'), installed, failed)).toEqual({
      installed: undefined,
      failed: pack('C'),
    });
  });

  test('名前が同じでも拡張子が異なるものは同じとみなさない', () => {
    const result = findSameContents(
      pack('A', '.jar'),
      [pack('A')],
      [pack('A')]
    );

    expect(result).toEqual({ installed: undefined, failed: undefined });
  });
});

describe('replaceContent', () => {
  test('同じ名前のものを導入済み・読み込みに失敗したものの一覧から外し，新しいものを加える', () => {
    const oldOne = { ...pack('A'), version: 'old' };
    const newOne = { ...pack('A'), version: 'new' };
    const installed = [oldOne, { ...pack('B'), version: '' }];
    const failed = [pack('A'), pack('C')];

    replaceContent(installed, failed, newOne);

    expect(installed).toEqual([{ ...pack('B'), version: '' }, newOne]);
    expect(failed).toEqual([pack('C')]);
  });

  test('同じ名前のものが無い場合は，そのまま加える', () => {
    const installed = [pack('A')];
    const failed = [pack('A', '')];

    replaceContent(installed, failed, pack('B'));

    expect(installed).toEqual([pack('A'), pack('B')]);
    expect(failed).toEqual([pack('A', '')]);
  });
});
