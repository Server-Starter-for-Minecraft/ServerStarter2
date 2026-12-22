// @ts-check
/**
 * lint の設定値（対象のファイル・例外の許可リストなど）を集約する
 *
 * 層の追加や例外を投げる API の追加などは，原則としてこのファイルへの追記だけで済むようにする。
 * このファイルの変更は lint の例外の追加にあたるため，CI で検出してメンテナーのレビューを必須にしている
 * （`.github/workflows/linter.yml`・`.github/CODEOWNERS` を参照）
 */

/** @typedef {import('./utils/exceptions.js').ScopedException} ScopedException */

/** バックエンド（Electron のメインプロセス）のファイル */
export const BACKEND_FILES = ['src-electron/**/*.ts'];

/** ビルド・開発用のスクリプト */
export const SCRIPT_FILES = ['scripts/**/*.ts'];

/** フロントエンドのファイル */
export const FRONTEND_FILES = ['src/**/*.ts', 'src/**/*.vue'];

/** バックエンドとフロントエンドの両方から使う処理（`src-public/`） */
export const SHARED_FILES = ['src-public/**/*.ts'];

/**
 * バックエンドの循環 import の検査（`import-x/no-cycle`）の設定
 *
 * 循環した各モジュールは，初期化の順序によって未初期化の値を参照しうる。
 * さらに循環の中でトップレベルの await を使うと，バンドルしたメインプロセスで初期化が互いを待ち合って止まる
 * （テストはネイティブの ES Module として動くため起きず，テストでは検出できない）。
 * - 型のみの import（`import type`）は実行時に読み込まないため，ルールの既定の動作で対象外となる
 * - 外部パッケージの中の循環はこのリポジトリで直せないため対象外とする
 * - 動的な import（`import()`）を含む循環も報告する（読み込みを遅らせても，実行時にはモジュールが相互に依存するため）。
 *   循環は，依存の少ないモジュールへの切り出し（util/network/ipFormat・util/binary/decode・source/world/registry など）で解消する
 */
export const IMPORT_CYCLE_OPTIONS = {
  ignoreExternal: true,
};

/**
 * 型アサーション（`as`）を使ってよい関数（`@typescript-eslint/consistent-type-assertions` の例外）
 *
 * 値を検証せずに型を付けることになるため，型を作る汎用処理（ジェネリクス・ブランド型の生成）に限る。
 * 外部の入力（JSON・HTTP の応答・例外など）を扱う処理は，zod の safeParse や型ガードで検証すること。
 * 追加する場合は，型アサーションが必要な理由を `reason` に必ず書く
 *
 * @type {ScopedException[]}
 */
export const TYPE_ASSERTION_EXCEPTIONS = [
  {
    file: 'src-public/scripts/brand.ts',
    functions: ['asBrand'],
    reason: '形式に制約のない文字列にブランド型を付ける',
  },
  {
    file: 'src-electron/util/random/uuid.ts',
    functions: ['genUUIDOf'],
    reason: '生成した UUID にブランド型を付ける',
  },
  {
    file: 'src-public/scripts/uuid.ts',
    functions: ['genUUID', 'formatUUID'],
    reason: '生成・整形した UUID にブランド型を付ける',
  },
  {
    file: 'src-electron/util/timestamp.ts',
    functions: ['toTimestamp'],
    reason: '日時にブランド型（Timestamp）を付ける',
  },
  {
    file: 'src-electron/util/error/construct.ts',
    functions: ['getErrorMessageConstructor'],
    reason: 'エラーの種類の定義から ErrorMessage を組み立てる',
  },
  {
    file: 'src-electron/util/error/failable.ts',
    functions: ['failabilify'],
    reason: '関数の戻り値の型から Failable の型を組み立てる',
  },
  {
    file: 'src-electron/util/versioning/versionedSchema.ts',
    functions: ['safeParse'],
    reason:
      '旧スキーマからの変換に失敗した結果（検証前のエラー）を，最新のスキーマの結果の型に合わせる',
  },
  {
    file: 'src-electron/util/deepcopy.ts',
    functions: ['deepcopy'],
    reason: '任意の型の値を複製し，元の型として返す',
  },
  {
    file: 'src-public/scripts/deepcopy.ts',
    functions: ['deepcopy'],
    reason: '任意の型の値を複製し，元の型として返す',
  },
  {
    file: 'src-electron/util/obj/obj.ts',
    functions: ['toEntries', 'fromEntries'],
    reason: 'オブジェクトのキー・値の一覧を，元のオブジェクトの型で返す',
  },
  {
    file: 'src-public/scripts/obj/obj.ts',
    functions: ['toEntries', 'fromEntries', 'keys', 'values'],
    reason: 'オブジェクトのキー・値の一覧を，元のオブジェクトの型で返す',
  },
  {
    file: 'src-electron/util/object/groupBy.ts',
    functions: ['groupBy'],
    reason: '空のオブジェクトから，キーごとに分けた結果の型を組み立てる',
  },
  {
    file: 'src-electron/util/helper/infinitMap.ts',
    functions: [
      'primitiveKeyStrongValue',
      'primitiveKeyWeakValue',
      'primitiveKeyPrimitiveValue',
    ],
    reason: '空のオブジェクトから，任意のキーで値を返す型を組み立てる',
  },
  {
    file: 'src-electron/util/awaitOnce.ts',
    functions: ['get'],
    reason:
      '一度だけ取得した値を，取得前の型（undefined を含まない型）として返す',
  },
  {
    file: 'src-electron/util/promise/promiseDecorator.ts',
    functions: ['decoratePromise'],
    reason: 'Promise にメソッドを付け足した型を組み立てる',
  },
  {
    file: 'src-electron/source/world/handler.ts',
    functions: ['spool'],
    reason:
      'ワールドの操作を直列に実行する基盤で，処理ごとに異なる結果の型（unknown として持つ）を呼び出し元の型に戻す（同じチャンネルで上書きした処理は同じ型の結果を返す前提）',
  },
  {
    file: 'src-electron/source/world/world.ts',
    functions: ['getWorldAbbr'],
    reason:
      '既存のフォルダの名前をワールド名として扱う（形式に合わない名前のフォルダもワールドとして読み込むため，検証せずにブランド型を付ける）',
  },
  {
    file: 'src-electron/logger/logger.ts',
    functions: ['createLoggerHierarchy'],
    reason:
      '子のカテゴリのロガーは Proxy で参照したときに作るため，呼び出せる関数に子のロガーを持つ型を付ける',
  },
  {
    file: 'src/stores/placeholders.ts',
    topLevel: true,
    functions: ['unloadedStaticResource', 'unloadedSystemSettings'],
    reason:
      'Store の状態の，値が決まる前の仮の値（選択していないことを表す空の ID・起動時に読み込むまでの空の値）を，型の上では有効な値として扱う',
  },
  {
    file: 'src/init.ts',
    functions: ['loadVersions'],
    reason:
      'サーバーの種類ごとに型が変わるバージョンの一覧を，種類をキーとして保存する（種類の型引数で引いた型へ代入できない）',
  },
  {
    file: 'src/stores/WorldRequestStore.ts',
    functions: ['request'],
    reason:
      '要求の種類（型引数）ごとに型が決まる要求を，種類によらない回答待ちの要求の一覧に保存する（型引数で絞り込めない）',
  },
  {
    file: 'src/i18n/utils/tFunc.ts',
    functions: ['tError'],
    reason:
      'エラーのキーから作る翻訳のキーを，翻訳の定義（MessageSchema）のキーの型として扱う（キーの文字列から翻訳のキーの型を導けない）',
  },
  {
    file: 'src/components/util/base/ssSelect.vue',
    functions: ['otherAsModel'],
    reason:
      '「その他」の選択肢は，モデルが文字列の場合にのみ表示するため，「その他」を表す文字列をモデルの型として扱う（ジェネリクスの型を文字列に絞り込めない）',
  },
  {
    file: 'src-electron/api/boundary.ts',
    functions: ['fromIPC'],
    reason:
      'IPC で受け取った値（型情報が失われる）と IPC へ処理を転送する関数を，API の型定義の型として扱う境界（送り手は同じアプリで API の型定義に従う）',
  },
  {
    file: 'src-electron/core/api.ts',
    topLevel: true,
    reason:
      'IPC の接続（setBackAPI）で中身を設定する API を，接続前は空のオブジェクトとして持つ（未接続の既定値を作ると API の一覧が重複する）',
  },
];

