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
 * ただし `Failable<unknown>` は TypeScript が `unknown` に畳み込むため，型ではなく型注釈で Failable などを使っているかで判定する。
 * 型注釈を確実に読めるのは，代入先が変数・プロパティ・引数の宣言で型注釈を持つ場合だけのため，それ以外
 * （添字の代入・setter・`Record` のような宣言の無いプロパティ・型パラメータで具体化される型注釈・
 * 型クエリや添字アクセス型のように他の宣言から型が決まる型注釈）は検査しない。
 * 誤報を避けるため見逃しを許す（狙いは `private lock: Promise<unknown>` のような宣言への代入）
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
     * 別名（`Failable`・利用側の `type Lock = Promise<Failable<unknown>>`）は宣言の中までたどり，
     * 型パラメータを参照しない部分（`Failable<T> = T | ErrorMessage` の `ErrorMessage`）の型で判定する。
     * ジェネリックな別名の具体化していない型（再帰する条件型など）を調べると TypeScript が無限に再帰するため，
     * 型パラメータを参照する部分の型は調べない
     *
     * @param {ts.Node} typeNode 型注釈
     * @returns {boolean} エラーを含む型の別名を使っていれば true
     */
    function mentionsErrorAlias(typeNode) {
      /** @type {Set<ts.Symbol>} この判定でたどった別名 */
      const visited = new Set();
      const result = searchErrorAlias(typeNode, visited);
      // 起点から判定し終えて見つからなければ，たどった別名はどれもエラーを含む型を使っていない
      // （循環の途中の別名の結果は，循環の先が判定中のため確定しない。起点から判定し終えたときに確定する）
      if (!result) {
        for (const symbol of visited) aliasCache.set(symbol, false);
      }
      return result;
    }

    /** @type {Map<ts.Symbol, boolean>} 別名ごとの，宣言の中でエラーを含む型を使っているかの確定した結果 */
    const aliasCache = new Map();

    /**
     * mentionsErrorAlias の本体（たどった別名を visited に記録し，循環する別名では止める）
     *
     * @param {ts.Node} typeNode 型注釈
     * @param {Set<ts.Symbol>} visited この判定でたどった別名
     * @returns {boolean} エラーを含む型の別名を使っていれば true
     */
    function searchErrorAlias(typeNode, visited) {
      if (
        ts.isTypeNode(typeNode) &&
        !referencesTypeParameter(typeNode) &&
        containsError(checker, checker.getTypeFromTypeNode(typeNode))
      ) {
        return true;
      }
      if (ts.isTypeReferenceNode(typeNode)) {
        const symbol = resolveSymbol(checker, typeNode.typeName);
        if (
          symbol !== undefined &&
          symbol.flags & ts.SymbolFlags.TypeAlias &&
          aliasMentionsError(symbol, visited)
        ) {
          return true;
        }
      }
      return (
        ts.forEachChild(typeNode, (child) =>
          searchErrorAlias(child, visited)
        ) === true
      );
    }

    /**
     * 型の別名の宣言の中で，エラーを含む型を使っているか
     *
     * @param {ts.Symbol} symbol 型の別名
     * @param {Set<ts.Symbol>} visited この判定でたどった別名
     * @returns {boolean} エラーを含む型を使っていれば true
     */
    function aliasMentionsError(symbol, visited) {
      const cached = aliasCache.get(symbol);
      if (cached !== undefined) return cached;
      // 判定中の別名へ循環したら，その別名の判定に任せる
      if (visited.has(symbol)) return false;
      visited.add(symbol);
      const result = (symbol.declarations ?? []).some(
        (decl) =>
          ts.isTypeAliasDeclaration(decl) &&
          searchErrorAlias(decl.type, visited)
      );
      // エラーを含む型を使っていることは循環に関わらず確定する
      if (result) aliasCache.set(symbol, true);
      return result;
    }

    /**
     * 型注釈が，型クエリ（`typeof x`）や添字アクセス型（`Slots['v']`）のように他の宣言から型が決まる部分を含むか
     *
     * 参照先の宣言で `Failable<unknown>` を明示していても，`unknown` に畳み込まれた型しか得られず，
     * 型注釈からは明示したかが分からない。別名（`type V = Slots['v']`）の宣言の中までたどる。
     * 型パラメータを参照する添字アクセス型（`Partial` の `T[P]`）は具体化の仕組みであり，他の宣言から型を得るものではないため含めない
     *
     * @param {ts.Node} typeNode 型注釈
     * @param {Set<ts.Symbol>} [visited] たどった別名（循環する別名で止める）
     * @returns {boolean} 他の宣言から型が決まる部分を含めば true
     */
    function derivesFromOtherDeclaration(typeNode, visited = new Set()) {
      // `typeof import('./m').x` は TypeQuery ではなく isTypeOf の ImportType になる
      if (
        ts.isTypeQueryNode(typeNode) ||
        (ts.isImportTypeNode(typeNode) && typeNode.isTypeOf)
      ) {
        return true;
      }
      if (
        ts.isIndexedAccessTypeNode(typeNode) &&
        !referencesTypeParameter(typeNode)
      ) {
        return true;
      }
      if (ts.isTypeReferenceNode(typeNode)) {
        const symbol = resolveSymbol(checker, typeNode.typeName);
        if (
          symbol !== undefined &&
          symbol.flags & ts.SymbolFlags.TypeAlias &&
          !visited.has(symbol)
        ) {
          visited.add(symbol);
          const derives = (symbol.declarations ?? []).some(
            (decl) =>
              ts.isTypeAliasDeclaration(decl) &&
              derivesFromOtherDeclaration(decl.type, visited)
          );
          if (derives) return true;
        }
      }
      return (
        ts.forEachChild(typeNode, (child) =>
          derivesFromOtherDeclaration(child, visited)
        ) === true
      );
    }

    /**
     * 型注釈が型パラメータを参照しているか（`class Box<T> { v!: T }` の `T` など）
     *
     * 型パラメータは利用側で具体化されるため，宣言の型注釈からは `Failable<unknown>` を明示したかが分からない
     *
     * @param {ts.Node} typeNode 型注釈
     * @returns {boolean} 型パラメータを参照していれば true
     */
    function referencesTypeParameter(typeNode) {
      if (ts.isTypeReferenceNode(typeNode)) {
        const symbol = checker.getSymbolAtLocation(typeNode.typeName);
        if (
          symbol !== undefined &&
          symbol.flags & ts.SymbolFlags.TypeParameter
        ) {
          return true;
        }
      }
      return ts.forEachChild(typeNode, referencesTypeParameter) === true;
    }

    /**
     * 代入先（`x`・`o.x`）の宣言の型注釈を返す
     *
     * 変数・プロパティ・引数の宣言の型注釈だけを読む。それ以外（添字の代入・分割代入・setter・
     * `Record` のような宣言の無いプロパティ・オブジェクトリテラルのプロパティ・型注釈の無い宣言）は，`Failable<unknown>` を明示しているかが分からないため
     * undefined を返し，検査しない（誤報を避け，見逃しを許す）
     *
     * @param {import('@typescript-eslint/utils').TSESTree.Node} target 代入先
     * @returns {ts.TypeNode | undefined} 型注釈
     */
    function annotationOfTarget(target) {
      /** @type {import('@typescript-eslint/utils').TSESTree.Node} */
      let name;
      if (target.type === AST_NODE_TYPES.Identifier) {
        name = target;
      } else if (
        target.type === AST_NODE_TYPES.MemberExpression &&
        !target.computed
      ) {
        name = target.property;
      } else {
        return undefined;
      }
      const decl = resolveSymbol(
        checker,
        services.esTreeNodeToTSNodeMap.get(name)
      )?.valueDeclaration;
      if (
        decl !== undefined &&
        (ts.isVariableDeclaration(decl) ||
          ts.isPropertyDeclaration(decl) ||
          ts.isPropertySignature(decl) ||
          ts.isParameter(decl))
      ) {
        return decl.type;
      }
      return undefined;
    }

    /**
     * エラーを含む値を，型注釈でエラーを含まない型とした宣言へ入れていないか
     *
     * @param {import('@typescript-eslint/utils').TSESTree.Expression} value 代入する値
     * @param {ts.TypeNode | undefined} annotation 代入先の宣言の型注釈
     * @param {import('@typescript-eslint/utils').TSESTree.Node} node 報告するノード
     */
    function checkWiden(value, annotation, node) {
      if (annotation === undefined) return;
      if (!containsError(checker, services.getTypeAtLocation(value))) return;
      if (containsError(checker, checker.getTypeFromTypeNode(annotation))) {
        return;
      }
      // 型パラメータで具体化される型注釈（`class Box<T> { v!: T }`・Vue の `Ref<T>` の `value`）は，
      // 利用側で `Failable<unknown>` を明示したかが分からないため検査しない
      if (referencesTypeParameter(annotation)) return;
      if (mentionsErrorAlias(annotation)) return;
      // 型クエリ・添字アクセス型（`typeof safe`・`Slots['v']`）は，参照先で `Failable<unknown>` を明示したかが分からないため検査しない
      if (derivesFromOtherDeclaration(annotation)) return;
      report({ node, messageId: 'widen' });
    }

    /**
     * ESTree の型注釈を，TypeScript の型注釈のノードに変換する
     *
     * @param {import('@typescript-eslint/utils').TSESTree.TSTypeAnnotation | undefined} typeAnnotation 宣言の型注釈
     * @returns {ts.TypeNode | undefined} TypeScript の型注釈のノード
     */
    function toTsTypeNode(typeAnnotation) {
      if (typeAnnotation === undefined) return undefined;
      return /** @type {ts.TypeNode} */ (
        services.esTreeNodeToTSNodeMap.get(typeAnnotation.typeAnnotation)
      );
    }

    return {
      AssignmentExpression(node) {
        // 算術の複合代入（`+=` など）はエラーを含む値に使えないため対象外。論理代入（`??=` など）は対象にする
        if (!['=', '??=', '||=', '&&='].includes(node.operator)) return;
        checkWiden(node.right, annotationOfTarget(node.left), node);
      },
      // 型注釈のある変数（`const x: unknown = f()`）
      VariableDeclarator(node) {
        if (node.init == null) return;
        if (node.id.type !== AST_NODE_TYPES.Identifier) return;
        checkWiden(node.init, toTsTypeNode(node.id.typeAnnotation), node);
      },
      // 型注釈のあるプロパティ（`private x: unknown = f()`。計算プロパティも型注釈で判定する）
      PropertyDefinition(node) {
        if (node.value == null) return;
        checkWiden(node.value, toTsTypeNode(node.typeAnnotation), node);
      },
      TSAsExpression: check,
      TSTypeAssertion: check,
      TSNonNullExpression: check,
    };
  },
});
