// @ts-check
import { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils';
import ts from 'typescript';
import { createConverterMatcher } from '../utils/converters.js';
import { createRule } from '../utils/createRule.js';
import { reportOutsideInSourceTest } from '../utils/scope.js';

/**
 * 外部モジュール（Node.js の組み込みモジュール・npm パッケージ・Electron）の関数の呼び出しを，
 * Failable へ変換する関数（`safeExec` など）の外で行うことを禁止する
 *
 * 外部モジュールを直接扱ってよいファイル（util など）は，外部モジュールの例外（reject）を Failable へ変換して
 * 提供する最下層である。変換せずに呼ぶと，呼び出し元が「失敗しない」「Failable を返す」と扱う関数から
 * 例外が投げられ，処理が途中で中断する。
 *
 * 外部モジュールの関数かどうかは，呼び出し側の名前ではなく，型チェッカーで解決した呼び出し先の宣言が
 * `node_modules` の型定義にあるかで判定する。
 * - TypeScript の標準ライブラリ（`lib.*.d.ts`。`JSON.parse` など）は対象外とする（例外を投げるものは no-unsafe-throwing-call で扱う）
 * - 例外を投げない外部モジュールの関数（`path.join`・イベントの登録など）は，設定（`safeApis`）で除外する
 * - `safeExec` などに直接渡した関数の中での呼び出しは，例外が Failable に変換されるため許可する
 *
 * 既知の制限（検出しないもの）:
 * - 呼び出し先の宣言を解決できない呼び出し（any の値・型定義の無いモジュール）
 * - 関数を呼ばずに値として渡すこと（`paths.map(fs.stat)` など）
 * - getter・setter・`for await` による外部の非同期イテレーターの消費・タグ付きテンプレート
 * - `bind` で引数を部分適用した関数の呼び出し・`Reflect.apply` による呼び出し（宣言が標準ライブラリになる）
 *
 * 対象のファイルは eslint.config.js で指定する（現在は util のみ。MODULE_IMPORT_EXCEPTIONS で外部パッケージを
 * 直接扱っているロガー・Git の操作などは対象外）
 */

/**
 * @typedef {object} SafeExternalApi
 * @property {RegExp} declarationFile 宣言元のファイルのパスに一致する正規表現
 * @property {string[]} [names] 対象とする関数の名前（省略した場合は，宣言元のファイルのすべての関数）
 * @property {string} reason 例外を投げない理由
 */

/** @typedef {import('../utils/converters.js').ExceptionConverter} ExceptionConverter */

/** 外部モジュールの型定義のパス（TypeScript の標準ライブラリを除く） */
const EXTERNAL_DECLARATION = /\/node_modules\//;
const STANDARD_LIBRARY = /\/node_modules\/typescript\/lib\//;

export default createRule({
  name: 'no-unconverted-external-call',
  meta: {
    type: 'problem',
    docs: {
      description:
        '外部モジュールの関数を，Failable へ変換する関数（safeExec など）の外で呼ぶことを禁止する',
    },
    messages: {
      unconverted:
        '外部モジュールの「{{name}}」は例外を投げうるため，safeExec / safeExecAsync に渡して Failable に変換してください（例外を投げない関数であれば eslint-rules/config.js の SAFE_EXTERNAL_APIS に理由とともに登録してください）',
    },
    schema: [
      {
        type: 'object',
        properties: {
          converters: { type: 'array' },
          safeApis: { type: 'array' },
        },
        additionalProperties: false,
      },
    ],
  },
  defaultOptions: [
    /** @type {{ converters: ExceptionConverter[]; safeApis: SafeExternalApi[] }} */ ({
      converters: [],
      safeApis: [],
    }),
  ],
  create(context, [{ converters, safeApis }]) {
    const report = reportOutsideInSourceTest(context);
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();
    const { isInsideConverter } = createConverterMatcher(services, converters);

    /**
     * 呼び出し先の宣言（解決したシグネチャの宣言）を返す
     *
     * @param {import('@typescript-eslint/utils').TSESTree.CallExpression | import('@typescript-eslint/utils').TSESTree.NewExpression} node 呼び出し
     * @returns {ts.SignatureDeclaration | undefined} 宣言
     */
    function declarationOf(node) {
      const tsNode = services.esTreeNodeToTSNodeMap.get(node);
      const declaration = checker.getResolvedSignature(tsNode)?.declaration;
      if (declaration === undefined || ts.isJSDocSignature(declaration)) {
        return undefined;
      }
      return declaration;
    }

    /**
     * 宣言の名前を返す（名前のない宣言は呼び出し先の式から求める）
     *
     * @param {ts.SignatureDeclaration} declaration 宣言
     * @param {ts.Node} callee 呼び出し先の式
     * @returns {string} 関数の名前
     */
    function nameOf(declaration, callee) {
      if (declaration.name !== undefined && ts.isIdentifier(declaration.name)) {
        return declaration.name.text;
      }
      // コンストラクタは所属するクラスの名前とする
      if (ts.isConstructorDeclaration(declaration)) {
        return declaration.parent.name?.text ?? callee.getText();
      }
      return ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : callee.getText();
    }

    /**
     * 呼び出される関数の宣言元のファイルと名前を返す
     *
     * `f.call(...)`・`f.apply(...)` は，解決したシグネチャが標準ライブラリの call / apply になるため，
     * 呼び出される関数（`f`）の宣言で判定する（直接の呼び出しと同じ結果にするため）
     *
     * @param {import('@typescript-eslint/utils').TSESTree.CallExpression | import('@typescript-eslint/utils').TSESTree.NewExpression} node 呼び出し
     * @returns {{ file: string; name: string } | undefined} 宣言元のファイルと関数の名前（解決できない場合は undefined）
     */
    function callTarget(node) {
      const declaration = declarationOf(node);
      if (declaration === undefined) return undefined;
      const file = declaration.getSourceFile().fileName;
      const tsCallee = services.esTreeNodeToTSNodeMap.get(node.callee);
      const name = nameOf(declaration, tsCallee);
      // 標準ライブラリの Function の call / apply の場合のみ，呼び出される関数の型から宣言を求める
      // （名前が call / apply の外部モジュールのメソッドは，そのまま判定する。変数に入れた関数も型で解決できる）
      if (
        STANDARD_LIBRARY.test(file) &&
        ['call', 'apply'].includes(name) &&
        node.callee.type === AST_NODE_TYPES.MemberExpression
      ) {
        const tsObject = services.esTreeNodeToTSNodeMap.get(node.callee.object);
        const target = checker
          .getTypeAtLocation(tsObject)
          .getCallSignatures()[0]?.declaration;
        if (target !== undefined && !ts.isJSDocSignature(target)) {
          return {
            file: target.getSourceFile().fileName,
            name: nameOf(target, tsObject),
          };
        }
      }
      return { file, name };
    }

    /**
     * 呼び出しを検査する
     *
     * @param {import('@typescript-eslint/utils').TSESTree.CallExpression | import('@typescript-eslint/utils').TSESTree.NewExpression} node 呼び出し
     */
    function check(node) {
      const target = callTarget(node);
      if (target === undefined) return;
      const { file, name } = target;
      if (!EXTERNAL_DECLARATION.test(file) || STANDARD_LIBRARY.test(file)) {
        return;
      }
      const safe = safeApis.some(
        (api) =>
          api.declarationFile.test(file) &&
          (api.names === undefined || api.names.includes(name))
      );
      if (safe) return;
      if (isInsideConverter(node)) return;
      report({ node, messageId: 'unconverted', data: { name } });
    }

    return {
      CallExpression: check,
      NewExpression: check,
    };
  },
});