/**
 * E2E テストのファイル（ビルドしたアプリを Playwright で操作する。`e2e/README.md` を参照）
 *
 * アプリと同じプロセスでは動かず，アプリの内部の処理に依存しないよう，アプリのソースは import しない
 * （`eslint.config.js` の層構造の制限を参照）
 */
export const E2E_FILES = ['e2e/**/*.ts'];

/**
 * E2E テストから import できないファイル（アプリのソース）
 *
 * 画面から呼ぶ API（`src-electron/api`）とデータの定義（`src-electron/schema`）だけは，
 * 型として import できる（値の import は E2E_TYPE_ONLY_IMPORTS で禁止する）。
 * サーバーの種類の一覧などを型で結び付け，アプリへの追加に E2E が追従しているかを型チェックで確かめるために使う
 */
export const E2E_FORBIDDEN_IMPORTS = [
  'src/**/*',
  'src-public/**/*',
  'src-electron/!(api|schema)/**/*',
  'src-electron/*.ts',
  'scripts/**/*',
];

/** E2E テストから型としてのみ import できるファイルのパターン（`@typescript-eslint/no-restricted-imports` の patterns の group） */
export const E2E_TYPE_ONLY_IMPORTS = [
  '**/src-electron/api/**',
  '**/src-electron/schema/**',
];

/**
 * E2E テストで使ってはいけない API（`serverstarter/no-restricted-api` で使う）
 *
 * 呼び出し先の宣言元（型定義ファイル）と名前で判定する
 *
 * @type {import('./rules/no-restricted-api.js').RestrictedApi[]}
 */
export const E2E_RESTRICTED_APIS = [
  {
    declarationFile: /\/playwright-core\/types\/types\.d\.ts$/,
    name: /^waitForTimeout$/,
    message:
      '固定時間の待機は，環境によって不安定なテストや無駄に遅いテストの原因になります。expect の自動待機や expect.poll で状態を待ってください',
  },
];

/**
 * フロントエンドで呼び出しを禁止する API（`serverstarter/no-restricted-api`）
 *
 * 呼び出し先の宣言元（型定義ファイル）と名前で判定する
 *
 * @type {import('./rules/no-restricted-api.js').RestrictedApi[]}
 */
export const FRONTEND_RESTRICTED_APIS = [
  {
    // getCssVar は呼んだ時点の値を返すだけで Vue の再描画の対象にならないため，
    // ダークモード・色覚サポートを切り替えても色が変わらない（#164）
    declarationFile: /\/quasar\/dist\/types\/utils\.d\.ts$/,
    name: /^getCssVar$/,
    message:
      'テーマの切り替えに追従しません。CSS では var(--q-primary) を，色の値が必要な場合は useThemeColors（src/components/util/themeColors.ts）を使ってください',
  },
  {
    // colors.getPaletteColor も CSS の変数をその時点で読むだけのため，同じ理由で禁止する
    declarationFile: /\/quasar\/dist\/types\/utils\/colors\.d\.ts$/,
    name: /^getPaletteColor$/,
    message:
      'テーマの切り替えに追従しません。CSS では var(--q-primary) を，色の値が必要な場合は useThemeColors（src/components/util/themeColors.ts）を使ってください',
  },
];

/**
 * フロントエンドで色の値（`#RRGGBB`・`rgb()` など）を書いてよいファイル
 *
 * テーマの色は src/color/colors.ts でだけ定義し，各所では `var(--q-primary)` や `color="primary"` などの名前で参照する。
 * 色の値を各所に書くと，テーマ（ダークモード・色覚サポート）の切り替えに追従せず，同じ色の定義が散らばる（#164）
 * （lint で検査できるのはスクリプトとテンプレートのみで，`<style>` の中は対象外）
 */
export const COLOR_DEFINITION_FILES = [
  // テーマの色の定義
  'src/color/colors.ts',
  // 画像（SVG）の中の色は，画像の一部として持つ
  'src/assets/**',
  // コンソールの ANSI の色は，端末の配色の仕様に合わせた値の表
  'src/logic/console/ansi.ts',
];

/** 色の値（`#RGB`・`#RGBA`・`#RRGGBB`・`#RRGGBBAA`・`rgb()`・`rgba()`・`hsl()`・`hsla()`）に一致する，選択子の属性の条件に使う正規表現 */
const COLOR_VALUE_PATTERN =
  '/#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\\b|(?:rgb|hsl)a?\\(/';

