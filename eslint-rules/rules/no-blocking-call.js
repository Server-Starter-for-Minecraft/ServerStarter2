// @ts-check
import { ESLintUtils } from '@typescript-eslint/utils';
import { findCalledApi, matchByDeclarationFile } from '../utils/calledApi.js';
import { createRule } from '../utils/createRule.js';

/**
 * 処理が終わるまでメインプロセスを止める（ブロッキングする）API の呼び出しを禁止する
 *
 * 判定は呼び出し側の関数名ではなく，型チェッカーで解決した呼び出し先の宣言元で行う。
 * 宣言元が設定（`blockingModules`）に載っているモジュールの型定義であり，
 * そのモジュールが同期版の API として定めている名前（Node.js・Electron は末尾が `Sync`）を持つ場合に報告する。
 *
 * - 自作の関数の中でブロッキングする API を呼んでいれば，その呼び出し箇所で報告されるため，
 *   自作の関数の名前に関係なく（`xxxAsync` と名付けても）検出できる
 * - 呼び出し先の判定（分割代入・別名・`fs['readFileSync']`・`.call` / `.apply` を通した呼び出しを含む）は
 *   `utils/calledApi.js` を参照
 * - 例外として許可する範囲は `eslint-rules/config.js` に登録し，`utils/exceptions.js` の仕組みで適用する
 */

/**
 * @typedef {object} BlockingModule
 * @property {string} name 報告に使うモジュール名
 * @property {RegExp} declarationFile 型定義ファイルのパスに一致する正規表現
 * @property {RegExp} blockingName そのモジュールでブロッキングする API の名前に一致する正規表現
 */

export default createRule({
  name: 'no-blocking-call',
  meta: {
    type: 'problem',
    docs: {
      description: 'メインプロセスを止める同期 API の呼び出しを禁止する',
    },
    messages: {
      blocking:
        '{{module}} の同期 API「{{name}}」はメインプロセスを止めます。非同期版の API（util の Path などの async メソッド）を使ってください',
    },
    schema: [
      {
        type: 'object',
        properties: {
          blockingModules: { type: 'array' },
        },
        additionalProperties: false,
      },
    ],
  },
  defaultOptions: [
    /** @type {{ blockingModules: BlockingModule[] }} */ ({
      blockingModules: [],
    }),
  ],
  create(context, [{ blockingModules }]) {
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();
    const match = matchByDeclarationFile(blockingModules, (m, name) =>
      m.blockingName.test(name)
    );

    return {
      CallExpression(node) {
        const call = /** @type {import('typescript').CallExpression} */ (
          services.esTreeNodeToTSNodeMap.get(node)
        );
        const found = findCalledApi(checker, call, node, match);
        if (found === undefined) return;
        context.report({
          node,
          messageId: 'blocking',
          data: { module: found.matched.name, name: found.name },
        });
      },
    };
  },
});
