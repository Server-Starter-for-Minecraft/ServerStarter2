// @ts-check
import { resolveSymbol } from './types.js';

/** @typedef {import('../rules/no-silent-error.js').ErrorGuard} ErrorGuard */

/**
 * 呼び出している関数が，エラーの判定関数（設定 `guards`）であれば，その判定関数を返す
 *
 * 名前だけでは別名での import・同名の別の関数を区別できないため，
 * 型チェッカーで解決した宣言（名前と宣言元のファイル）で特定する
 *
 * @param {import('typescript').TypeChecker} checker 型チェッカー
 * @param {import('typescript').Node} callee 呼び出している関数の式（TypeScript のノード）
 * @param {ErrorGuard[]} guards エラーの判定関数の一覧
 * @returns {ErrorGuard | undefined} 該当する判定関数
 */
export function findErrorGuard(checker, callee, guards) {
  const symbol = resolveSymbol(checker, callee);
  if (symbol === undefined) return undefined;
  return guards.find(
    (g) =>
      g.name === symbol.getName() &&
      (symbol.declarations ?? []).some((d) =>
        g.declarationFile.test(d.getSourceFile().fileName)
      )
  );
}