/**
 * 色の値を書いたスクリプトの文字列・テンプレート文字列に一致する選択子（no-restricted-syntax の selector）
 *
 * 色の値と同じ形の文字列（`'#add'` など）も区別できないため対象になる
 */
export const COLOR_LITERAL_SELECTOR = `Literal[value=${COLOR_VALUE_PATTERN}], TemplateElement[value.raw=${COLOR_VALUE_PATTERN}]`;

/**
 * 色の値を書いた Vue のテンプレートの静的な属性値（`style="color: #fff"` など）に一致する選択子（vue/no-restricted-syntax の selector）
 *
 * `href`（`<a>`）・`to`（`<router-link>` など）の値は色ではなくページ内のリンク先（`#feed` など）のため対象外とする
 */
export const COLOR_ATTRIBUTE_SELECTOR = `VAttribute:not([directive=false][key.name=/^(?:href|to)$/]) > VLiteral[value=${COLOR_VALUE_PATTERN}]`;

/** テストのファイル（テスト専用の補助ファイルを含む） */
export const TEST_FILES = [
  '**/*.test.ts',
  '**/*.fixtures.ts',
  'test/**/*.ts',
  '__mocks__/**/*.ts',
];

/**
 * メインプロセスを止める（ブロッキングする）API を持つモジュール（`serverstarter/no-blocking-call` で使う）
 *
 * 呼び出し先の宣言元（型定義ファイル）と，そのモジュールが同期版の API として定めている名前の規則で判定する。
 * Node.js・fs-extra・Electron は，同期版の API の名前の末尾を `Sync` としている
 * （型定義ファイルのパスは，TypeScript が OS によらず `/` 区切りに正規化する）
 *
 * @type {import('./rules/no-blocking-call.js').BlockingModule[]}
 */
export const BLOCKING_MODULES = [
  {
    name: 'Node.js',
    declarationFile: /\/@types\/node\/(fs|child_process|zlib|crypto)\.d\.ts$/,
    blockingName: /Sync$/,
  },
  {
    name: 'fs-extra',
    declarationFile: /\/@types\/fs-extra\//,
    blockingName: /Sync$/,
  },
  {
    name: 'Electron',
    declarationFile: /\/electron\/electron\.d\.ts$/,
    blockingName: /Sync$/,
  },
];

/**
 * メインプロセスを止める同期 API を使ってよい範囲（`serverstarter/no-blocking-call` の例外）
 *
 * 画面の表示前に一度だけ実行する処理など，操作を止めないことが明らかな場合に限る。
 * 関数単位を原則とし，関数の外（モジュールの読み込み時）で使う必要がある場合のみ `topLevel` で許可する。
 * 追加する場合は，同期 API が必要な理由を `reason` に必ず書く
 *
 * @type {ScopedException[]}
 */
export const BLOCKING_CALL_EXCEPTIONS = [
  {
    file: 'src-electron/util/os/os.ts',
    functions: ['readOsRelease'],
    reason:
      '起動時に一度だけ，Linux のディストリビューションを判定して定数（osPlatform）を決める（画面の表示前で操作を止めない）',
  },
  {
    file: 'src-electron/logger/logger.ts',
    topLevel: true,
    reason:
      '起動時に一度だけ，log4js が latest.log を上書きする前に，モジュールの読み込み時に同期で退避する必要がある（画面の表示前で操作を止めない）',
  },
];

/**
 * 宣言元のファイル（リポジトリのルートからのパス）の一覧から，型定義の宣言元のパスに一致する正規表現を作る
 *
 * @param {string[]} files 宣言元のファイルの一覧
 * @returns {RegExp} 宣言元のファイルのパスに一致する正規表現
 */
function declarationFilePattern(files) {
  const escaped = files.map((f) => f.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`/(${escaped.join('|')})$`);
}

/**
 * 例外を Failable へ変換する関数の定義
 *
 * @typedef {object} ExceptionConverterDefinition
 * @property {string} name 関数の名前
 * @property {string[]} files 関数を定義しているファイル（リポジトリのルートからのパス）
 * @property {boolean} async 非同期の関数（Promise の reject）を Failable に変換できるか
 * @property {string} [reason] 実装で例外を扱う理由（省略時は「例外を Failable へ変換する最下層の関数」）
 */

/**
 * 例外を Failable へ変換する関数（`serverstarter/no-exception`・`no-unsafe-throwing-call`・`no-unconverted-external-call` で使う）
 *
 * 例外を投げる・捕まえる処理は，原則としてこの一覧の関数の中だけで行う。
 * 外部ライブラリなどの例外は，ここにある `safeExec` / `safeExecAsync` に渡して Failable に変換する。
 * 関数名だけで判定すると同名の自作の関数でも許可されてしまうため，宣言元のファイルでも判定する。
 * `async: false` の関数（同期の try/catch）に非同期の関数を渡すと，reject は変換されないため報告する。
 * これらの関数の実装は，例外を扱ってよい関数（EXCEPTION_ALLOWED_FUNCTIONS）に自動で含める
 *
 * @type {ExceptionConverterDefinition[]}
 */
const EXCEPTION_CONVERTER_DEFINITIONS = [
  {
    name: 'safeExec',
    files: ['src-electron/util/error/failable.ts', 'src/error/error.ts'],
    async: false,
  },
  {
    name: 'safeExecAsync',
    files: ['src-electron/util/error/failable.ts', 'src/error/error.ts'],
    async: true,
  },
  {
    name: 'failabilify',
    files: ['src-electron/util/error/failable.ts'],
    async: true,
  },
  {
    name: 'retryOnBusy',
    files: ['src-electron/util/binary/path.ts'],
    async: true,
    reason:
      '一時的なファイルロックかどうかを例外のエラーコードで判定して再試行するため（safeExecAsync ではエラーコードが失われる）',
  },
  {
    name: 'safeRequest',
    files: ['src-electron/util/binary/bytesData.ts'],
    async: true,
    reason:
      '通信の失敗の理由（接続の拒否・切断など）は fetch の例外の cause にのみ入るため（safeExecAsync では cause が失われる）',
  },
];

/**
 * 例外を Failable へ変換する関数（`serverstarter/no-unsafe-throwing-call` の設定の形式）
 *
 * @type {import('./rules/no-unsafe-throwing-call.js').ExceptionConverter[]}
 */
export const EXCEPTION_CONVERTERS = EXCEPTION_CONVERTER_DEFINITIONS.map(
  ({ name, files, async }) => ({
    name,
    declarationFile: declarationFilePattern(files),
    async,
  })
);

