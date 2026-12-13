// @ts-check
import { createRuleTester } from '../utils/ruleTester.js';
import noBooleanSuccessAssertion from './no-boolean-success-assertion.js';

const ruleTester = createRuleTester();

/**
 * テストのコードで使う，Vitest の expect と ServerStarter2 のエラーの判定関数の宣言
 *
 * 判定関数は宣言元のファイルで特定するため，別のファイル（fixtures/errorGuard.ts）から import する
 */
const PRELUDE = `
import { expect } from 'vitest';
import { isError, isValid, isError as failed, Failable } from './errorGuard';
declare const x: Failable<number>;
`;

const guards = [
  { name: 'isError', kind: 'error', declarationFile: /errorGuard\.ts$/ },
  { name: 'isValid', kind: 'valid', declarationFile: /errorGuard\.ts$/ },
];

/**
 * @param {string} code 検査するコード
 */
const withPrelude = (code) => ({
  code: `${PRELUDE} ${code}`,
  options: [{ guards }],
});

ruleTester.run('no-boolean-success-assertion', noBooleanSuccessAssertion, {
  valid: [
    // 失敗を確かめるものは，失敗したときに表示される値が成功の値のため対象外
    'expect(isError(x)).toBe(true);',
    'expect(isValid(x)).toBe(false);',
    'expect(isError(x)).toBeTruthy();',
    'expect(isValid(x)).toBeFalsy();',
    'expect(isError(x)).not.toBe(false);',
    'expect(!isError(x)).toBe(false);',
    'expect(isError(x) as boolean).toBe(true);',
    // 真偽値のリテラル以外との比較は対象外
    'declare const b: boolean; expect(isError(x)).toBe(b);',
    // 真偽値を比較した式を渡すものは対象外（判定関数の戻り値を直接確かめるものだけを対象とする）
    'expect(isError(x) === false).toBe(true);',
    // 同名の別の関数（判定関数の宣言元と異なる）は対象外
    'function f() { const isError = (_: unknown) => false; expect(isError(x)).toBe(false); }',
    // Vitest 以外の同名の関数は対象外
    'function g() { const expect = (_: unknown) => ({ toBe: (_v: boolean) => {} }); expect(isError(x)).toBe(false); }',
  ].map(withPrelude),
  invalid: [
    'expect(isError(x)).toBe(false);',
    'expect(isError(x)).toEqual(false);',
    'expect(isError(x)).toStrictEqual(false);',
    'expect(isValid(x)).toBe(true);',
    'expect(isError(x)).toBeFalsy();',
    'expect(isValid(x)).toBeTruthy();',
    // `.not` で反転したもの
    'expect(isError(x)).not.toBe(true);',
    'expect(isValid(x)).not.toBeFalsy();',
    // `!` で反転したもの
    'expect(!isError(x)).toBe(true);',
    'expect(!isValid(x)).toBeFalsy();',
    // expect.soft・メッセージ付きの expect（戻り値の型で expect を判定するため検出する）
    'expect.soft(isError(x)).toBe(false);',
    "expect(isError(x), 'msg').toBe(false);",
    // !! で真偽値にしたもの・省略可能な呼び出し
    'expect(!!isValid(x)).toBe(true);',
    'expect(isError(x))?.toBe(false);',
    // 型アサーションなど，値を変えない型の構文を挟んだもの
    'expect(isError(x) as boolean).toBe(false);',
    'expect(!(isValid(x) as boolean)).toBe(false);',
    'expect(isError(x) satisfies boolean).toBeFalsy();',
    // void で捨てる・未使用の変数に入れるもの
    'void expect(isError(x)).toBe(false);',
    'const unused = expect(isError(x)).toBe(false);',
    // 別名で import した判定関数
    'expect(failed(x)).toBe(false);',
  ].map((code) => ({
    ...withPrelude(code),
    errors: [{ messageId: 'useAssertOk' }],
  })),
});
