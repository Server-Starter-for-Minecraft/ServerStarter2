import { c, x } from 'tar';
import { Failable } from '../../../schema/error';
import { isError } from '../../error/error';
import { safeExecAsync } from '../../error/failable';
import { BytesData } from '../bytesData';
import { Path } from '../path';

export async function createTar(
  directoryPath: Path,
  gzip = true
): Promise<Failable<BytesData>> {
  const inner = await directoryPath.iter();
  if (isError(inner)) return inner;

  // tar の c は，対象のパスが空の場合（空のフォルダ）に同期的に，読み込みの失敗（ロックされたファイルなど）は
  // ストリームの読み出し時に例外を投げるため，まとめて Failable に変換する
  const concatenated = await safeExecAsync(async () => {
    const chunks: Uint8Array[] = [];
    const tarStream = c(
      {
        gzip,
        portable: true,
        cwd: `${directoryPath.path}/`,
        // 途中で消えた・置き換えられたファイルや，扱えない種類のファイル（ソケットなど）は，既定では警告のみで除かれるため，
        // 欠けたアーカイブを作らないよう失敗として扱う
        strict: true,
        // preservePaths: true,
      },
      inner.map((x) => x.basename())
    );
    for await (const chunk of tarStream) chunks.push(chunk);
    return Buffer.concat(chunks);
  });
  if (isError(concatenated)) return concatenated;
  return BytesData.fromBuffer(concatenated);
}

export async function decompressTar(
  tarPath: Path,
  targetPath: Path
): Promise<Failable<void>> {
  return safeExecAsync(async () =>
    x({
      file: tarPath.path,
      cwd: targetPath.path,
    })
  );
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;

  describe('gzip', async () => {
    const { BytesData } = await import('../bytesData');

    test('file', async () => {
      const testPath = new Path(__dirname).child('test');
      const workPath = testPath.parent().child('work', 'tar');

      const txtPath = testPath.child('sample.txt');
      const compressedPath = workPath.child('sample.tar.gz');
      await workPath.emptyDir();

      // testフォルダからファイルを読込
      const txtFile = await BytesData.fromPath(txtPath);

      assertOk(txtFile);

      // tar圧縮
      const compressed = await createTar(txtPath.parent());

      assertOk(compressed);

      // tarを保存
      await compressed.write(compressedPath.path);

      // tar解凍
      await decompressTar(compressedPath, workPath);
      const decompressedFile = await BytesData.fromPath(
        workPath.child('sample.txt')
      );

      assertOk(decompressedFile);

      // 元ファイルと「圧縮->解凍」したファイルが一致するか確認
      expect(await txtFile.text()).toBe(await decompressedFile.text());
    });

    test('空のフォルダは，例外ではなくエラーを返す', async () => {
      const emptyDir = new Path(__dirname).child('work', 'tar-empty');
      assertOk(await emptyDir.emptyDir());
      expect(isError(await createTar(emptyDir))).toBe(true);
    });

    test('一覧の取得後にファイルが消えた場合は，欠けたアーカイブではなくエラーを返す', async () => {
      const dirPath = new Path(__dirname).child('work', 'tar-missing');
      assertOk(await dirPath.emptyDir());
      const kept = dirPath.child('kept.txt');
      await kept.writeText('kept');
      assertOk(await createTar(dirPath));

      /** 一覧の取得の直後にファイルが 1 つ消えるフォルダ */
      class VanishingDir extends Path {
        override async iter() {
          return Promise.resolve([kept, dirPath.child('missing.txt')]);
        }
      }
      expect(isError(await createTar(new VanishingDir(dirPath.path)))).toBe(
        true
      );
    });
  });
}
