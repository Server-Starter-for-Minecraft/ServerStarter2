import { Linter } from 'eslint';
import pluginVue from 'eslint-plugin-vue';
import { builtinRules } from 'eslint/use-at-your-own-risk';
import { minimatch } from 'minimatch';
import { glob } from 'tinyglobby';
import { describe, expect, test } from 'vitest';
import vueParser from 'vue-eslint-parser';
import {
  BACKEND_FILES,
  BACKEND_LAYERS,
  COLOR_ATTRIBUTE_SELECTOR,
  COLOR_LITERAL_SELECTOR,
  FRONTEND_FILES,
  FRONTEND_LAYERS,
  RESTRICTED_BUILTIN_MODULES,
  restrictedDynamicImportSelector,
  restrictedPackagePattern,
} from './config.js';
import { createRuleTester } from './utils/ruleTester.js';

/** リポジトリのルート */
const ROOT = new URL('..', import.meta.url);

describe('層の定義', () => {
  // どの層にも属さないファイルは，import の方向が一切検査されないため，層の一覧への追記漏れを検出する
  // （層の判定は import-x/no-restricted-paths と同じ minimatch で行う）
  test.each([
    ['バックエンド', BACKEND_FILES, BACKEND_LAYERS],
    ['フロントエンド', FRONTEND_FILES, FRONTEND_LAYERS],
  ])(
    '%s のファイルは，すべてちょうど 1 つの層に属する',
    async (_, files, layers) => {
      const paths = await glob(files, {
        cwd: ROOT,
        ignore: ['**/node_modules/**', '**/work/**', '**/*.d.ts'],
      });
      expect(paths.length).toBeGreaterThan(0);

      const misclassified = paths.filter(
        (path) =>
          layers.filter((layer) =>
            layer.files.some((pattern) => minimatch(path, pattern))
          ).length !== 1
      );
      expect(misclassified).toEqual([]);
    }
  );
});

describe('restrictedPackagePattern', () => {
  const pattern = new RegExp(restrictedPackagePattern(['zod', 'dayjs/*']));

  test('許可していない外部パッケージに一致する', () => {
    expect(pattern.test('cheerio')).toBe(true);
    expect(pattern.test('@ngrok/ngrok')).toBe(true);
    expect(pattern.test('fs-extra')).toBe(true);
  });

  test('許可したパッケージ・その配下のモジュールには一致しない', () => {
    expect(pattern.test('zod')).toBe(false);
    expect(pattern.test('dayjs')).toBe(false);
    expect(pattern.test('dayjs/esm')).toBe(false);
  });

  test('パッケージ名の一部が一致するだけの別のパッケージには一致する', () => {
    expect(pattern.test('zod-extra')).toBe(true);
  });

  test('相対パス・プロジェクト内のエイリアスには一致しない', () => {
    expect(pattern.test('./local')).toBe(false);
    expect(pattern.test('../util/binary/path')).toBe(false);
    expect(pattern.test('app/src-electron/util/binary/path')).toBe(false);
    expect(pattern.test('src-electron/schema/brands')).toBe(false);
    expect(pattern.test('src/error/error')).toBe(false);
  });
});

describe('restrictedDynamicImportSelector', () => {
  const options = [
    {
      selector: restrictedDynamicImportSelector(RESTRICTED_BUILTIN_MODULES),
      message: 'restricted',
    },
  ];
  const errors = [{ messageId: 'restrictedSyntax' }];

  createRuleTester().run(
    'no-restricted-syntax',
    builtinRules.get('no-restricted-syntax'),
    {
      valid: [
        // 制限していないモジュール・プロジェクト内のモジュール
        { code: "export const load = () => import('./local');", options },
        // in-source テストの中は，テストのファイルと同じく対象外
        {
          code: "if (import.meta.vitest) { await import('fs'); }",
          options,
        },
      ],
      invalid: [
        { code: "export const load = () => import('fs');", options, errors },
        // `node:` を付けた名前・パスを含む名前も対象
        {
          code: "export const load = () => import('node:fs/promises');",
          options,
          errors,
        },
        // in-source テストの else の側は本番で実行されるため対象
        {
          code: "if (import.meta.vitest) { } else { await import('fs'); }",
          options,
          errors,
        },
      ],
    }
  );
});

