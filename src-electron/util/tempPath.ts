import { onQuit } from 'app/src-electron/lifecycle/lifecycle';
import { Path } from 'app/src-electron/util/binary/path';
import { isError } from 'app/src-electron/util/error/error';
import { Failable } from 'app/src-electron/util/error/failable';
import { ignoreError } from 'app/src-electron/util/error/ignore';
import { genUUID } from 'app/src-electron/util/random/uuid';
import { tempPath } from '../lifecycle/paths';

/**
 * 一時的なディレクトリを確保する（アプリの終了時に削除する）
 *
 * @returns 確保したディレクトリ（作成できなかった場合はエラー）
 */
export async function allocateTempDir(): Promise<Failable<Path>> {
  const dir = tempPath.child(genUUID());
  const made = await dir.mkdir(true);
  if (isError(made)) return made;
  // ソフト終了時に削除
  onQuit(async () => {
    const removed = await dir.remove();
    if (isError(removed)) {
      ignoreError(
        removed,
        '終了処理中であり通知先がない（一時フォルダは次回以降の削除の対象にもなる）'
      );
    }
  }, true);
  return dir;
}
