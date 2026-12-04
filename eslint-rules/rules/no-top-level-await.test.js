import { createRuleTester } from '../utils/ruleTester.js';
import rule from './no-top-level-await.js';

const ruleTester = createRuleTester();
const errors = [{ messageId: 'topLevelAwait' }];

ruleTester.run('no-top-level-await', rule, {
  valid: [
    // 関数の中の await（呼び出し時に実行される）
    { code: 'export async function f() { await Promise.resolve(); }' },
    { code: 'export const f = async () => await Promise.resolve();' },
    {
      code: 'export const f = async function () { for await (const x of []) { void x; } };',
    },
    {
      code: 'export class A { async m() { await Promise.resolve(); } }',
    },
    {
      code: 'export async function f() { await using r = { [Symbol.asyncDispose]: async () => {} }; void r; }',
    },
    // トップレベルの関数の中の，さらに入れ子の関数の中
    {
      code: 'export function f() { return async () => { await Promise.resolve(); }; }',
    },
    // Promise を待たずに受け取るだけであれば，モジュールの読み込みは止まらない
    { code: "export const loaded = import('./local');" },
    // in-source テストはテストのコードとして扱う
    {
      code: "if (import.meta.vitest) { const m = await import('./local'); void m; }",
    },
    {
      code: 'if (import.meta.vitest) { for await (const x of []) { void x; } }',
    },
  ],
  invalid: [
    { code: 'await Promise.resolve();', errors },
    { code: "export const m = await import('./local');", errors },
    { code: 'for await (const x of []) { void x; }', errors },
    {
      code: 'await using r = { [Symbol.asyncDispose]: async () => {} }; void r;',
      errors,
    },
    // ブロック・条件の中でも，関数の外であればトップレベル
    { code: 'if (true) { await Promise.resolve(); }', errors },
    { code: '{ await Promise.resolve(); }', errors },
    // 結果を捨てる・型を付ける・未使用の変数に入れる形でも，読み込み時に待つことは変わらない
    { code: 'void (await Promise.resolve());', errors },
    { code: 'export const v = (await Promise.resolve(1)) as number;', errors },
    { code: 'const unused = await Promise.resolve(1);', errors },
    // in-source テストの else の側は本番で実行される
    {
      code: 'if (import.meta.vitest) {} else { await Promise.resolve(); }',
      errors,
    },
  ],
});
