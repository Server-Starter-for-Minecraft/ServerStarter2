// @ts-check
import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import ts from 'typescript';
import { resolveSymbol } from './types.js';

/**
 * 例外を Failable へ変換する関数（`safeExec` など）に関する判定
 *
 * `no-unsafe-throwing-call`・`no-unconverted-external-call` で共通して使う
 */

/**
 * @typedef {object} ExceptionConverter
 * @property {string} name 関数の名前
 * @property {RegExp} declarationFile 宣言元のファイルのパスに一致する正規表現
 * @property {boolean} async 非同期の関数（Promise の reject）を Failable に変換できるか
 */

/** @typedef {import('@typescript-eslint/utils').TSESTree.Node} Node */

/**
 * 式が指す値（関数）のシンボルを返す（`a.b` は `b`，`a['b']` は `'b'` のシンボル）
 *
 * @param {import('@typescript-eslint/utils').ParserServicesWithTypeInformation} services パーサーの型情報
 * @param {Node} node 式
 * @returns {ts.Symbol | undefined} シンボル
 */
export function referencedSymbol(services, node) {
  const checker = services.program.getTypeChecker();
  const tsNode = services.esTreeNodeToTSNodeMap.get(node);
  const target = ts.isPropertyAccessExpression(tsNode)
    ? tsNode.name
    : ts.isElementAccessExpression(tsNode)
      ? tsNode.argumentExpression
      : tsNode;
  return resolveSymbol(checker, target);
}

/**
 * 変換用の関数の判定処理を作る
 *
 * @param {import('@typescript-eslint/utils').ParserServicesWithTypeInformation} services パーサーの型情報
 * @param {ExceptionConverter[]} converters 変換用の関数の設定
 */
export function createConverterMatcher(services, converters) {
  /**
   * 呼び出し先が変換用の関数（safeExec など）であれば，その設定を返す（宣言元で判定する）
   *
   * @param {Node} callee 呼び出し先の式
   * @returns {ExceptionConverter | undefined} 一致した変換用の関数の設定
   */
  function findConverter(callee) {
    const symbol = referencedSymbol(services, callee);
    if (symbol === undefined) return undefined;
    return converters.find(
      (converter) =>
        converter.name === symbol.getName() &&
        (symbol.declarations ?? []).some((decl) =>
          converter.declarationFile.test(decl.getSourceFile().fileName)
        )
    );
  }

  /**
   * 変換用の関数（safeExec など）に直接渡した関数の中にあるか
   *
   * 最も内側の関数だけを判定する（その関数の中で作った関数は，try の外で後から呼ばれうるため対象外）
   *
   * @param {Node} node 判定するノード
   * @returns {boolean} 変換用の関数に渡した関数の中にあれば true
   */
  function isInsideConverter(node) {
    for (let current = node.parent; current != null; current = current.parent) {
      if (
        current.type === AST_NODE_TYPES.ArrowFunctionExpression ||
        current.type === AST_NODE_TYPES.FunctionExpression ||
        current.type === AST_NODE_TYPES.FunctionDeclaration
      ) {
        const parent = current.parent;
        return (
          parent?.type === AST_NODE_TYPES.CallExpression &&
          parent.arguments.includes(current) &&
          findConverter(parent.callee) !== undefined
        );
      }
    }
    return false;
  }

  return { findConverter, isInsideConverter };
}
