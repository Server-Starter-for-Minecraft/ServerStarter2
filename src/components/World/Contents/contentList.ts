import { fileDataKey } from 'app/src-electron/schema/filedata';

/**
 * 一覧から指定した追加コンテンツを取り除く
 *
 * 名前が同じでも拡張子が異なる（フォルダーとファイルなど）別の追加コンテンツは取り除かない
 *
 * @param list 追加コンテンツの一覧（直接変更する）
 * @param content 取り除く追加コンテンツ
 */
export function removeContent<T extends Parameters<typeof fileDataKey>[0]>(
  list: T[],
  content: T
) {
  const idx = list.findIndex((c) => fileDataKey(c) === fileDataKey(content));
  if (idx >= 0) list.splice(idx, 1);
}

/**
 * 導入の候補から，ワールドに導入済みのものと同じ追加コンテンツを除いた一覧を返す
 *
 * 読み込みに失敗したコンテンツと同じ名前のものは除かない（導入すると，確認の後に読み込めないコンテンツを上書きできる）
 *
 * @param candidates 導入の候補（キャッシュされた追加コンテンツ）
 * @param installed ワールドに導入済みの追加コンテンツ
 * @returns 導入の候補のうち，導入済みでないもの（元の順序を保つ）
 */
export function excludeInstalled<T extends Parameters<typeof fileDataKey>[0]>(
  candidates: T[],
  installed: Parameters<typeof fileDataKey>[0][]
): T[] {
  const keys = new Set(installed.map(fileDataKey));
  return candidates.filter((c) => !keys.has(fileDataKey(c)));
}

/** 追加コンテンツを見分けるための情報（名前と拡張子） */
type ContentKey = Parameters<typeof fileDataKey>[0];

/**
 * 導入しようとする追加コンテンツと同じ名前（と拡張子）のものを，ワールドの一覧から探す
 *
 * @param content 導入しようとする追加コンテンツ
 * @param installed ワールドに導入済みの追加コンテンツ
 * @param failed ワールドで読み込みに失敗した追加コンテンツ
 * @returns 同じ名前のもの（無い一覧は undefined）
 */
export function findSameContents<T extends ContentKey, F extends ContentKey>(
  content: ContentKey,
  installed: T[],
  failed: F[]
): { installed?: T; failed?: F } {
  const key = fileDataKey(content);
  return {
    installed: installed.find((c) => fileDataKey(c) === key),
    failed: failed.find((c) => fileDataKey(c) === key),
  };
}

/**
 * 追加コンテンツを一覧に加える（同じ名前のものは導入済み・読み込みに失敗したものの一覧から外し，置き換える）
 *
 * @param installed ワールドに導入済みの追加コンテンツ（直接変更する）
 * @param failed ワールドで読み込みに失敗した追加コンテンツ（直接変更する）
 * @param content 加える追加コンテンツ
 */
export function replaceContent<T extends ContentKey>(
  installed: T[],
  failed: ContentKey[],
  content: T
) {
  removeContent(installed, content);
  removeContent(failed, content);
  installed.push(content);
}