/**
 * 例外を扱ってよい関数（`serverstarter/no-exception` の例外）
 *
 * 例外を Failable へ変換する関数（EXCEPTION_CONVERTER_DEFINITIONS）の実装を含む。
 * 追加する場合は，safeExec / safeExecAsync を使えない理由を `reason` に必ず書く
 *
 * @type {ScopedException[]}
 */
export const EXCEPTION_ALLOWED_FUNCTIONS = [
  ...[
    ...new Set(EXCEPTION_CONVERTER_DEFINITIONS.flatMap(({ files }) => files)),
  ].map((file) => {
    const definitions = EXCEPTION_CONVERTER_DEFINITIONS.filter(({ files }) =>
      files.includes(file)
    );
    return {
      file,
      functions: definitions.map(({ name }) => name),
      reason: [
        ...new Set(
          definitions.map(
            ({ reason }) => reason ?? '例外を Failable へ変換する最下層の関数'
          )
        ),
      ].join('。'),
    };
  }),
  {
    file: 'src-public/scripts/promise/runDetached.ts',
    functions: ['runDetached'],
    reason:
      '完了を待たない Promise の失敗を onError に渡す最下層の関数（待たれない Promise は safeExecAsync で待てないため，Promise の失敗を直接受け取る）',
  },
  {
    file: 'src-electron/ipc/util.ts',
    functions: ['ipcHandle'],
    reason:
      'API の戻り値の型が Failable でないものもあるため，予期しない例外はログに残したうえで reject としてフロントエンドへ伝える（API を Failable に揃える件は Issue で検討する）',
  },
  {
    file: 'src-electron/electron-preload.ts',
    functions: ['listener'],
    reason:
      'プリロードは util を読み込まずに最小限の依存で動かすため，フロントエンドの処理の失敗（reject）を直接受け取ってバックエンドへ返す',
  },
  {
    file: 'src-electron/util/promise/spool.ts',
    functions: ['spool'],
    reason:
      'Promise を直列に実行する基盤であり，各処理の結果・失敗（reject）をそのまま呼び出し元へ伝える',
  },
  {
    file: 'src-electron/source/world/handler.ts',
    functions: ['start'],
    reason:
      'ワールドの操作を直列に実行する基盤（PromiseSpooler）であり，各処理の失敗をそのまま呼び出し元へ伝える',
  },
  {
    file: 'src-electron/source/server/setup/ngrok.ts',
    functions: ['runNgrok'],
    reason:
      'Ngrok の失敗の種類（予約されていないアドレスなど）を例外のエラーコードで判定するため（safeExecAsync ではエラーコードが失われる）',
  },
  {
    file: 'src-electron/util/os/os.ts',
    functions: ['getOsPlatform'],
    reason:
      '起動時に一度だけ実行し，対応していない OS では処理を続行できないため，例外で起動を中止する',
  },
  {
    file: 'src-electron/util/versioning/versionedSchema.ts',
    functions: ['parse'],
    reason:
      'zod の parse と同じく失敗時に例外を投げる版（本番のコードでは THROWING_APIS により safeParse の利用を強制する）',
  },
];

/**
 * 例外を投げる API（`serverstarter/no-unsafe-throwing-call` で使う）
 *
 * 宣言元のファイル・所属する型・名前で特定する（呼び出し側の名前では判定しない）
 *
 * @type {import('./rules/no-unsafe-throwing-call.js').ThrowingApi[]}
 */
export const THROWING_APIS = [
  {
    name: 'parse',
    owner: 'JSON',
    kind: 'call',
    declarationFile: /\/typescript\/lib\/lib\.[\w.]+\.d\.ts$/,
    alternative:
      'BytesData#json(スキーマ) を使うか，safeExec(() => JSON.parse(...)) で Failable に変換してください',
  },
  {
    name: 'parse',
    kind: 'call',
    declarationFile: /\/zod\//,
    alternative: 'safeParse を使い，失敗した場合はエラーを返してください',
  },
  {
    name: 'parseAsync',
    kind: 'call',
    declarationFile: /\/zod\//,
    alternative: 'safeParseAsync を使い，失敗した場合はエラーを返してください',
  },
  {
    name: 'parse',
    owner: 'VersionedSchema',
    kind: 'call',
    declarationFile: /\/src-electron\/util\/versioning\/versionedSchema\.ts$/,
    alternative: 'safeParse を使い，失敗した場合はエラーを返してください',
  },
  {
    name: 'URL',
    kind: 'new',
    declarationFile:
      /(\/typescript\/lib\/lib\.[\w.]+\.d\.ts|\/@types\/node\/url\.d\.ts)$/,
    alternative: 'safeExec(() => new URL(...)) で Failable に変換してください',
  },
  {
    name: 'decodeURIComponent',
    kind: 'call',
    declarationFile: /\/typescript\/lib\/lib\.[\w.]+\.d\.ts$/,
    alternative:
      'safeExec(() => decodeURIComponent(...)) で Failable に変換してください',
  },
  {
    name: 'decodeURI',
    kind: 'call',
    declarationFile: /\/typescript\/lib\/lib\.[\w.]+\.d\.ts$/,
    alternative:
      'safeExec(() => decodeURI(...)) で Failable に変換してください',
  },
];

/**
 * 例外を投げる API を Failable へ変換せずに呼んでよい範囲（`serverstarter/no-unsafe-throwing-call` の例外）
 *
 * 入力が固定で，実行のたびに結果が変わらない（失敗した場合は起動時・テストで直ちに分かる）呼び出しに限る。
 * 追加する場合は，失敗しない理由を `reason` に必ず書く
 *
 * @type {ScopedException[]}
 */
export const THROWING_CALL_EXCEPTIONS = [
  {
    file: 'src-electron/schema/static.ts',
    topLevel: true,
    reason:
      'スキーマの既定値から定数を作るために parse を使う（入力が固定のため失敗しない）',
  },
  {
    file: 'src-electron/schema/system.ts',
    topLevel: true,
    reason:
      'スキーマの既定値から定数を作るために parse を使う（入力が固定のため失敗しない）',
  },
  {
    file: 'scripts/electronNode.ts',
    topLevel: true,
    functions: ['runWithElectronNode'],
    reason:
      'ビルド用の CLI のランチャーは，自身のファイルの位置（import.meta.url）から作る固定の URL のみを扱う（失敗しない）',
  },
];

