import { WithError } from 'app/src-electron/schema/error';
import { ContentFile } from 'app/src-electron/schema/filedata';
import {
  WorldAdditional,
  WorldContents,
  WorldID,
} from 'app/src-electron/schema/world';
import { isError } from 'app/src-electron/util/error/error';
import { Failable } from 'app/src-electron/util/error/failable';
import { withError } from 'app/src-electron/util/error/witherror';
import { WorldHandler } from './handler';

/**
 * ワールドの保存先にある追加コンテンツ（データパック・プラグイン・MOD）の一覧を読み込む
 *
 * ServerStarter2を介さずに保存先へ直接追加・削除された追加コンテンツを画面に反映するために利用する。
 * ワールド全体の読み込み（GetWorld）と異なり、リモートとの同期や設定ファイルの読み込みは行わない。
 *
 * @param world 対象のワールド
 * @returns 保存先にある追加コンテンツの一覧（読み込みに失敗したものは，エラーとともに別の一覧で返す）
 */
export async function getWorldContents(
  world: WorldID
): Promise<WithError<Failable<WorldContents>>> {
  const handler = WorldHandler.get(world);
  if (isError(handler)) return withError(handler);
  return handler.loadContents();
}

/**
 * ワールドの保存先で読み込みに失敗した追加コンテンツを削除する
 *
 * 読み込みに失敗したコンテンツはワールドのデータに含まれず，ワールドの保存では削除されないため，個別に削除する
 *
 * @param world 対象のワールド
 * @param type コンテンツの種類
 * @param file 削除するコンテンツ
 */
export async function deleteFailedWorldContent(
  world: WorldID,
  type: keyof WorldAdditional,
  file: ContentFile
): Promise<Failable<void>> {
  const handler = WorldHandler.get(world);
  if (isError(handler)) return handler;
  return handler.removeFailedContent(type, file);
}
