import { E2E_RESTRICTED_APIS, FRONTEND_RESTRICTED_APIS } from '../config.js';
import { createRuleTester } from '../utils/ruleTester.js';
import rule from './no-restricted-api.js';

const ruleTester = createRuleTester();
const options = [{ apis: E2E_RESTRICTED_APIS }];
const declarePage =
  "import type { Page } from '@playwright/test'; declare const page: Page;";

ruleTester.run('no-restricted-api', rule, {
  valid: [
    // 状態を待つ API
    {
      code: `${declarePage} await page.waitForSelector('a');`,
      options,
    },
    // 自作の関数・自作の型のメソッドは，同じ名前でも宣言元が対象の型定義でなければ報告しない
    {
      code: 'async function waitForTimeout(ms: number) { return ms; } await waitForTimeout(1);',
      options,
    },
    {
      code: 'interface Waiter { waitForTimeout(ms: number): Promise<void> } declare const w: Waiter; await w.waitForTimeout(1);',
      options,
    },
  ],
  invalid: [
    // 名前で呼ぶ・別名・分割代入・要素アクセスのいずれも，宣言元で判定する
    ...[
      `${declarePage} await page.waitForTimeout(1000);`,
      `${declarePage} const wait = page.waitForTimeout; await wait(1000);`,
      `${declarePage} const { waitForTimeout } = page; await waitForTimeout(1000);`,
      `${declarePage} await page['waitForTimeout'](1000);`,
      `${declarePage} await page.mainFrame().waitForTimeout(1000);`,
      // void で捨てる・call / apply / bind を通した呼び出しも検出する
      `${declarePage} void page.waitForTimeout(1000);`,
      `${declarePage} await page.waitForTimeout.call(page, 1000);`,
      `${declarePage} await page.waitForTimeout.apply(page, [1000]);`,
      `${declarePage} const wait = page.waitForTimeout.bind(page); await wait(1000);`,
      // 型アサーション・括弧で関数の型を書き換えても，元の API で判定する
      `${declarePage} await (page.waitForTimeout as (ms: number) => Promise<void>)(1000);`,
      `${declarePage} await (page.waitForTimeout!)(1000);`,
      `${declarePage} const wait = page.waitForTimeout as (ms: number) => Promise<void>; await wait(1000);`,
      `${declarePage} await (page.waitForTimeout as (ms: number) => Promise<void>).call(page, 1000);`,
      // 結果を使わない変数に代入しても検出する
      `${declarePage} const unused = page.waitForTimeout(1000);`,
    ].map((code) => ({ code, options, errors: [{ messageId: 'restricted' }] })),
  ],
});

// フロントエンドで禁止する API（実際の quasar の型定義を解決して判定する。依存の更新で宣言元が変わった場合もここで失敗する）
const frontendOptions = [{ apis: FRONTEND_RESTRICTED_APIS }];
ruleTester.run('no-restricted-api（フロントエンド）', rule, {
  valid: [
    // 自作の同名の関数は報告しない
    {
      code: "function getCssVar(name: string) { return name; } getCssVar('primary');",
      options: frontendOptions,
    },
    // 互いを初期化子に持つ別名でも，無限に辿らずに判定を終える
    {
      code: 'var a: () => void = b; var b: () => void = a; a();',
      options: frontendOptions,
    },
  ],
  invalid: [
    ...[
      "import { getCssVar } from 'quasar'; getCssVar('primary');",
      "import { getCssVar as cssVar } from 'quasar'; cssVar('primary');",
      "import { colors } from 'quasar'; colors.getPaletteColor('primary');",
      // 型アサーションで関数の型を書き換えた別名を通しても，元の API で判定する
      "import { getCssVar } from 'quasar'; const read = getCssVar as (name: string) => string; read('primary');",
      "import { getCssVar } from 'quasar'; const read = getCssVar; const again = read as (name: string) => string; again('primary');",
    ].map((code) => ({
      code,
      options: frontendOptions,
      errors: [{ messageId: 'restricted' }],
    })),
  ],
});
