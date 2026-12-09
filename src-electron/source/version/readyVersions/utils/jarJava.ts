import { Failable } from 'app/src-electron/schema/error';
import { JavaMajorVersion } from 'app/src-electron/schema/runtime';
import { ZipFile } from 'app/src-electron/util/binary/archive/zipFile';
import { Path } from 'app/src-electron/util/binary/path';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { isError } from 'app/src-electron/util/error/error';

/** Java のクラスファイルの先頭の識別子（0xCAFEBABE） */
const CLASS_FILE_MAGIC = 0xcafebabe;

/** クラスファイルのバージョン（major_version）と Java のバージョンの差（Java 8 は 52） */
const CLASS_FILE_VERSION_OFFSET = 44;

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

  return required.data;
}
