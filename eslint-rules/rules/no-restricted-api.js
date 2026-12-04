// @ts-check
import { ESLintUtils } from '@typescript-eslint/utils';
import { findCalledApi, matchByDeclarationFile } from '../utils/calledApi.js';
import { createRule } from '../utils/createRule.js';

/**
 * 設定した API（宣言元のファイルと名前で指定する）の呼び出しを禁止する
 *
 * 判定は呼び出し側の名前ではなく，型チェッカーで解決した呼び出し先の宣言元で行う
 * （同じ名前の自作の関数は対象にならず，別名・分割代入を通した呼び出しは検出する。`utils/calledApi.js` を参照）。
 * 対象の API と，代わりに使うべき方法の説明は `eslint-rules/config.js` に登録する
 */

/**
 * @typedef {object} RestrictedApi
 * @property {RegExp} declarationFile 型定義ファイルのパスに一致する正規表現
 * @property {RegExp} name 禁止する API の名前に一致する正規表現
 * @property {string} message 報告するメッセージ（禁止する理由と代わりの方法）
 */

export default createRule({
  name: 'no-restricted-api',
  meta: {
    type: 'problem',
    docs: {
      description: '設定した API の呼び出しを，宣言元で判定して禁止する',
    },
    messages: {
      restricted: '{{name}}: {{message}}',
    },
    schema: [
      {
        type: 'object',
        properties: {
          apis: { type: 'array' },
        },
        additionalProperties: false,
      },
    ],
  },
  defaultOptions: [/** @type {{ apis: RestrictedApi[] }} */ ({ apis: [] })],
  create(context, [{ apis }]) {
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();
    const match = matchByDeclarationFile(apis, (api, name) =>
      api.name.test(name)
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
          messageId: 'restricted',
          data: { name: found.name, message: found.matched.message },
        });
      },
    };
  },
});
