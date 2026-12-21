// @ts-check
import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import ts from 'typescript';
import { resolveSymbol } from './types.js';

/**
 * 呼び出し先の API を，名前ではなく型チェッカーで解決した宣言元で判定する
 *
 * 独自ルール（`no-blocking-call`・`no-restricted-api`）で共通して使う。
 * 呼び出しの式のシンボルに加えて解決したシグネチャの宣言でも判定するため，
 * 分割代入・別名・`obj['name']`・`.call` / `.apply` を通した呼び出しも同じ API として扱える
 */

/**
 * @template T
 * @typedef {(declarations: ts.Declaration[], name: string) => T | undefined} ApiMatcher
 *   宣言（とその名前）が対象の API であれば，一致した設定を返す関数
 */

/**
 * 呼び出し先の API を判定する
 *
 * @template T
 * @param {ts.TypeChecker} checker 型チェッカー
 * @param {ts.CallExpression} call 呼び出し（TypeScript の構文木）
 * @param {import('@typescript-eslint/utils').TSESTree.CallExpression} node 呼び出し（ESLint の構文木）
 * @param {ApiMatcher<T>} match 宣言が対象の API かを判定する関数
 * @returns {{ matched: T; name: string } | undefined} 対象の API であれば，一致した設定と API の名前
 */
export function findCalledApi(checker, call, node, match) {
  /** 別名として辿った変数（`const a = b; const b = a;` のような循環で無限に辿らないよう記録する） */
  const visitedAliases = new Set();

  /**
   * 式が指す関数のシンボルで判定する（`a.b.c` は `c`，`a['c']` は `'c'`）
   *
   * @param {ts.Node} node 関数を指す式
   * @returns {{ matched: T; name: string } | undefined} 判定の結果
   */
  function bySymbol(node) {
    const expr = unwrapExpression(node);
    const target = ts.isPropertyAccessExpression(expr)
      ? expr.name
      : ts.isElementAccessExpression(expr)
        ? expr.argumentExpression
        : expr;
    const symbol = resolveSymbol(checker, target);
    if (symbol === undefined) return undefined;
    const matched = match(symbol.declarations ?? [], symbol.getName());
    if (matched !== undefined) return { matched, name: symbol.getName() };
    return byAliasSource(symbol);
  }

  /**
   * 別名の変数であれば，その元の API で判定する
   *
   * - `const st = fs.statSync`：初期化子の式で判定する
   * - `const read = getCssVar as F`：初期化子の変数（別名の別名を含む）で判定する
   * - `const st = fs.statSync.bind(fs)`：`bind` した元の関数で判定する
   * - `const { statSync } = fs`：分割代入の元のオブジェクトのプロパティで判定する
   * （関数の型を持つ定数として宣言された API や，型アサーションで型を書き換えた別名は，
   * シグネチャの宣言に名前が無いため，元の宣言まで辿る）
   *
   * @param {ts.Symbol} symbol 変数のシンボル
   * @returns {{ matched: T; name: string } | undefined} 判定の結果
   */
  function byAliasSource(symbol) {
    const declaration = symbol.valueDeclaration;
    if (declaration === undefined || visitedAliases.has(symbol)) {
      return undefined;
    }
    visitedAliases.add(symbol);
    // 初期化子の型アサーション・括弧は外して辿る（`const w = page.waitForTimeout as F`）
    const initializer =
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer !== undefined
        ? unwrapExpression(declaration.initializer)
        : undefined;
    if (
      ts.isVariableDeclaration(declaration) &&
      ts.isIdentifier(declaration.name) &&
      initializer !== undefined &&
      (ts.isPropertyAccessExpression(initializer) ||
        ts.isElementAccessExpression(initializer) ||
        ts.isIdentifier(initializer))
    ) {
      return bySymbol(initializer);
    }
    if (
      initializer !== undefined &&
      ts.isCallExpression(initializer) &&
      ts.isPropertyAccessExpression(initializer.expression) &&
      initializer.expression.name.text === 'bind'
    ) {
      return bySymbol(initializer.expression.expression);
    }
    if (
      ts.isBindingElement(declaration) &&
      ts.isObjectBindingPattern(declaration.parent) &&
      ts.isVariableDeclaration(declaration.parent.parent) &&
      declaration.parent.parent.initializer !== undefined
    ) {
      const key = declaration.propertyName ?? declaration.name;
      if (!ts.isIdentifier(key)) return undefined;
      const property = checker
        .getTypeAtLocation(declaration.parent.parent.initializer)
        .getProperty(key.text);
      if (property === undefined) return undefined;
      const matched = match(property.declarations ?? [], key.text);
      return matched === undefined ? undefined : { matched, name: key.text };
    }
    return undefined;
  }

  /**
   * 呼び出しが解決したシグネチャの宣言で判定する（別名・分割代入を通した呼び出しも，宣言は元の API になる）
   *
   * @returns {{ matched: T; name: string } | undefined} 判定の結果
   */
  function bySignature() {
    const declaration = checker.getResolvedSignature(call)?.declaration;
    if (
      declaration === undefined ||
      ts.isJSDocSignature(declaration) ||
      declaration.name === undefined ||
      !ts.isIdentifier(declaration.name)
    ) {
      return undefined;
    }
    const name = declaration.name.text;
    const matched = match([declaration], name);
    return matched === undefined ? undefined : { matched, name };
  }

  const found = bySymbol(call.expression) ?? bySignature();
  if (found !== undefined) return found;
  // `fs.readFileSync.call(fs, ...)`・`.apply(...)` は，呼び出される関数で判定する
  const callee = unwrapExpression(call.expression);
  if (
    node.callee.type === AST_NODE_TYPES.MemberExpression &&
    node.callee.property.type === AST_NODE_TYPES.Identifier &&
    ['call', 'apply'].includes(node.callee.property.name) &&
    ts.isPropertyAccessExpression(callee)
  ) {
    return bySymbol(callee.expression);
  }
  return undefined;
}

/**
 * 括弧・型アサーション（`as`・`<T>`・`!`・`satisfies`）を外した式を返す
 *
 * 型アサーションで関数の型を書き換えると，呼び出しのシンボルもシグネチャの宣言も元の API を指さなくなるため，
 * 判定の前に外して元の式で判定する
 *
 * @param {ts.Node} expr 式
 * @returns {ts.Node} 外した後の式
 */
function unwrapExpression(expr) {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/**
 * 宣言の一覧から，設定に一致するものを探す
 *
 * @template {{ declarationFile: RegExp }} T
 * @param {T[]} entries 設定の一覧（宣言元のファイルの正規表現を持つ）
 * @param {(entry: T, name: string) => boolean} matchName API の名前が設定に一致するか
 * @returns {ApiMatcher<T>} 判定する関数
 */
export function matchByDeclarationFile(entries, matchName) {
  return (declarations, name) => {
    for (const declaration of declarations) {
      const fileName = declaration.getSourceFile().fileName;
      const entry = entries.find(
        (e) => e.declarationFile.test(fileName) && matchName(e, name)
      );
      if (entry !== undefined) return entry;
    }
    return undefined;
  };
}