/**
 * 例外を投げない外部モジュールの関数（`serverstarter/no-unconverted-external-call` の除外）
 *
 * util など外部モジュールを直接扱うファイルでは，外部モジュール（`node_modules` に型定義があるもの）の関数を
 * safeExec / safeExecAsync の外で呼ぶことを禁止している。その対象から，例外を投げない関数を除く。
 * 宣言元のファイル（型定義）と関数の名前で指定する（`names` を省略した場合は宣言元のファイルのすべての関数）。
 * 失敗を例外ではなくイベント・コールバック・戻り値で通知する関数も含める。
 * 追加する場合は，例外を投げない理由を `reason` に必ず書く
 *
 * @type {import('./rules/no-unconverted-external-call.js').SafeExternalApi[]}
 */
export const SAFE_EXTERNAL_APIS = [
  {
    declarationFile: /\/node_modules\/zod\//,
    reason:
      'スキーマの定義は例外を投げない（例外を投げる parse は THROWING_APIS で safeParse の利用を強制している）',
  },
  {
    declarationFile: /\/node_modules\/dayjs\//,
    reason:
      '日時の生成・計算・整形は例外を投げない（不正な日時は Invalid Date になる）',
  },
  {
    declarationFile: /\/@types\/node\/path\.d\.ts$/,
    reason: 'パスの文字列の操作のみで，ファイルにはアクセスしない',
  },
  {
    declarationFile: /\/@types\/node\/buffer(\.buffer)?\.d\.ts$/,
    names: ['toString'],
    reason:
      'バイト列を文字列に変換するのみ（Buffer.from・Buffer.concat は範囲外の offset・length で例外を投げるため対象外）',
  },
  {
    declarationFile:
      /\/@types\/node\/(events|stream|net|child_process)\.d\.ts$/,
    names: ['on', 'once', 'setEncoding', 'unref'],
    reason: 'イベントの登録・設定の変更のみで，例外を投げない',
  },
  {
    declarationFile: /\/@types\/node\/(stream|net)\.d\.ts$/,
    names: ['pipe', 'write', 'callback', 'close', 'Writable'],
    reason:
      'ストリームの操作で，失敗は error イベントで通知される（呼び出し側で error のリスナーを登録すること。pipe はパイプ元のエラーを伝えないため，パイプ元にも登録する）',
  },
  {
    declarationFile: /\/node_modules\/minipass\//,
    names: ['pipe', 'on'],
    reason:
      'tar のストリームの操作で，失敗は error イベントで通知される（呼び出し側で error のリスナーを登録すること）',
  },
  {
    declarationFile: /\/@types\/node\/net\.d\.ts$/,
    names: ['createServer'],
    reason: 'サーバーの作成のみで，待ち受けの失敗は error イベントで通知される',
  },
  {
    declarationFile: /\/@types\/node\/timers\.d\.ts$/,
    names: ['setTimeout'],
    reason: 'タイマーの登録は例外を投げない',
  },
  {
    declarationFile: /\/@types\/node\/util\.d\.ts$/,
    names: ['promisify'],
    reason: '関数を Promise を返す形に包むのみ',
  },
  {
    declarationFile: /\/@types\/node\/fs\.d\.ts$/,
    names: ['isDirectory'],
    reason: '取得済みのファイルの情報（Stats）の判定のみ',
  },
  {
    declarationFile: /\/@types\/fs-extra\//,
    names: ['pathExists'],
    reason: '存在の確認は失敗しても false を返し，例外を投げない',
  },
];

/**
 * 外部モジュールの関数を Failable へ変換せずに呼んでよい範囲（`serverstarter/no-unconverted-external-call` の例外）
 *
 * 入力が固定であるなど実行時に例外を投げないことが明らかな呼び出し，別の経路で Failable に変換される呼び出し，
 * 失敗した場合に起動を中止すべき呼び出しに限る。
 * 追加する場合は，変換しなくてよい理由を `reason` に必ず書く
 *
 * @type {ScopedException[]}
 */
export const UNCONVERTED_EXTERNAL_CALL_EXCEPTIONS = [
  {
    file: 'src-electron/util/electron/runtime.ts',
    functions: ['loadElectron'],
    reason:
      '起動時に一度だけ Electron の API を読み込む。Electron のメインプロセスで読み込めない場合はアプリが動作できないため，例外で起動を中止する',
  },
  {
    file: 'src-electron/util/binary/archive/zipFile.ts',
    functions: ['decodeFileName'],
    reason:
      'JSZip が loadAsync の中で呼ぶコールバックのため，ここで投げた例外は loadAsync の reject となり，外側の safeExecAsync で Failable に変換される。ただし no-unconverted-external-call は safeExec などに直接渡した関数の中しか変換済みと判定できず，このようなコールバックを経由した変換を追えないため，例外として登録している',
  },
];

/**
 * エラーの判定関数（`serverstarter/no-silent-error`・`serverstarter/no-boolean-success-assertion` で使う）
 *
 * @type {import('./utils/errorGuard.js').ErrorGuard[]}
 */
export const ERROR_GUARDS = [
  {
    name: 'isError',
    kind: 'error',
    declarationFile:
      /\/(src-electron\/util\/error\/error|src-public\/scripts\/error)\.ts$/,
  },
  {
    name: 'isValid',
    kind: 'valid',
    declarationFile:
      /\/(src-electron\/util\/error\/error|src-public\/scripts\/error)\.ts$/,
  },
];

/**
 * エラーの判定の手書き（`x.type === 'error'`）を許可する関数（`serverstarter/no-restricted-syntax` の例外）
 *
 * no-restricted-syntax の例外は選択子（selector）ごとに分けられないため，この関数の中では
 * RESTRICTED_SYNTAX のすべての制限が外れる（判定の実装だけの短い関数に限る）
 *
 * @type {ScopedException[]}
 */
export const ERROR_GUARD_IMPLEMENTATIONS = [
  {
    file: 'src-electron/util/error/error.ts',
    functions: ['isError'],
    reason: 'エラーの判定（isError）そのものの実装',
  },
  {
    file: 'src-public/scripts/error.ts',
    functions: ['isError'],
    reason: 'エラーの判定（isError）そのものの実装',
  },
];

/**
 * util を使わずに扱うことを禁止する Node.js の組み込みモジュールと，代わりに使う util
 * （`no-restricted-imports` で使う。util 以外の src-electron と scripts が対象）
 */
