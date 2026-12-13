/**
 * 当該バージョンのJarに関する情報に関するプログラム
 *
 * 各バージョンフォルダ内の`version.json`がこの情報を格納する
 */
import { z } from 'zod';
import { Failable } from 'app/src-electron/schema/error';
import { Version } from 'app/src-electron/schema/version';
import { Path } from 'app/src-electron/util/binary/path';
import { deepcopy } from 'app/src-electron/util/deepcopy';
import { isError } from 'app/src-electron/util/error/error';
import {
  RawSettings,
  VersionedSchema,
} from 'app/src-electron/util/versioning/versionedSchema';
import { JsonSourceHandler } from 'app/src-electron/util/wrapper/jsonFile';

const embedTypes = ['JVM_ARGUMENT', 'JAR_PATH', 'LOG4J_ARG'] as const;
const JarArgsZod = z.string().or(
  z.object({
    embed: z.enum(embedTypes),
  })
);

const javaVersionZod = z.object({
  component: z.string().optional(),
  majorVersion: z.number().optional(),
});
const VersionJsonZod = z.object({
  download: z.object({
    url: z.string(),
    hash: z.string().optional(),
  }),
  javaVersion: javaVersionZod.optional(),
  arguments: JarArgsZod.array(),
});

/**
 * サーバーの画面（GUI）を開かずに起動する引数
 *
 * `--nogui` は，古い CraftBukkit 系（Spigot・PaperMC の 1.12.2 など）が知らないオプションとして起動に失敗し（#347），
 * Forge 1.12.2 では画面を消せない。
 * `nogui` は，すべての種類で起動でき画面を開かないことを確認している
 * （2026 年 12 月，バニラ・Spigot・PaperMC・MohistMC・Forge・NeoForge・Fabric の 1.12.2〜26.3 の代表的な版で確認）
 */
const NO_GUI_ARG = 'nogui';

/**
 * 既定の引数の `--nogui` を `nogui` に置き換える（バージョン0 -> 1）
 *
 * @param data バージョン0の`version.json`の内容
 * @returns バージョン1の内容
 */
function migrateNoGuiArg(data: RawSettings): RawSettings {
  const args = data['arguments'];
  if (!Array.isArray(args)) return data;
  return {
    ...data,
    arguments: args.map((arg: unknown) =>
      arg === '--nogui' ? NO_GUI_ARG : arg
    ),
  };
}

/**
 * `version.json`のスキーマのバージョン管理
 *
 * VersionJsonの形式や既定の引数を変更する場合は，変更前のバージョンの内容を変換する処理を末尾に追加する
 * 生成する内容を変えて作成済みの`version.json`を作り直したい場合も，変換処理（内容を変えないものでよい）を追加して版を上げ，
 * `ReadyVersion.needsRegenerateVersionJson()`で記録された版と比べる
 */
export const versionJsonSchema = new VersionedSchema(VersionJsonZod, [
  // 0 -> 1: 画面（GUI）を開かない指定を `--nogui` から `nogui` に変更
  migrateNoGuiArg,
]);

/**
 * MohistMC・Spigot の `version.json` に，サーバーの起動に必要な Java を書き込むようにしたスキーマの版
 *
 * この版より前の MohistMC・Spigot の `version.json` は，必要な Java を満たさない指定が書かれていることがあるため作り直す
 * （正しい指定には Jar の解析や配布元の情報が必要で，データの変換（`versionJsonSchema` の移行処理）では直せないため）
 */
export const REQUIRED_JAVA_SCHEMA_VERSION = 1;

/**
 * `version.json` に記録されたスキーマの版を，移行する前の値のまま読み取る
 *
 * `generateVersionJsonHandler()` の読み込みは最新のスキーマに移行した内容を返すため，作成時の版を知る必要がある場合に使う
 *
 * @param cwdPath `version.json` を置くフォルダ
 * @returns スキーマの版（記録されていない場合は 0）。読み込めない場合はエラー
 */
export async function readVersionJsonSchemaVersion(
  cwdPath: Path
): Promise<Failable<number>> {
  const raw = await getVersionJsonPath(cwdPath).readJson(z.unknown());
  if (isError(raw)) return raw;
  return versionJsonSchema.versionOf(raw);
}

type EmbedType = (typeof embedTypes)[number];
export type VerJsonArg = z.infer<typeof JarArgsZod>;
export type JavaVersionInfo = z.infer<typeof javaVersionZod>;
export type VersionJson = z.infer<typeof VersionJsonZod>;

/**
 * サーバーJarに関する情報をもつJSONのパスを返す
 */
export function getVersionJsonPath(cwdPath: Path) {
  return cwdPath.child('version.json');
}

/**
 * `version.json`のHandlerを生成する
 *
 * @param childDirs VersionID以下にビルド番号のようなさらに細かいフォルダ分けが必要な時，仕分け順にフォルダ名のリストを渡す
 */
