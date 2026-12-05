import { Failable } from 'app/src-electron/schema/error';
import { JavaMajorVersion, Runtime } from 'app/src-electron/schema/runtime';
import { ZipFile } from 'app/src-electron/util/binary/archive/zipFile';
import { Path } from 'app/src-electron/util/binary/path';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { isError } from 'app/src-electron/util/error/error';

/** Java のクラスファイルの先頭の識別子（0xCAFEBABE） */
const CLASS_FILE_MAGIC = 0xcafebabe;

/** クラスファイルのバージョン（major_version）と Java のバージョンの差（Java 8 は 52） */
const CLASS_FILE_VERSION_OFFSET = 44;

/**
 * 読み取った Java のバージョン（Jar のパスごと）
 *
 * キャッシュの Jar はサーバーの種類・バージョン・ビルドごとに別の場所に置かれ，作り直されないため，起動のたびに読み直さない
 * （Jar の全体を読み込むため，数十 MB の Jar では時間がかかる）
 */
const requiredJavaCache = new Map<string, JavaMajorVersion>();

/**
 * サーバーの Jar を起動するのに必要な Java のバージョンを，起動するクラス（`Main-Class`）のクラスファイルから読み取る
 *
 * サーバーの配布元が必要な Java のバージョンを公開していない場合に使う
 *
 * @param jarPath サーバーの Jar のパス
 * @returns 必要な Java のメジャーバージョン（読み取れない場合はエラー）
 */
export async function getRequiredJava(
  jarPath: Path
): Promise<Failable<JavaMajorVersion>> {
  const key = jarPath.absolute().path;
  const cached = requiredJavaCache.get(key);
  if (cached !== undefined) return cached;

  const invalidJar = errorMessage.data.path.invalidContent.invalidServerJar({
    type: 'file',
    path: jarPath.path,
  });

  const zip = new ZipFile(jarPath);
  const manifest = await zip.getFile('META-INF/MANIFEST.MF');
  if (isError(manifest)) return manifest;
  const manifestText = await manifest.text();
  if (isError(manifestText)) return manifestText;

  // MANIFEST の長い行は 72 バイトで折り返され，続きの行は空白 1 つで始まるため，つなげてから読む
  const unfolded = manifestText.replace(/\r?\n /g, '');
  const mainClass = /^Main-Class:\s*(\S+)\s*$/m.exec(unfolded)?.[1];
  if (mainClass === undefined) return invalidJar;

  // 起動するクラスが Jar に無い場合も，Java の要件を読み取れない Jar として扱う
  const classFile = await zip.getFile(
    `${mainClass.replaceAll('.', '/')}.class`
  );
  if (isError(classFile)) return invalidJar;

  // クラスファイルの先頭は，識別子（4 バイト）・minor_version（2 バイト）・major_version（2 バイト）
  const bytes = classFile.data;
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== CLASS_FILE_MAGIC) {
    return invalidJar;
  }
  // Java 1.1（major_version 45）より前の値は，クラスファイルとして正しくない
  const majorVersion = bytes.readUInt16BE(6);
  const required = JavaMajorVersion.safeParse(
    majorVersion - CLASS_FILE_VERSION_OFFSET
  );
  if (majorVersion <= CLASS_FILE_VERSION_OFFSET || !required.success) {
    return invalidJar;
  }

  requiredJavaCache.set(key, required.data);
  return required.data;
}

/**
 * Java のバージョンを満たすために使う，Minecraft の配布するランタイム（Java のバージョンの小さい順）
 *
 * 共通のランタイムの指定（`universal`）は，指定したバージョンが無い場合に小さい側のランタイムを選ぶ
 * （Java 11 を指定すると Java 8 になる）ため，必要な最低限のバージョンを満たすには使えない。
 *
 * Java 16（`java-runtime-alpha`）は Apple シリコンの Mac などで配布されていないため含めない
 */
const RUNTIMES_FOR_REQUIRED_JAVA = [
  { majorVersion: 17, version: 'java-runtime-gamma' },
  { majorVersion: 21, version: 'java-runtime-delta' },
] as const;

/**
 * Jar が必要とする Java のバージョンに足りない場合に，起動するランタイムを差し替える
 *
 * 必要なバージョン以上のランタイムのうち最も古いものを選ぶ（Java は古いバージョン向けのクラスも実行できるため）。
 * Minecraft の配布するランタイムの名前（component）は Java のバージョンとの対応が配布元の一覧でしか分からないため，
 * Java 8（`jre-legacy`）を指定している場合のみ差し替える（それ以外の名前は Java 16 以降のため，差し替えが必要になったことはない）
 *
 * @param runtime サーバーのバージョンから決めたランタイム
 * @param required Jar が必要とする Java のバージョン
 * @returns 起動に使うランタイム
 */
export function satisfyRequiredJava(
  runtime: Runtime,
  required: JavaMajorVersion
): Runtime {
  const current = currentJava(runtime);
  if (current === undefined || current >= required) return runtime;
  const satisfying = RUNTIMES_FOR_REQUIRED_JAVA.find(
    (r) => r.majorVersion >= required
  );
  if (satisfying !== undefined) {
    return { type: 'minecraft', version: satisfying.version };
  }
  // 既知のランタイムより新しい Java が必要な場合は，そのバージョンを指定する
  // （共通のランタイムの指定は，そのバージョンが配布されていない場合は小さい側を選ぶため，起動に失敗することがある）
  return { type: 'universal', majorVersion: required };
}

/**
 * ランタイムの Java のバージョンを返す
 *
 * @returns Java のメジャーバージョン（Minecraft の配布するランタイムの名前から分からない場合は undefined）
 */
function currentJava(runtime: Runtime): number | undefined {
  if (runtime.type === 'universal') return runtime.majorVersion;
  // Java 8 として配布されているランタイムの名前
  if (runtime.version === 'jre-legacy') return 8;
  return undefined;
}