export const RESTRICTED_BUILTIN_MODULES = [
  {
    name: 'fs',
    message: 'util の Path（src-electron/util/binary/path）を使ってください',
  },
  {
    name: 'fs/promises',
    message: 'util の Path（src-electron/util/binary/path）を使ってください',
  },
  {
    name: 'fs-extra',
    message: 'util の Path（src-electron/util/binary/path）を使ってください',
  },
  {
    name: 'path',
    message: 'util の Path（src-electron/util/binary/path）を使ってください',
  },
  {
    name: 'child_process',
    message:
      'util の execProcess / interactiveProcess（src-electron/util/binary/subprocess）を使ってください',
  },
  {
    name: 'crypto',
    message:
      'util の乱数（src-electron/util/random）・ハッシュ（BytesData）を使ってください',
  },
  {
    name: 'os',
    message: 'util の osPlatform（src-electron/util/os/os）を使ってください',
  },
].flatMap((m) => [m, { ...m, name: `node:${m.name}` }]);

/**
 * 組み込みモジュールの動的な import（`import('fs')`）に一致する選択子（no-restricted-syntax の selector）を作る
 *
 * in-source テスト（`if (import.meta.vitest) { ... }` の条件を満たした側）の中は，
 * テストのファイルと同じく外部の境界を用意するために直接扱えるよう対象外とする（else の側は対象とする）
 *
 * @param {{ name: string }[]} modules 禁止するモジュール（`node:` を付けた名前は，付けない名前から作るため無視する）
 * @returns {string} 選択子
 */
export function restrictedDynamicImportSelector(modules) {
  // 一覧が空の場合は何にも一致しない選択子にならないため，設定の誤りとして止める
  if (modules.length === 0) {
    throw new Error('禁止するモジュールを 1 つ以上指定してください');
  }
  const names = modules
    .filter(({ name }) => !name.startsWith('node:'))
    .map(({ name }) => name.replace(/[.+?^${}()|[\]\\/]/g, '\\$&'));
  const inSourceTest =
    "IfStatement[test.object.type='MetaProperty'][test.property.name='vitest'] > .consequent";
  return `ImportExpression:not(${inSourceTest} *)[source.value=/^(node:)?(${names.join('|')})$/]`;
}

/**
 * 失敗しうる値を受け取り，エラーを処理する関数（`serverstarter/no-ignored-failable` で使う）
 *
 * これらの関数の戻り値（成功した場合の値）は，捨ててもエラーの見落としにならない
 *
 * @type {{ name: string; declarationFile: RegExp }[]}
 */
export const FAILABLE_HANDLERS = [
  { name: 'checkError', declarationFile: /\/src\/error\/error\.ts$/ },
];

/**
 * util 以外（src-electron と scripts）で import してよい外部パッケージ
 *
 * 外部パッケージは例外を投げうるため，原則として util の中でのみ扱い，Failable を返す関数として提供する。
 * 例外を投げない・型のみを使うパッケージに限り，ここに追加する
 */
export const ALLOWED_EXTERNAL_PACKAGES = [
  'zod',
  'dayjs',
  'dayjs/*',
  'electron',
  'type-fest',
  'vitest',
];

/**
 * util 以外で import を禁止するモジュールの指定に一致する正規表現の文字列を作る
 *
 * 相対パス・プロジェクト内のエイリアス（`app/`・`src-electron/`・`src/`）・許可したパッケージ以外に一致する。
 * 許可したパッケージの `name/*` は，そのパッケージの配下のモジュールも許可する
 *
 * @param {string[]} allowed 許可するパッケージの一覧
 * @returns {string} no-restricted-imports の patterns の regex に渡す正規表現
 */
export function restrictedPackagePattern(allowed) {
  const packages = allowed.map((name) =>
    name.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\/\*$/, '(/.*)?')
  );
  return String.raw`^(?!\.|app/|src-electron/|src/|(${packages.join('|')})$)`;
}

/**
 * util 以外で，制限しているモジュール（RESTRICTED_BUILTIN_MODULES・外部パッケージ）を直接 import してよい範囲
 * （静的な import を制限する `@typescript-eslint/no-restricted-imports` の例外）
 *
 * ファイルごとに許可するモジュールを指定する（他のモジュールの制限・動的な import の禁止・`fetch` の禁止は残る）。
 * 外部パッケージのラッパーは，いずれも外部パッケージの例外を Failable へ変換して提供している（util へ移動する候補）。
 * 追加する場合は，util を通して扱えない理由を `reason` に必ず書く
 *
 * @type {ScopedException[]}
 */
export const MODULE_IMPORT_EXCEPTIONS = [
  {
    file: 'src-electron/electron-main.ts',
    modules: ['#q-app/electron/main'],
    reason:
      'アプリのエントリーポイントとして Quasar の実行環境（#q-app）を読み込むため',
  },
  {
    file: 'src-electron/logger/logger.ts',
    modules: ['fs-extra', 'log4js', 'tar'],
    reason:
      'ロガーは util より下の基盤で，ログの出力（log4js）とアーカイブ（tar）を行い，起動時のログの退避に fs-extra を直接使う（BLOCKING_CALL_EXCEPTIONS と同じ理由）',
  },
  {
    file: 'src-electron/source/remote/github/sync.ts',
    modules: ['simple-git'],
    reason:
      'Git の操作（simple-git）の失敗を safeExecAsync で Failable に変換している',
  },
  {
    file: 'src-electron/source/server/setup/ngrok.ts',
    modules: ['@ngrok/ngrok'],
    reason: 'Ngrok の操作の失敗を Failable に変換している',
  },
  {
    file: 'src-electron/source/stores/config.ts',
    modules: ['electron-store'],
    reason: '設定の保存（electron-store）を扱う',
  },
  {
    file: 'src-electron/source/version/getVersions/forge.ts',
    modules: ['cheerio'],
    reason: 'バージョン一覧の HTML の解析（cheerio）を扱う',
  },
  {
    file: 'src-electron/source/version/getVersions/spigot.ts',
    modules: ['cheerio'],
    reason: 'バージョン一覧の HTML の解析（cheerio）を扱う',
  },
  {
    file: 'scripts/electronNode.ts',
    modules: ['child_process', 'module', 'url'],
    reason:
      'ビルド用の CLI を Electron の Node.js で起動するランチャー（標準入出力をそのまま引き継ぐ必要があり，出力をログ用に受け取る util の subprocess は使えない）',
  },
];

/**
 * @typedef {object} Layer
 * @property {string} name 層の名前
 * @property {string[]} files 層に含まれるファイル（リポジトリのルートからの glob）
 * @property {string[]} allowed import してよい層の名前（`*` はすべて）
 * @property {string} description 層の役割
 */

