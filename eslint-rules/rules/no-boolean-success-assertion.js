// @ts-check
import { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils';
import { createRule } from '../utils/createRule.js';
import { findErrorGuard } from '../utils/errorGuard.js';

/**
 * テストで，成功したことをエラーの判定関数の真偽値で確かめることを禁止する
 *
 * `expect(isError(x)).toBe(false)` のように書くと，失敗したときに「true になった」としか表示されず，
 * 返ってきたエラーの内容（HTTP ステータス・時間切れ・ハッシュの不一致など）がテストの出力に残らない（#352）。
 * 成功の確認は，失敗したときにエラーの内容を表示する `assertOk` を使う。
 *
 * 判定方法
 * - `expect(判定関数(x))` に続けて真偽値を確かめる呼び出しのうち，成功を確かめるものを報告する
 *   - `toBe` / `toEqual` / `toStrictEqual` に真偽値のリテラルを渡すもの
 *   - `toBeTruthy()` / `toBeFalsy()`
 *   - `.not` を挟む場合・判定関数を `!` で反転する場合も，成功を確かめるかを判定する
 * - 失敗を確かめるもの（`expect(isError(x)).toBe(true)`）は，失敗したときに表示される値が成功の値であり，
 *   原因の特定には困らないため報告しない
 * - エラーの判定関数と `expect` は，名前ではなく型チェッカーで解決した宣言で特定する
 *   （判定関数は設定 `guards`，`expect` は戻り値が Vitest の `Assertion` であるか）。別名での import も検出し，同名の別の関数は対象外とする
 * - Vitest の `expect` 以外の書き方（`assert(!isError(x))`・chai 形式の `.to.be.false` など）は対象外
 *   （現状のコードでは使っていない）。`expect(isValid(x) && x.y).toEqual(...)` のような論理積も対象外
 */

/** @typedef {import('../utils/errorGuard.js').ErrorGuard} ErrorGuard */
/** @typedef {import('@typescript-eslint/utils').TSESTree.Node} Node */

/** Vitest の `Assertion`（`expect` の戻り値）の宣言元のファイル */
const VITEST_DECLARATION_FILE = /\/node_modules\/(vitest|@vitest\/[^/]+)\//;

/** 値と等しいことを確かめる関数（引数に真偽値のリテラルを渡すものを対象とする） */
const EQUALITY_MATCHERS = ['toBe', 'toEqual', 'toStrictEqual'];

/** 真偽を確かめる関数（引数を取らない）と，確かめる値 */
const TRUTHINESS_MATCHERS = { toBeTruthy: true, toBeFalsy: false };

export default createRule({
  name: 'no-boolean-success-assertion',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'テストで成功したことをエラーの判定関数の真偽値で確かめることを禁止する',
    },
    messages: {
      useAssertOk:
        '成功の確認は assertOk を使ってください（失敗したときにエラーの内容が表示されます）',
    },
    schema: [
      {
        type: 'object',
        properties: { guards: { type: 'array' } },
        additionalProperties: false,
      },
    ],
  },
  defaultOptions: [/** @type {{ guards: ErrorGuard[] }} */ ({ guards: [] })],
  create(context, [{ guards }]) {
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();

    /**
     * 確かめる真偽値を返す（真偽値を確かめる呼び出しでなければ undefined）
     *
     * @param {import('@typescript-eslint/utils').TSESTree.CallExpression} node 呼び出し
     * @param {string} matcher 呼び出している関数の名前
     * @returns {boolean | undefined} 確かめる真偽値
     */
    function expectedBoolean(node, matcher) {
      if (matcher in TRUTHINESS_MATCHERS) {
        return node.arguments.length === 0
          ? TRUTHINESS_MATCHERS[
              /** @type {keyof typeof TRUTHINESS_MATCHERS} */ (matcher)
            ]
          : undefined;
      }
      if (!EQUALITY_MATCHERS.includes(matcher)) return undefined;
      const [arg] = node.arguments;
      if (
        node.arguments.length !== 1 ||
        arg.type !== AST_NODE_TYPES.Literal ||
        typeof arg.value !== 'boolean'
      ) {
        return undefined;
      }
      return arg.value;
    }

    /**
     * `expect(...)` の呼び出しであれば，その引数を返す
     *
     * `expect` は import した名前（Vitest では `globalExpect` の別名）・グローバルの宣言・`expect.soft` など
     * 宣言の形が一定でないため，戻り値が Vitest の `Assertion` であるかで判定する
     *
     * @param {Node} node 式
     * @returns {Node | undefined} `expect` に渡した値
     */
    function expectedValue(node) {
      if (
        node.type !== AST_NODE_TYPES.CallExpression ||
        node.arguments.length < 1 ||
        node.arguments[0].type === AST_NODE_TYPES.SpreadElement
      ) {
        return undefined;
      }
      const type = services.getTypeAtLocation(node);
      const symbol = type.aliasSymbol ?? type.getSymbol();
      if (
        symbol?.getName() !== 'Assertion' ||
        !(symbol.declarations ?? []).some((d) =>
          VITEST_DECLARATION_FILE.test(d.getSourceFile().fileName)
        )
      ) {
        return undefined;
      }
      return node.arguments[0];
    }

    /**
     * エラーの判定関数の呼び出しであれば，その結果が真になるのがエラーのときかを返す
     *
     * @param {Node} node 式
     * @returns {boolean | undefined} エラーのときに真になるか（判定関数の呼び出しでなければ undefined）
     */
    function errorWhenTrue(node) {
      let negated = false;
      let expr = node;
      // 値を変えない型の構文（`as`・`satisfies`・`!`）を外しながら，否定（`!`）を数える
      for (;;) {
        if (
          expr.type === AST_NODE_TYPES.UnaryExpression &&
          expr.operator === '!'
        ) {
          negated = !negated;
          expr = expr.argument;
        } else if (
          expr.type === AST_NODE_TYPES.TSAsExpression ||
          expr.type === AST_NODE_TYPES.TSSatisfiesExpression ||
          expr.type === AST_NODE_TYPES.TSTypeAssertion ||
          expr.type === AST_NODE_TYPES.TSNonNullExpression
        ) {
          expr = expr.expression;
        } else {
          break;
        }
      }
      if (expr.type !== AST_NODE_TYPES.CallExpression) return undefined;
      const guard = findErrorGuard(
        checker,
        services.esTreeNodeToTSNodeMap.get(expr.callee),
        guards
      );
      if (guard === undefined) return undefined;
      return (guard.kind === 'error') !== negated;
    }

    return {
      CallExpression(node) {
        if (
          node.callee.type !== AST_NODE_TYPES.MemberExpression ||
          node.callee.computed ||
          node.callee.property.type !== AST_NODE_TYPES.Identifier
        ) {
          return;
        }
        let expected = expectedBoolean(node, node.callee.property.name);
        if (expected === undefined) return;

        // `.not` を挟む場合は確かめる値が反転する
        let target = node.callee.object;
        while (
          target.type === AST_NODE_TYPES.MemberExpression &&
          !target.computed &&
          target.property.type === AST_NODE_TYPES.Identifier &&
          target.property.name === 'not'
        ) {
          expected = !expected;
          target = target.object;
        }

        const value = expectedValue(target);
        if (value === undefined) return;
        const whenTrue = errorWhenTrue(value);
        if (whenTrue === undefined) return;

        // 判定関数の結果が「エラーでない」側の値であることを確かめていれば，成功の確認
        if (expected !== whenTrue) {
          context.report({ node, messageId: 'useAssertOk' });
        }
      },
    };
  },
});
