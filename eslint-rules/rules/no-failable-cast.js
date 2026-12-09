// @ts-check
import { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils';
import ts from 'typescript';
import { createRule } from '../utils/createRule.js';
import { reportOutsideInSourceTest } from '../utils/scope.js';
import { containsError, resolveSymbol } from '../utils/types.js';

/**
 * 型アサーションで，失敗しうる値（Failable・WithError）のエラーを型から消すことを禁止する
 *
 * `result as Value` のように書くと，エラーかどうかを確認しないまま成功した値として扱えてしまう。
 * エラーを含む型から含まない型への型アサーション（`as`・`<T>x`・`x!`）を報告する。
 *
 * 型アサーションを使わなくても，エラーを含む値をエラーを含まない型（`unknown`・`Promise<unknown>` など）の
 * 変数・プロパティへ代入すると，その後の `await x;` などで結果を捨てても no-ignored-failable で検出できなくなる。
 * そのため，代入（`=`）と型注釈のある変数・プロパティの初期化で，エラーを含む値をエラーを含まない型へ入れることも報告する。
 * ただし `Failable<unknown>` は TypeScript が `unknown` に畳み込むため，型ではなく型注釈で Failable などを使っているかで判定する
 */

export default createRule({
  name: 'no-failable-cast',
  meta: {
    type: 'problem',
    docs: {
      description:
        '型アサーションや，エラーを含まない型への代入で Failable のエラーを型から消すことを禁止する',
    },
    messages: {
      cast: '型アサーションでエラーの可能性を消しています。isError / isValid で確認してから値を使ってください',
      widen:
        'エラーを含む値を，エラーを含まない型（unknown など）の変数・プロパティへ代入しています。代入先の型を Failable にするか，isError / isValid で確認してから代入してください',
    },
    schema: [],
  },
  defaultOptions: [],
  create(context) {
    const report = reportOutsideInSourceTest(context);
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();

    /**
     * @param {import('@typescript-eslint/utils').TSESTree.TSAsExpression | import('@typescript-eslint/utils').TSESTree.TSTypeAssertion | import('@typescript-eslint/utils').TSESTree.TSNonNullExpression} node 型アサーション
     */
    function check(node) {
      // `as const` は型を狭めるだけなので対象外
      if (
        node.type !== AST_NODE_TYPES.TSNonNullExpression &&
        node.typeAnnotation.type === AST_NODE_TYPES.TSTypeReference &&
        node.typeAnnotation.typeName.type === AST_NODE_TYPES.Identifier &&
        node.typeAnnotation.typeName.name === 'const'
      ) {
        return;
      }
      const source = services.getTypeAtLocation(node.expression);
      const target = services.getTypeAtLocation(node);
      if (containsError(checker, source) && !containsError(checker, target)) {
        report({ node, messageId: 'cast' });
      }
    }

    /**
     * 型注釈の中で，エラーを含む型の別名（`Failable` など）を使っているか
     *
     * `Failable<unknown>` は `unknown` に畳み込まれ，解決後の型からはエラーを含むことが分からないため，型注釈で判定する
     *
     * @param {ts.Node} typeNode 型注釈
     * @param {number} [depth] 別名をたどった深さ（循環する別名で止まらないよう制限する）
     * @returns {boolean} エラーを含む型の別名を使っていれば true
     */
    function mentionsErrorAlias(typeNode, depth = 0) {
      if (depth > 4) return false;
      if (ts.isTypeReferenceNode(typeNode)) {
        const symbol = resolveSymbol(checker, typeNode.typeName);
        if (symbol !== undefined && symbol.flags & ts.SymbolFlags.TypeAlias) {
          if (containsError(checker, checker.getDeclaredTypeOfSymbol(symbol))) {
            return true;
          }
          // 利用側で定義した別名（`type Lock = Promise<Failable<unknown>>`）は宣言の中までたどる
          const aliased = (symbol.declarations ?? []).some(
            (decl) =>
              ts.isTypeAliasDeclaration(decl) &&
              mentionsErrorAlias(decl.type, depth + 1)
          );
          if (aliased) return true;
        }
      }
      return (
        ts.forEachChild(typeNode, (child) =>
          mentionsErrorAlias(child, depth)
        ) === true
      );
    }

    /**
     * 代入先の宣言を調べる
     *
     * - `checked: false`: 型注釈の無い変数など，宣言の型を値から推論するため検査しない
     * - `annotation`: 宣言の型注釈（宣言の分からない代入先は undefined）
     *
     * @param {import('@typescript-eslint/utils').TSESTree.Node} target 代入先
     * @returns {{ checked: boolean; annotation?: ts.TypeNode }} 宣言の情報
     */
    function declaredAnnotation(target) {
      // 添字の代入（`m[k] = x`）は，添字の変数ではなく代入先のオブジェクトの宣言の型注釈で判定する
      // （`Record<string, Failable<unknown>>` の要素の型は `unknown` に畳み込まれるため）
      if (target.type === AST_NODE_TYPES.MemberExpression && target.computed) {
        return declaredAnnotation(target.object);
      }
      const name =
        target.type === AST_NODE_TYPES.MemberExpression
          ? target.property
          : target;
      const symbol = resolveSymbol(
        checker,
        services.esTreeNodeToTSNodeMap.get(name)
      );
      for (const decl of symbol?.declarations ?? []) {
        if (
          ts.isVariableDeclaration(decl) ||
          ts.isPropertyDeclaration(decl) ||
          ts.isPropertySignature(decl) ||
          ts.isParameter(decl)
        ) {
          // 型注釈の無い宣言は，代入した値から型が推論されるためエラーは消えない
          if (decl.type === undefined) return { checked: false };
          return { checked: true, annotation: decl.type };
        }
      }
      return { checked: true };
    }

    /**
     * 代入・初期化で，エラーを含む値をエラーを含まない型へ入れていないか
     *
     * @param {import('@typescript-eslint/utils').TSESTree.Node} target 代入先（宣言された型を持つノード）
     * @param {import('@typescript-eslint/utils').TSESTree.Expression} value 代入する値
     * @param {import('@typescript-eslint/utils').TSESTree.Node} node 報告するノード
     */
    function checkWiden(target, value, node) {
      if (!containsError(checker, services.getTypeAtLocation(value))) return;
      if (containsError(checker, services.getTypeAtLocation(target))) return;
      const { checked, annotation } = declaredAnnotation(target);
      if (!checked) return;
      if (annotation !== undefined && mentionsErrorAlias(annotation)) return;
      report({ node, messageId: 'widen' });
    }

    return {
      AssignmentExpression(node) {
        // 複合代入（`+=` など）はエラーを含む値に使えないため対象外
        if (node.operator !== '=') return;
        // 分割代入は要素ごとの型になるため対象外
        if (
          node.left.type !== AST_NODE_TYPES.Identifier &&
          node.left.type !== AST_NODE_TYPES.MemberExpression
        ) {
          return;
        }
        checkWiden(node.left, node.right, node);
      },
      // 型注釈のある変数（`const x: unknown = f()`）
      VariableDeclarator(node) {
        if (node.init == null) return;
        if (node.id.type !== AST_NODE_TYPES.Identifier) return;
        if (node.id.typeAnnotation === undefined) return;
        checkWiden(node.id, node.init, node);
      },
      // 型注釈のあるプロパティ（`private x: unknown = f()`）
      PropertyDefinition(node) {
        if (node.value == null) return;
        if (node.typeAnnotation === undefined) return;
        checkWiden(node.key, node.value, node);
      },
      TSAsExpression: check,
      TSTypeAssertion: check,
      TSNonNullExpression: check,
    };
  },
});
