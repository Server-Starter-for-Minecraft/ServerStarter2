import { assertOk } from 'app/test/util/assert';
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { JavaMajorVersion } from 'app/src-electron/schema/runtime';
import { BytesData } from 'app/src-electron/util/binary/bytesData';
import { Path } from 'app/src-electron/util/binary/path';
import { isError } from 'app/src-electron/util/error/error';
import { getRequiredJava, satisfyRequiredJava } from './jarJava';

/**
 * 指定したクラスファイルのバージョンで起動するクラスを持つ Jar を作る
 *
 * @param jarPath 作成先
 * @param manifest `META-INF/MANIFEST.MF` の内容
 * @param classes Jar に入れるクラスファイル（Jar 内のパスとクラスファイルの major_version）
 */
async function writeJar(
  jarPath: Path,
  manifest: string,
  classes: Record<string, number>
) {
  const zip = new JSZip();
  zip.file('META-INF/MANIFEST.MF', manifest);
  for (const [path, majorVersion] of Object.entries(classes)) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(0xcafebabe, 0);
    header.writeUInt16BE(0, 4);
    header.writeUInt16BE(majorVersion, 6);
    zip.file(path, header);
  }
  const data = await BytesData.fromBuffer(
    await zip.generateAsync({ type: 'nodebuffer' })
  );
  assertOk(data);
  assertOk(await jarPath.write(data));
}

describe('getRequiredJava', async () => {
  const workPath = new Path(__dirname).child('work', 'jarJava');
  await workPath.emptyDir();

  test('起動するクラスのクラスファイルのバージョンから，必要な Java のバージョンを返す', async () => {
    // MohistMC 1.16.5 のビルド 65 は Java 17（クラスファイルのバージョン 61）でビルドされている
    const jarPath = workPath.child('java17.jar');
    await writeJar(
      jarPath,
      'Manifest-Version: 1.0\r\nMain-Class: com.example.Main\r\n',
      // 起動するクラス以外のバージョンは見ない
      { 'com/example/Main.class': 61, 'com/example/Other.class': 52 }
    );

    const required = await getRequiredJava(jarPath);
    assertOk(required);
    expect(required).toBe(17);
  });

  test('MANIFEST の折り返された行から，起動するクラスを読み取る', async () => {
    const jarPath = workPath.child('folded.jar');
    const longPackage = 'com.example.very.long.package.name.for.manifest';
    await writeJar(
      jarPath,
      // 72 バイトを超える行は折り返され，続きの行は空白 1 つで始まる
      `Manifest-Version: 1.0\r\nMain-Class: ${longPackage}.Ma\r\n in\r\n`,
      { [`${longPackage.replaceAll('.', '/')}/Main.class`]: 65 }
    );

    const required = await getRequiredJava(jarPath);
    assertOk(required);
    expect(required).toBe(21);
  });

  test('起動するクラスの指定が無い Jar はエラーを返す', async () => {
    const jarPath = workPath.child('noMainClass.jar');
    await writeJar(jarPath, 'Manifest-Version: 1.0\r\n', {
      'com/example/Main.class': 52,
    });

    expect(isError(await getRequiredJava(jarPath))).toBe(true);
  });
});

describe('satisfyRequiredJava', () => {
  const java = (v: number) => JavaMajorVersion.parse(v);

  test('Java 8 のランタイムで足りない場合は，必要なバージョン以上のランタイムに差し替える', () => {
    const legacy = { type: 'minecraft', version: 'jre-legacy' } as const;
    expect(satisfyRequiredJava(legacy, java(17))).toEqual({
      type: 'minecraft',
      version: 'java-runtime-gamma',
    });
    expect(satisfyRequiredJava(legacy, java(21))).toEqual({
      type: 'minecraft',
      version: 'java-runtime-delta',
    });
  });

  test('配布されていないバージョン（Java 11）が必要な場合は，それより新しいランタイムのうち最も古いものを使う', () => {
    // MohistMC 1.16.5 の最新のビルド（362）は Java 11 でビルドされている。Java 11 のランタイムは配布されていないため，
    // 小さい側（Java 8）ではなく大きい側（Java 17）を選ぶ
    expect(
      satisfyRequiredJava(
        { type: 'minecraft', version: 'jre-legacy' },
        java(11)
      )
    ).toEqual({ type: 'minecraft', version: 'java-runtime-gamma' });
  });

  test('既知のランタイムより新しい Java が必要な場合は，そのバージョンを指定する', () => {
    expect(
      satisfyRequiredJava(
        { type: 'minecraft', version: 'jre-legacy' },
        java(25)
      )
    ).toEqual({ type: 'universal', majorVersion: 25 });
  });

  test('足りている場合は，元のランタイムのまま', () => {
    const legacy = { type: 'minecraft', version: 'jre-legacy' } as const;
    expect(satisfyRequiredJava(legacy, java(8))).toEqual(legacy);

    const universal = { type: 'universal', majorVersion: java(21) } as const;
    expect(satisfyRequiredJava(universal, java(17))).toEqual(universal);
  });

  test('Java 8 以外の名前のランタイムは差し替えない', () => {
    const gamma = { type: 'minecraft', version: 'java-runtime-gamma' } as const;
    expect(satisfyRequiredJava(gamma, java(17))).toEqual(gamma);
  });
});
