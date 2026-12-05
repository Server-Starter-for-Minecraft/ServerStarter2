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
 * 導入の候補から，ワールドの保存先にあるものと同じ追加コンテンツを除いた一覧を返す
 *
 * 読み込みに失敗したコンテンツと同じものも，導入すると保存先の（壊れた）コンテンツを上書きしてしまうため除く
 *
 * @param candidates 導入の候補（キャッシュされた追加コンテンツ）
 * @param installed ワールドに導入済みの追加コンテンツ
 * @param failed ワールドの保存先で読み込みに失敗した追加コンテンツ
 * @returns 導入の候補のうち，保存先に無いもの（元の順序を保つ）
 */
export function excludeInstalled<T extends Parameters<typeof fileDataKey>[0]>(
  candidates: T[],
  installed: Parameters<typeof fileDataKey>[0][],
  failed: Parameters<typeof fileDataKey>[0][]
): T[] {
  const keys = new Set([...installed, ...failed].map(fileDataKey));
  return candidates.filter((c) => !keys.has(fileDataKey(c)));
}
