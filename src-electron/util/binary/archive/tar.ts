import { Writable } from 'stream';
import { c, x } from 'tar';
import { Failable } from '../../../schema/error';
import { fromRuntimeError, isError } from '../../error/error';
import { safeExec, safeExecAsync } from '../../error/failable';
import { BytesData } from '../bytesData';
import { Path } from '../path';

export async function createTar(
  directoryPath: Path,
  gzip = true
): Promise<Failable<BytesData>> {
  const buffers: Buffer[] = [];
  const bufferStream = new Writable({
    write(chunk: Buffer, _, callback) {
      buffers.push(chunk);
      callback();
    },
  });

  const path = directoryPath.path;
  const inner = await directoryPath.iter();
  if (isError(inner)) return inner;

  // tar の c は，対象のパスが空の場合（空のフォルダ）や不正なオプションで同期的に例外を投げるため，Failable に変換する
  const tarStream = safeExec(() =>
    c(
      {
        gzip,
        portable: true,
        cwd: `${path}/`,
        // preservePaths: true,
      },
      inner.map((x) => x.basename())
    )
  );
  if (isError(tarStream)) return tarStream;
  // 読み込み中の失敗（途中で消えた・ロックされたファイルなど）は tar のストリームの error イベントで，
  // 書き込み先の失敗は書き込み先のストリームの error イベントで通知される（pipe はエラーを伝えないため両方で受け取る）
  const result = await new Promise<Failable<undefined>>((resolve) => {
    tarStream.on('error', (e) => resolve(fromRuntimeError(e)));
    tarStream
      .pipe(bufferStream)
      .on('finish', () => resolve(undefined))
      .on('error', (e) => resolve(fromRuntimeError(e)));
  });
  if (isError(result)) return result;
  const concatenated = safeExec(() =>
    Buffer.concat(buffers.map((buff) => Uint8Array.from(buff)))
  );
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
  });
}