/**
 * バックエンド（src-electron）の層構造（上ほど上位）
 *
 * 各層は `allowed` に書いた層だけを import できる（下位の層のみを書く。上位の層・同じ階層の層は書かない）。
 * 層の中のファイル同士は自由に import できる。
 * 層を追加する場合は，この一覧に追加し，上位の層の `allowed` に新しい層を追加する
 *
 * @type {Layer[]}
 */
export const BACKEND_LAYERS = [
  {
    name: 'entry',
    files: ['src-electron/electron-main.ts'],
    allowed: ['*'],
    description: 'アプリのエントリーポイント',
  },
  {
    name: 'preload',
    files: ['src-electron/electron-preload.ts'],
    allowed: ['api', 'base'],
    description: 'プリロード（レンダラーへ API を公開する）',
  },
  {
    name: 'ipc-api',
    files: ['src-electron/ipc/back.ts'],
    allowed: ['source', 'api', 'ipc', 'ipc-link', 'base'],
    description:
      'IPC の API とバックエンドの処理の対応付け（バックエンドの処理は source のみを呼ぶ）',
  },
  {
    name: 'ipc',
    files: ['src-electron/ipc/!(back|link).ts'],
    allowed: ['ipc-api', 'ipc-link', 'core', 'api', 'base'],
    description: 'IPC の接続',
  },
  {
    name: 'updater',
    files: ['src-electron/updater/**'],
    allowed: ['source', 'common', 'core', 'api', 'base'],
    description: '自動アップデート',
  },
  {
    name: 'source',
    files: ['src-electron/source/**'],
    allowed: ['common', 'core', 'api', 'base'],
    description: 'バックエンドの処理（ドメインの処理）',
  },
  {
    name: 'common',
    files: ['src-electron/common/**'],
    allowed: ['core', 'api', 'base'],
    description: '進捗の通知などの共通処理',
  },
  {
    name: 'core',
    files: ['src-electron/core/**'],
    allowed: ['api', 'ipc-link', 'base'],
    description: 'バックエンドから使う API の送信口（source を呼ばない）',
  },
  {
    name: 'ipc-link',
    files: ['src-electron/ipc/link.ts'],
    allowed: ['api', 'base'],
    description: 'IPC の型と接続の土台',
  },
  {
    name: 'api',
    files: ['src-electron/api/**'],
    allowed: ['base'],
    description: 'IPC の API の型定義',
  },
  {
    name: 'base',
    files: [
      'src-electron/util/**',
      'src-electron/schema/**',
      'src-electron/lifecycle/**',
      'src-electron/logger/**',
      'src-public/**',
    ],
    allowed: [],
    description:
      '共通基盤（汎用処理・スキーマ・アプリのライフサイクル・ロガー）。互いに依存するため同じ層とする',
  },
];

/**
 * フロントエンド（src）の層構造（上ほど上位）
 *
 * 考え方はバックエンドと同じ。src-electron は schema と api（型）のみ import できる
 *
 * @type {Layer[]}
 */
export const FRONTEND_LAYERS = [
  {
    name: 'front-entry',
    files: ['src/App.vue'],
    allowed: ['*'],
    description: 'フロントエンドのエントリーポイント',
  },
  {
    name: 'router',
    files: ['src/router/**'],
    allowed: ['layouts', 'pages', 'front-base', 'shared'],
    description: '画面の遷移',
  },
  {
    name: 'layouts',
    files: ['src/layouts/**'],
    allowed: ['pages', 'components', 'init', 'stores', 'front-base', 'shared'],
    description: '画面の枠組み',
  },
  {
    name: 'pages',
    files: ['src/pages/**'],
    allowed: ['components', 'init', 'stores', 'front-base', 'shared'],
    description: '画面',
  },
  {
    name: 'components',
    files: ['src/components/**'],
    allowed: ['init', 'stores', 'front-base', 'shared'],
    description: '画面の部品（pages・layouts は使わない）',
  },
  {
    name: 'init',
    files: ['src/init.ts'],
    allowed: ['stores', 'front-base', 'shared'],
    description: '起動時の処理',
  },
  {
    name: 'stores',
    files: ['src/stores/**'],
    allowed: ['front-base', 'shared'],
    description: '状態の管理（components・pages・layouts は使わない）',
  },
  {
    name: 'front-base',
    files: [
      'src/error/**',
      'src/logic/**',
      'src/i18n/**',
      'src/assets/**',
      'src/color/**',
      'src/boot/**',
      'src/schema/**',
    ],
    allowed: ['shared'],
    description:
      'フロントエンドの共通基盤（エラー処理・stores と components で共有する処理・翻訳・素材など）',
  },
  {
    name: 'shared',
    files: ['src-public/**', 'src-electron/schema/**', 'src-electron/api/**'],
    allowed: [],
    description: 'フロントエンドとバックエンドで共有する処理と型',
  },
];

/**
 * Electron の API を取得する境界のモジュール
 *
 * Electron 外でも読み込むファイル（ELECTRON_FREE_FILES）は，`electron` を直接 import せず，このモジュールを使う
 */
export const ELECTRON_BOUNDARY = 'src-electron/util/electron/runtime.ts';

/**
 * Electron 外（ビルド用のスクリプト・テスト）でも読み込むファイル（`electron` の直接の import を禁止する）
 *
 * `electron` パッケージは Electron 外では読み込めない（パッケージが入っていない・実行ファイルのダウンロードが始まる）ため，
 * スクリプトやテストから読み込む共通基盤（base の層）とスクリプト，スクリプトが使う source の処理では，
 * ELECTRON_BOUNDARY を通して Electron の API を使う。
 * Electron 上でのみ動く処理（その他の source・ipc など）は `electron` を直接 import してよい。
 * スクリプトから source の処理を新たに使う場合は，その範囲をここに追加する
 */
export const ELECTRON_FREE_FILES = [
  ...(BACKEND_LAYERS.find(({ name }) => name === 'base')?.files ?? []),
  ...SCRIPT_FILES,
  // 外部リソースのスクリプト（scripts/outerResources）が，配布ファイルの定義・検証を使う
  'src-electron/source/outerResource/**',
];

/**
 * ELECTRON_FREE_FILES で `electron` を読み込んでよい範囲（`serverstarter/no-restricted-module` の例外）
 *
 * Electron の API を使わず，`electron` パッケージそのもの（実行ファイルのパスなど）が必要な処理に限る。
 * 追加する場合は，ELECTRON_BOUNDARY を通して扱えない理由を `reason` に必ず書く
 *
 * @type {ScopedException[]}
 */
