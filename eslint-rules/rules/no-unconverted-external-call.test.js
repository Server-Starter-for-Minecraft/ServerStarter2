import { createRuleTester } from '../utils/ruleTester.js';
import rule from './no-unconverted-external-call.js';

const ruleTester = createRuleTester();

/** テストのコード（fixtures/file.ts）で宣言した，Failable へ変換する関数 */
const CONVERTER_PRELUDE = `
import { readFile } from 'fs/promises';
import { join } from 'path';
import { z } from 'zod';
declare function safeExec<T>(f: () => T): T;
declare function safeExecAsync<T>(f: () => Promise<T>): Promise<T>;
`;
const options = [
  {
    converters: [
      { name: 'safeExec', declarationFile: /file.ts$/, async: false },
      { name: 'safeExecAsync', declarationFile: /file.ts$/, async: true },
    ],
    safeApis: [
      {
        declarationFile: /\/@types\/node\/path\.d\.ts$/,
        reason: 'パスの文字列の操作のみ',
      },
      {
        declarationFile: /\/node_modules\/zod\//,
        names: ['string'],
        reason: 'スキーマの定義のみ',
      },
    ],
  },
];
const errors = [{ messageId: 'unconverted' }];

ruleTester.run('no-unconverted-external-call', rule, {
  valid: [
    // 変換用の関数に直接渡した関数の中では呼べる
    {
      code: `${CONVERTER_PRELUDE} export const f = async () => safeExecAsync(async () => readFile('a'));`,
      options,
    },
    // （同期の safeExec に非同期の処理を渡すことは，no-unsafe-throwing-call で別に報告する）
    {
      code: `${CONVERTER_PRELUDE} export const f = () => safeExec(() => readFile('a'));`,
      options,
    },
    // 例外を投げない関数として登録したもの（宣言元のファイルのすべて・名前で指定）
    { code: `${CONVERTER_PRELUDE} export const p = join('a', 'b');`, options },
    { code: `${CONVERTER_PRELUDE} export const s = z.string();`, options },
    // 名前で登録したコンストラクタ（new による呼び出し）
    {
      code: `${CONVERTER_PRELUDE} import { Writable } from 'stream'; export const w = new Writable();`,
      options: [
        {
          ...options[0],
          safeApis: [
            {
              declarationFile: /\/@types\/node\/stream\.d\.ts$/,
              names: ['Writable'],
              reason: 'ストリームの作成のみ',
            },
          ],
        },
      ],
    },
    // 自作の関数の call / apply は対象外
    {
      code: `${CONVERTER_PRELUDE} const read = (p: string) => p; export const v = read.call(undefined, 'a');`,
      options,
    },
    // bind で引数を部分適用した関数は，宣言が標準ライブラリになるため検出しない（既知の制限）
    {
      code: `${CONVERTER_PRELUDE} export const f = async () => readFile.bind(undefined, 'a')();`,
      options,
    },
    // 呼び出し先の宣言を解決できない呼び出しは対象外（既知の制限）
    {
      code: `${CONVERTER_PRELUDE} declare const unknownModule: any; export const v = unknownModule.read();`,
      options,
    },
    // 自作の関数・TypeScript の標準ライブラリは対象外
    {
      code: `${CONVERTER_PRELUDE} const read = (p: string) => p; export const v = read('a');`,
      options,
    },
    {
      code: `${CONVERTER_PRELUDE} export const v = [1].map((x) => x);`,
      options,
    },
    // in-source テストの中は対象外
    {
      code: `${CONVERTER_PRELUDE} if (import.meta.vitest) { void readFile('a'); }`,
      options,
    },
  ],
  invalid: [
    // 変換せずに呼ぶ
    {
      code: `${CONVERTER_PRELUDE} export const f = async () => readFile('a');`,
      options,
      errors,
    },
    // 戻り値の扱いを変えても（型を付ける・未使用の変数に入れる）変換していないことは変わらない
    {
      code: `${CONVERTER_PRELUDE} export const f = () => readFile('a') as unknown;`,
      options,
      errors,
    },
    {
      code: `${CONVERTER_PRELUDE} export const f = () => { const unused = readFile('a'); };`,
      options,
      errors,
    },
    // call / apply を通した呼び出しも，呼び出される関数で判定する
    {
      code: `${CONVERTER_PRELUDE} export const f = async () => readFile.call(undefined, 'a');`,
      options,
      errors,
    },
    {
      code: `${CONVERTER_PRELUDE} export const f = async () => readFile.apply(undefined, ['a']);`,
      options,
      errors,
    },
    // 変数に入れた外部モジュールの関数の call も，呼び出される関数で判定する
    {
      code: `${CONVERTER_PRELUDE} const r = readFile; export const f = async () => r.call(undefined, 'a');`,
      options,
      errors,
    },
    // bind で this だけを束縛した関数は，元の関数の型のまま呼ばれる
    {
      code: `${CONVERTER_PRELUDE} export const f = async () => readFile.bind(undefined)('a');`,
      options,
      errors,
    },
    // 名前で登録した関数以外は対象（同じ宣言元のファイルでも）
    {
      code: `${CONVERTER_PRELUDE} export const n = z.number();`,
      options,
      errors,
    },
    // 変換用の関数に渡した関数の中で作った関数は，後で変換の外で呼ばれうる
    {
      code: `${CONVERTER_PRELUDE} export const f = async () => safeExecAsync(async () => () => readFile('a'));`,
      options,
      errors,
    },
    // Promise の executor の中など，変換用の関数に直接渡していない関数の中
    {
      code: `${CONVERTER_PRELUDE} export const f = async () => safeExecAsync(async () => new Promise((resolve) => resolve(readFile('a'))));`,
      options,
      errors,
    },
    // new による呼び出しも対象
    {
      code: `${CONVERTER_PRELUDE} import { Writable } from 'stream'; export const w = new Writable();`,
      options,
      errors,
    },
    // in-source テストの else の側は本番で実行される
    {
      code: `${CONVERTER_PRELUDE} if (import.meta.vitest) {} else { void readFile('a'); }`,
      options,
      errors,
    },
  ],
});
