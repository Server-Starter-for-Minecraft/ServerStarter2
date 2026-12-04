// @ts-check
import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import { createRule } from '../utils/createRule.js';
import { reportOutsideInSourceTest } from '../utils/scope.js';

/**
 * モジュールのトップレベル（関数の外）での `await` を禁止する
 *
 * トップレベルの `await` は，次の理由からバックエンドで使わない。
 * - 循環した import の中にあると，バンドルしたメインプロセスで各モジュールの初期化が互いを待ち合って止まる
 *   （テスト・Bun のスクリプトはネイティブの ES Module として動くため起きず，テストでは検出できない）
 * - await するモジュールを import するモジュールは，すべて await の完了を待つため，アプリの読み込みが遅くなる
 * - ESM のメインプロセスでは，await の完了より先に Electron の `ready` が発生しうるため，
 *   ready の前に呼ぶ必要がある API（`app.setPath` など）が間に合わない可能性がある
 *
 * 非同期の初期化が必要な場合は，モジュールの読み込み時ではなく関数の呼び出し時（`app.whenReady()` の後など）に行う。
 * `await` 式・`for await`・`await using` を報告する。
 * in-source テスト（`if (import.meta.vitest)` の中）はテストのコードとして扱い，対象外とする
 */

/** @typedef {import('@typescript-eslint/utils').TSESTree.Node} Node */

/** `await` の範囲を区切る（中の `await` がトップレベルにならない）ノードの種類 */
const FUNCTION_TYPES = new Set([
  AST_NODE_TYPES.FunctionDeclaration,
  AST_NODE_TYPES.FunctionExpression,
  AST_NODE_TYPES.ArrowFunctionExpression,
]);

/**
 * ノードがモジュールのトップレベル（どの関数にも囲まれていない位置）にあるか
 *
 * @param {Node} node 判定するノード
 * @returns {boolean} トップレベルにあれば true
 */
function isTopLevel(node) {
  for (let current = node.parent; current != null; current = current.parent) {
    if (FUNCTION_TYPES.has(current.type)) return false;
  }
  return true;
}

export default createRule({
  name: 'no-top-level-await',
  meta: {
    type: 'problem',
    docs: {
      description:
        'モジュールのトップレベルでの await を禁止する（非同期の初期化は関数の呼び出し時に行う）',
    },
    messages: {
      topLevelAwait:
        'モジュールのトップレベルで await しないでください。非同期の初期化は，モジュールの読み込み時ではなく関数の呼び出し時（app.whenReady() の後など）に行ってください',
    },
    schema: [],
  },
  defaultOptions: [],
  create(context) {
    const report = reportOutsideInSourceTest(context);

    /** @param {Node} node 報告するノード */
    function check(node) {
      if (!isTopLevel(node)) return;
      report({ node, messageId: 'topLevelAwait' });
    }

    return {
      AwaitExpression: check,
      ForOfStatement(node) {
        if (node.await) check(node);
      },
      VariableDeclaration(node) {
        if (node.kind === 'await using') check(node);
      },
    };
  },
});