export const ELECTRON_IMPORT_EXCEPTIONS = [
  {
    file: 'scripts/electronNode.ts',
    topLevel: true,
    reason:
      '開発用の CLI のランチャーは，Electron に同梱された Node.js で CLI を起動するため，`electron` パッケージから実行ファイルのパスを取得する（Electron の API は使わない）',
  },
];

/**
 * 層の単位では許可しているが，個別に禁止する import（層構造の補足）
 *
 * 共通基盤（base）は互いに依存するため 1 つの層としているが，その中にも守るべき方向がある。
 * 層を分けられない依存の方向は，ここに追加する
 *
 * @type {{ target: string[]; from: string[]; reason: string }[]}
 */
export const RESTRICTED_LAYER_IMPORTS = [
  {
    target: ['src-electron/ipc/back.ts'],
    from: [
      'src-electron/util/**',
      'src-electron/lifecycle/**',
      'src-electron/logger/**',
    ],
    reason:
      'IPC の API の処理は source の窓口（OS・画面の機能は source/system）を通して呼ぶ',
  },
  {
    target: ['src-electron/schema/**', 'src-public/**'],
    from: ['src-electron/lifecycle/**', 'src-electron/logger/**'],
    reason:
      'schema・src-public はフロントエンドからも読み込むため，Electron・log4js に依存するアプリのライフサイクル・ロガーを使わない',
  },
];

/**
 * テストで差し替えてよい，外部との境界のモジュール（`serverstarter/no-internal-mock` で使う）
 *
 * ネットワーク・OS・Electron・外部のプロセスなど，テストの環境では実物を使えない・使うべきでない境界のみを登録する。
 * 追加する場合は，差し替える必要がある理由を `reason` に必ず書く
 *
 * @type {{ file: string; reason: string }[]}
 */
export const MOCKABLE_BOUNDARIES = [
  {
    file: 'src-electron/util/binary/bytesData.ts',
    reason: 'ネットワーク・ファイルの読み込み',
  },
  { file: 'src-electron/util/os/os.ts', reason: '実行している OS の種類' },
  {
    file: ELECTRON_BOUNDARY,
    reason:
      'Electron の API（テストの環境は Electron のメインプロセスではないため使えない）',
  },
  {
    file: 'src-electron/util/tempPath.ts',
    reason: '一時フォルダの場所（テストの作業フォルダに置き換える）',
  },
  {
    file: 'src-electron/source/const.ts',
    reason: 'アプリのデータの保存先（テストの作業フォルダに置き換える）',
  },
  {
    file: 'src-electron/lifecycle/paths.ts',
    reason:
      'アプリのデータの保存先（source/const.ts の元の定義。util・ロガーはこちらを直接読むため，同じ理由で置き換える）',
  },
  {
    file: 'src-electron/source/stores/system.ts',
    reason:
      'Electron の safeStorage で暗号化する設定ファイル（テストの環境では使えない）',
  },
  {
    file: 'src-electron/core/api.ts',
    reason: 'フロントエンド（レンダラー）への IPC の送信',
  },
  {
    file: 'src-electron/lifecycle/exit.ts',
    reason:
      'アプリの終了と PC のシャットダウン（テストの実行環境を終了させない）',
  },
  {
    file: 'src-electron/source/containers.ts',
    reason: '外部サービスから取得するバージョンの一覧',
  },
  {
    file: 'src-electron/source/server/server.ts',
    reason: 'Minecraft サーバー（Java のプロセス）の起動',
  },
  {
    file: 'src-electron/source/server/setup/ngrok.ts',
    reason: '外部サービス（Ngrok）への接続',
  },
  {
    file: 'src-electron/source/launcher/launcherProfile.ts',
    reason: 'ユーザーの環境にある Minecraft ランチャーの設定',
  },
  {
    file: 'src-electron/source/version/readyVersions/utils/forgeInstaller.ts',
    reason: 'Forge のインストーラーのダウンロード（ネットワーク）',
  },
  {
    file: 'src-electron/updater/version.ts',
    reason: 'Electron から取得するアプリのバージョン',
  },
  {
    file: 'src-electron/updater/fetch.ts',
    reason: 'リリース情報の取得（ネットワーク）',
  },
  {
    file: 'src-electron/updater/installer/windows.ts',
    reason: 'インストーラー（外部のプロセス）の起動',
  },
  {
    file: 'src-electron/updater/installer/mac.ts',
    reason: 'インストーラー（外部のプロセス）の起動',
  },
  {
    file: 'src-electron/updater/notify.ts',
    reason: 'フロントエンドへの通知（IPC）',
  },
];

/**
 * 例外の一覧と，その例外を適用するルールの対応（`eslint.config.js` で `utils/exceptions.js` の仕組みに渡す）
 *
 * 例外は，ここに登録したルールの違反のうち，例外の範囲（関数・モジュールの読み込み時・import するモジュール）で
 * 報告されたものだけを許可する。ルール・例外・範囲の組ごとに，使われていない（違反を 1 件も許可していない）場合は
 * テスト（lintExceptions.test.js）で検出するため，例外は必要なルールにだけ適用する
 *
 * @type {import('./utils/exceptions.js').ExceptionGroup[]}
 */
export const LINT_EXCEPTIONS = [
  {
    rules: ['@typescript-eslint/consistent-type-assertions'],
    exceptions: TYPE_ASSERTION_EXCEPTIONS,
  },
  {
    rules: ['serverstarter/no-blocking-call'],
    exceptions: BLOCKING_CALL_EXCEPTIONS,
  },
  {
    rules: ['serverstarter/no-exception'],
    exceptions: EXCEPTION_ALLOWED_FUNCTIONS,
  },
  {
    rules: ['serverstarter/no-unsafe-throwing-call'],
    exceptions: THROWING_CALL_EXCEPTIONS,
  },
  {
    rules: ['serverstarter/no-unconverted-external-call'],
    exceptions: UNCONVERTED_EXTERNAL_CALL_EXCEPTIONS,
  },
  {
    rules: ['serverstarter/no-restricted-syntax'],
    exceptions: ERROR_GUARD_IMPLEMENTATIONS,
  },
  {
    rules: ['@typescript-eslint/no-restricted-imports'],
    exceptions: MODULE_IMPORT_EXCEPTIONS,
  },
  {
    rules: ['serverstarter/no-restricted-module'],
    exceptions: ELECTRON_IMPORT_EXCEPTIONS,
  },
];
