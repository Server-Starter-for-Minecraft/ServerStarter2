// @ts-check
import { resolveSymbol } from './types.js';

/**
 * @typedef {object} ErrorGuard
 * @property {string} name 判定関数の名前
 * @property {'error' | 'valid'} kind エラーのときに真を返すか（error），正常のときに真を返すか（valid）
 * @property {RegExp} declarationFile 宣言元のファイルのパスに一致する正規表現
 */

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