describe('色の値の選択子（COLOR_LITERAL_SELECTOR・COLOR_ATTRIBUTE_SELECTOR）', () => {
  const linter = new Linter({ configType: 'flat' });
  /**
   * Vue のファイルを検査し，色の値として検出された行を返す
   *
   * @param {string} code 検査する Vue のファイルの内容
   * @returns {number[]} 検出された行
   */
  const detectedLines = (code) =>
    linter
      .verify(
        code,
        [
          {
            files: ['**/*.vue'],
            plugins: { vue: pluginVue },
            languageOptions: { parser: vueParser, sourceType: 'module' },
            rules: {
              'no-restricted-syntax': ['error', COLOR_LITERAL_SELECTOR],
              'vue/no-restricted-syntax': [
                'error',
                COLOR_LITERAL_SELECTOR,
                COLOR_ATTRIBUTE_SELECTOR,
              ],
            },
          },
        ],
        'file.vue'
      )
      .map((m) => m.line);

  test.each([
    ['スクリプトの文字列（#RGB）', "const c = '#FFF';"],
    ['スクリプトの文字列（#RGBA）', "const c = '#fff8';"],
    ['スクリプトの文字列（#RRGGBB）', "const c = '#1DA800';"],
    ['スクリプトの文字列（#RRGGBBAA）', "const c = '#1DA80080';"],
    ['テンプレート文字列', 'const c = `1px solid #262626`;'],
    ['rgb()', "const c = 'rgb(0, 0, 0)';"],
    ['rgba()', "const c = 'rgba(0, 0, 0, 0.5)';"],
    ['hsl()', "const c = 'hsl(0, 0%, 0%)';"],
    ['hsla()', "const c = 'hsla(0, 0%, 0%, 0.5)';"],
    // 色の値と同じ形の文字列は区別できないため検出する
    ['16 進数に見える文字列', "const id = '#add';"],
  ])('%s を検出する', (_, line) => {
    expect(detectedLines(`<script setup>\n${line}\n</script>\n`)).toEqual([2]);
  });

  test.each([
    ['テンプレートの静的な属性値', '<div style="color: #fff"></div>'],
    ['テンプレートの静的な属性値（#RGBA）', '<div style="color: #fff8"></div>'],
    [
      'テンプレートの静的な属性値（hsl()）',
      '<div style="color: hsl(0 0% 0%)"></div>',
    ],
    [
      'テンプレートの静的な属性値（hsla()）',
      '<div style="color: hsla(0, 0%, 0%, 0.5)"></div>',
    ],
    [
      'テンプレートの式の中の文字列',
      '<div :style="{ color: \'#fff\' }"></div>',
    ],
  ])('%s を検出する', (_, element) => {
    expect(detectedLines(`<template>\n${element}\n</template>\n`)).toEqual([2]);
  });

  test.each([
    ['色の名前', "const c = 'primary';"],
    ['CSS の変数', "const c = 'var(--q-primary)';"],
    ['16 進数の桁数でない文字列', "const id = '#tag';"],
    ['16 進数の後に続きがある文字列', "const id = '#addon';"],
  ])('%s は検出しない', (_, line) => {
    expect(detectedLines(`<script setup>\n${line}\n</script>\n`)).toEqual([]);
  });

  // #feed は色の値（#RGBA）と同じ形だが，href・to の値はリンク先のため検出しない
  test.each([
    ['href', '<a href="#feed"></a>'],
    ['to', '<router-link to="#feed"></router-link>'],
  ])(
    'テンプレートの %s のページ内リンク（#feed など）は検出しない',
    (_, element) => {
      expect(detectedLines(`<template>\n${element}\n</template>\n`)).toEqual(
        []
      );
    }
  );

  test('リンク先の属性を対象外にしても，同じ要素の他の属性の色の値は検出する', () => {
    expect(
      detectedLines(
        '<template>\n<router-link to="#feed" style="color: #fff"></router-link>\n</template>\n'
      )
    ).toEqual([2]);
  });

  // 対象外にするのは属性名が href・to に一致するものだけで，名前の一部に含む属性は対象のまま
  test.each([
    ['tooltip', '<div tooltip="#fff"></div>'],
    ['hrefs', '<div hrefs="#fff"></div>'],
  ])('名前に href・to を含む別の属性（%s）の色の値は検出する', (_, element) => {
    expect(detectedLines(`<template>\n${element}\n</template>\n`)).toEqual([2]);
  });
});
