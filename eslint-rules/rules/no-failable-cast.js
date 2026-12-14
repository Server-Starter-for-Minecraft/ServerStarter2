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
     * @typedef {{ checked: boolean; annotation?: ts.TypeNode }} Declared
     * 代入先の宣言の情報
     * - `checked: false`: 型注釈の無い変数など，宣言の型を値から推論するため検査しない
     * - `annotation`: 宣言の型注釈（宣言の分からない代入先は undefined）
     */

    /**
     * シンボルの宣言の型注釈を調べる
     *
     * @param {ts.Symbol | undefined} symbol 代入先のシンボル
     * @returns {Declared} 宣言の情報
     */
    function annotationOfSymbol(symbol) {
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
        // setter（`set v(x: Failable<unknown>)`）は引数の型注釈を代入先の型とする
        if (ts.isSetAccessorDeclaration(decl)) {
          return { checked: true, annotation: decl.parameters[0]?.type };
        }
      }
      return { checked: true };
    }

    /**
     * 型注釈が型パラメータを参照しているか（`Array<T>` の `[n: number]: T` など）
     *
     * 型パラメータは利用側で具体化されるため，宣言の型注釈ではなく利用側の型注釈で判定する必要がある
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
     * プロパティへの代入（`m.v = x`・`m[k] = x`）の，プロパティ自身の宣言を調べる
     *
     * 添字の代入では，添字の変数の宣言ではなく，代入先のプロパティまたは添字シグネチャの宣言を見る
     *
     * @param {import('@typescript-eslint/utils').TSESTree.MemberExpression} target 代入先
     * @returns {Declared} 宣言の情報
     */
    function declaredOfMember(target) {
      if (!target.computed) {
        return annotationOfSymbol(
          resolveSymbol(
            checker,
            services.esTreeNodeToTSNodeMap.get(target.property)
          )
        );
      }
      const objectType = services.getTypeAtLocation(target.object);
      const keyType = services.getTypeAtLocation(target.property);
      // 添字がリテラル（`m['v']`）であれば，そのプロパティの宣言を見る
      if (keyType.isStringLiteral() || keyType.isNumberLiteral()) {
        const property = checker.getPropertyOfType(
          objectType,
          String(keyType.value)
        );
        if (property !== undefined) return annotationOfSymbol(property);
      }
      // 添字シグネチャ（`{ [k: string]: Failable<unknown> }`・interface を含む）の宣言を見る
      // （添字の型に合うシグネチャを優先し，数値の添字に数値のシグネチャが無ければ文字列のシグネチャを使う）
      const infos = checker.getIndexInfosOfType(objectType);
      const isNumericKey = checker.isTypeAssignableTo(
        keyType,
        checker.getNumberType()
      );
      const index =
        infos.find((info) =>
          checker.isTypeAssignableTo(keyType, info.keyType)
        ) ??
        (isNumericKey
          ? infos.find((info) =>
              checker.isTypeAssignableTo(checker.getStringType(), info.keyType)
            )
          : undefined);
      return { checked: true, annotation: index?.declaration?.type };
    }

    /**
     * 型注釈が，指定した名前の型パラメータを参照しているか
     *
     * @param {ts.Node} typeNode 型注釈
     * @param {string[]} names 型パラメータの名前
     * @returns {boolean} 参照していれば true
     */
    function usesTypeParameters(typeNode, names) {
      if (names.length === 0) return false;
      if (
        ts.isTypeReferenceNode(typeNode) &&
        ts.isIdentifier(typeNode.typeName) &&
        names.includes(typeNode.typeName.text)
      ) {
        return true;
      }
      return (
        ts.forEachChild(typeNode, (child) =>
          usesTypeParameters(child, names)
        ) === true
      );
    }

    /**
     * 初期値の式が明示している型注釈を返す（明示していなければ undefined）
     *
     * 型の位置（型引数・型アサーション・呼び出した関数の戻り値の型注釈）だけを見て，引数や関数の本体には入らない
     * （引数の中の呼び出しが Failable を返しても，初期値の型がエラーを含むことにはならないため）
     *
     * @param {ts.Expression} expr 初期値の式
     * @returns {ts.TypeNode[] | undefined} 明示している型注釈
     */
    function explicitTypesOfInitializer(expr) {
      if (
        ts.isParenthesizedExpression(expr) ||
        ts.isAwaitExpression(expr) ||
        ts.isNonNullExpression(expr)
      ) {
        return explicitTypesOfInitializer(expr.expression);
      }
      if (
        ts.isAsExpression(expr) ||
        ts.isTypeAssertionExpression(expr) ||
        ts.isSatisfiesExpression(expr)
      ) {
        return [expr.type];
      }
      if (ts.isCallExpression(expr) || ts.isNewExpression(expr)) {
        if (expr.typeArguments !== undefined) return [...expr.typeArguments];
        const declaration = checker.getResolvedSignature(expr)?.declaration;
        // 戻り値の型注釈が関数の型パラメータを参照する（`mk<T>(x: T): Box<T>` を型引数なしで呼ぶ）場合は，
        // 戻り値の型が引数から推論されるため型を明示していない
        if (
          declaration !== undefined &&
          !ts.isJSDocSignature(declaration) &&
          declaration.type !== undefined &&
          !usesTypeParameters(
            declaration.type,
            (declaration.typeParameters ?? []).map((tp) => tp.name.text)
          )
        ) {
          return [declaration.type];
        }
      }
      return undefined;
    }

    /**
     * 型注釈の無い変数・プロパティを，代入先のオブジェクトとして検査するかを調べる
     *
     * 型が他の値から決まる（推論・文脈から型が付く）場合は，`Failable<unknown>` を明示しているかが分からないため検査しない
     * （誤報を避ける）。初期値が型を明示していて，その型がエラーを含まない場合（`new Box<unknown>()` など）だけ検査する
     *
     * @param {ts.Expression | undefined} initializer 初期値
     * @returns {Declared} 宣言の情報
     */
    function declaredOfUnannotated(initializer) {
      const types =
        initializer === undefined
          ? undefined
          : explicitTypesOfInitializer(initializer);
      if (types === undefined) return { checked: false };
      if (types.some((type) => mentionsErrorAlias(type))) {
        return { checked: false };
      }
      return { checked: true, annotation: types[0] };
    }

    /**
     * オブジェクト（代入先の `m.v` の `m`）として使う変数・プロパティのシンボルの宣言を調べる
     *
     * - 型注釈を読む範囲は，変数・プロパティ（型リテラル・interface を含む）・引数・getter の戻り値
     * - 型注釈の無い変数・プロパティは，初期値の型で判定する（declaredOfUnannotated）
     * - 宣言が無い（`Record` などの mapped type のプロパティ）場合は，型注釈の分からない宣言として返す
     *
     * @param {ts.Symbol | undefined} symbol オブジェクトのシンボル
     * @returns {Declared} 宣言の情報
     */
    function declaredOfOwnerSymbol(symbol) {
      for (const decl of symbol?.declarations ?? []) {
        if (
          ts.isVariableDeclaration(decl) ||
          ts.isPropertyDeclaration(decl) ||
          ts.isParameter(decl)
        ) {
          return decl.type !== undefined
            ? { checked: true, annotation: decl.type }
            : declaredOfUnannotated(decl.initializer);
        }
        if (ts.isPropertySignature(decl) || ts.isGetAccessorDeclaration(decl)) {
          return decl.type !== undefined
            ? { checked: true, annotation: decl.type }
            : { checked: false };
        }
      }
      return { checked: true };
    }

    /**
     * プロパティを持つオブジェクト（代入先の `m.v` の `m`）の宣言を調べる
     *
     * オブジェクトの型は代入した値から推論されないため，型注釈の無い変数・プロパティも初期値の型で判定する。
     * オブジェクトがプロパティ（`o.b`・`this.b`）で，その型注釈が分からない（宣言が無い）か型パラメータで
     * 具体化される場合は，さらに外側のオブジェクトの宣言で判定する
     *
     * @param {import('@typescript-eslint/utils').TSESTree.Node} owner オブジェクトの式
     * @returns {Declared} 宣言の情報
     */
    function declaredOfOwner(owner) {
      if (owner.type === AST_NODE_TYPES.Identifier) {
        return declaredOfOwnerSymbol(
          resolveSymbol(checker, services.esTreeNodeToTSNodeMap.get(owner))
        );
      }
      if (owner.type !== AST_NODE_TYPES.MemberExpression) {
        return { checked: true };
      }
      if (owner.computed) return declaredOfTarget(owner);
      const declared = declaredOfOwnerSymbol(
        resolveSymbol(
          checker,
          services.esTreeNodeToTSNodeMap.get(owner.property)
        )
      );
      if (
        declared.checked &&
        (declared.annotation === undefined ||
          referencesTypeParameter(declared.annotation))
      ) {
        return declaredOfOwner(owner.object);
      }
      return declared;
    }

    /**
     * 代入先の宣言を調べる
     *
     * プロパティの宣言から型注釈が分からない場合（`Record` などの mapped type で宣言が無い，
     * `Array<T>` のように型パラメータで具体化される）は，代入先のオブジェクトの宣言で判定する
     * （`Failable<unknown>[]`・`Record<string, Failable<unknown>>` の要素の型は `unknown` に畳み込まれるため）
     *
     * @param {import('@typescript-eslint/utils').TSESTree.Node} target 代入先
     * @returns {Declared} 宣言の情報
     */
    function declaredOfTarget(target) {
      if (target.type !== AST_NODE_TYPES.MemberExpression) {
        return annotationOfSymbol(
          resolveSymbol(checker, services.esTreeNodeToTSNodeMap.get(target))
        );
      }
      const own = declaredOfMember(target);
      if (
        own.checked &&
        (own.annotation === undefined ||
          referencesTypeParameter(own.annotation))
      ) {
        return declaredOfOwner(target.object);
      }
      return own;
    }

    /**
     * 代入・初期化で，エラーを含む値をエラーを含まない型へ入れていないか
     *
     * @param {import('@typescript-eslint/utils').TSESTree.Expression} value 代入する値
     * @param {ts.Type} declaredType 代入先の型
     * @param {Declared} declared 代入先の宣言の情報
     * @param {import('@typescript-eslint/utils').TSESTree.Node} node 報告するノード
     */
    function checkWiden(value, declaredType, declared, node) {
      if (!containsError(checker, services.getTypeAtLocation(value))) return;
      if (containsError(checker, declaredType)) return;
      if (!declared.checked) return;
      if (
        declared.annotation !== undefined &&
        mentionsErrorAlias(declared.annotation)
      ) {
        return;
      }
      report({ node, messageId: 'widen' });
    }

    /**
     * 型注釈のある宣言（変数・プロパティ）の初期化を検査する
     *
     * @param {import('@typescript-eslint/utils').TSESTree.TSTypeAnnotation} typeAnnotation 宣言の型注釈
     * @param {import('@typescript-eslint/utils').TSESTree.Expression} value 初期値
     * @param {import('@typescript-eslint/utils').TSESTree.Node} node 報告するノード
     */
    function checkInitializer(typeAnnotation, value, node) {
      const annotation = /** @type {ts.TypeNode} */ (
        services.esTreeNodeToTSNodeMap.get(typeAnnotation.typeAnnotation)
      );
      checkWiden(
        value,
        checker.getTypeFromTypeNode(annotation),
        { checked: true, annotation },
        node
      );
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
        checkWiden(
          node.right,
          services.getTypeAtLocation(node.left),
          declaredOfTarget(node.left),
          node
        );
      },
      // 型注釈のある変数（`const x: unknown = f()`）
      VariableDeclarator(node) {
        if (node.init == null) return;
        if (node.id.type !== AST_NODE_TYPES.Identifier) return;
        if (node.id.typeAnnotation === undefined) return;
        checkInitializer(node.id.typeAnnotation, node.init, node);
      },
      // 型注釈のあるプロパティ（`private x: unknown = f()`）。計算プロパティ（`[key]: unknown`）も，キーではなく型注釈で判定する
      PropertyDefinition(node) {
        if (node.value == null) return;
        if (node.typeAnnotation === undefined) return;
        checkInitializer(node.typeAnnotation, node.value, node);
      },
      TSAsExpression: check,
      TSTypeAssertion: check,
      TSNonNullExpression: check,
    };
  },
});
