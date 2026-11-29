/**
 * 登録済みのワールド（WorldHandler）の一覧
 *
 * WorldHandler は追加コンテンツ（additionalContents）を読み込み，追加コンテンツはワールドの保存先を解決するために
 * 登録済みの WorldHandler を参照する。一覧を handler.ts に置くと両者が循環して import するため，
 * 一覧だけをこのモジュールに分ける（WorldHandler は型としてのみ参照し，実行時には import しない）。
 *
 * 登録・削除は WorldHandler（handler.ts）の中からのみ行う（同じ名前・コンテナの重複の確認を通すため）。
 * 他のモジュールは getWorldHandler で取得だけを行う
 */
import type { WorldContainer, WorldName } from 'app/src-electron/schema/brands';
import type { Failable } from 'app/src-electron/schema/error';
import type { WorldID } from 'app/src-electron/schema/world';
import { errorMessage } from 'app/src-electron/util/error/construct';
import type { WorldHandler } from './handler';

/** ワールドの ID と，そのワールドを扱う WorldHandler の対応 */
const handlers = new Map<WorldID, WorldHandler>();

/**
 * WorldHandler を一覧に登録する
 *
 * @param handler 登録する WorldHandler
 */
export function addWorldHandler(handler: WorldHandler) {
  handlers.set(handler.id, handler);
}

/**
 * WorldHandler を一覧から取り除く
 *
 * @param id 取り除くワールドの ID
 */
export function removeWorldHandler(id: WorldID) {
  handlers.delete(id);
}

/** 登録済みのすべての WorldHandler を返す */
export function allWorldHandlers(): WorldHandler[] {
  return [...handlers.values()];
}

/**
 * ワールドの ID から，登録済みの WorldHandler を取得する
 *
 * @param id ワールドの ID
 * @param name 未登録の場合のエラーに含めるワールド名
 * @param container 未登録の場合のエラーに含めるコンテナ
 * @returns 登録済みの WorldHandler（未登録の場合はエラー）
 */
export function getWorldHandler(
  id: WorldID,
  name?: WorldName,
  container?: WorldContainer
): Failable<WorldHandler> {
  return (
    handlers.get(id) ??
    errorMessage.core.world.invalidWorldId({ id, container, name })
  );
}