export function generateVersionJsonHandler(
  cacheFolder: Path,
  verType: Version['type'],
  serverID: string
) {
  return JsonSourceHandler.fromVersionedPath(
    getVersionJsonPath(cacheFolder.child(`${verType}/${serverID}`)),
    versionJsonSchema
  );
}

/**
 * `version.json`に書き込むオブジェクトを生成
 *
 * @param downloadURL JarをダウンロードするURL
 * @param containJarArgs 戻り値の中の`arguments`にJar関連の引数を入れるか
 * @param jarSha1 JarのSHA1が判明している場合は，登録しておくことでJarの配置時にJarの検証が行われる
 * @param javaVer Jarを実行するJavaのバージョンを指定する
 * @param customArgs 規定値の引数以外に引数を登録しておきたい場合に指定する
 *
 */
export function getVersionJsonObj(
  downloadURL: string,
  containJarArgs: boolean,
  jarSha1?: string,
  javaVer?: VersionJson['javaVersion'],
  customArgs?: string[]
): VersionJson {
  const _customArgs: VersionJson['arguments'] = deepcopy(customArgs) ?? [];
  if (containJarArgs) {
    _customArgs.push('-jar');
    _customArgs.push({ embed: 'JAR_PATH' });
  }

  // 引数群
  const args: VersionJson['arguments'] = [
    { embed: 'JVM_ARGUMENT' },
    javaEncodingToUtf8(),
    { embed: 'LOG4J_ARG' },
    ..._customArgs,
    NO_GUI_ARG,
  ];

  const returnObj: VersionJson = {
    download: {
      url: downloadURL,
      hash: jarSha1,
    },
    arguments: args,
  };

  if (javaVer) {
    returnObj['javaVersion'] = javaVer;
  }

  return returnObj;
}

/** stdin,stdout,stderrの文字コードをutf-8に */
export function javaEncodingToUtf8() {
  return '-Dfile.encoding=UTF-8';
}

/**
 * versionJsonの`embed`を置換する処理
 *
 * @param args version.json の起動時の引数（埋め込む位置（embed）を含む）
 * @param replaceValue 埋め込む位置ごとの，その位置に入れる引数の一覧
 * @returns 埋め込む位置を置換した引数の一覧（元の引数の一覧は変更しない）
 */
export function replaceEmbedArgs(
  args: VerJsonArg[],
  replaceValue: Record<EmbedType, string[]>
) {
  // 埋め込む位置（embed）を，その位置に入れる引数の一覧に置き換える
  return args.flatMap((arg) =>
    typeof arg === 'string' ? [arg] : replaceValue[arg.embed]
  );
}

/** In Source Testing */
if (import.meta.vitest) {
  test('versionJson_replaceEmbedArgs', () => {
    const baseVerJsonDummy: VersionJson = {
      download: {
        url: 'https://piston-data.mojang.com/v1/objects/8dd1a28015f51b1803213892b50b7b4fc76e594d/server.jar',
        hash: '',
      },
      arguments: [
        { embed: 'JVM_ARGUMENT' },
        { embed: 'LOG4J_ARG' },
        '-Dlog4j2.formatMsgNoLookups=true',
        '-jar',
        { embed: 'JAR_PATH' },
        'nogui',
      ],
    };

    const replacedArgs = replaceEmbedArgs(baseVerJsonDummy.arguments, {
      JAR_PATH: ['dummyPath'],
      JVM_ARGUMENT: ['replaceTest'],
      LOG4J_ARG: ['log4J_ARG'],
    });
    // 戻り値はReplaceされている
    expect(replacedArgs).toEqual([
      'replaceTest',
      'log4J_ARG',
      '-Dlog4j2.formatMsgNoLookups=true',
      '-jar',
      'dummyPath',
      'nogui',
    ]);
    // 元データは変更しない
    expect(baseVerJsonDummy.arguments[0]).toBeTypeOf('object');
  });

  test('同じ埋め込む位置が複数ある場合は，すべての位置を置換する', () => {
    const replacedArgs = replaceEmbedArgs(
      [{ embed: 'JAR_PATH' }, '--', { embed: 'JAR_PATH' }],
      { JAR_PATH: ['a', 'b'], JVM_ARGUMENT: [], LOG4J_ARG: [] }
    );
    expect(replacedArgs).toEqual(['a', 'b', '--', 'a', 'b']);
  });

  // 以前のバージョンで作成したキャッシュも，`--nogui` を認識しないサーバーで起動できるようにする（#347）
  test('バージョンが記録されていない`version.json`の`--nogui`は，`nogui`に置き換えて読み込む', () => {
    const result = versionJsonSchema.safeParse({
      download: { url: 'https://example.com/server.jar' },
      arguments: [
        { embed: 'JVM_ARGUMENT' },
        '-jar',
        { embed: 'JAR_PATH' },
        '--nogui',
      ],
    });
    expect(result.success && result.data.arguments).toEqual([
      { embed: 'JVM_ARGUMENT' },
      '-jar',
      { embed: 'JAR_PATH' },
      'nogui',
    ]);
  });
}
