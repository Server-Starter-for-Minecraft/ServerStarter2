import {
  UnknownVersion,
  Version,
  VersionType,
} from 'app/src-electron/schema/version';

/** サーバーの画面（GUI）を開かずに起動する引数 */
const NO_GUI_ARG = '--nogui';

/**
 * `--nogui` を認識するようになった最初のバージョン（サーバーの種類ごと）
 *
 * CraftBukkit は 1.15.2 で `nogui` の指定と画面の表示を加えた。それより前のバージョンは画面を開かないが，
 * 知らない引数を受け取ると起動に失敗する（Spigot は `UnrecognizedOptionException` で停止し，PaperMC は使い方を表示して終了する）（#347）。
 * MohistMC は 1.12.2 でも認識するため対象にしない。
 * ここに無い種類は，すべてのバージョンで `--nogui` を認識する
 */
const NO_GUI_SINCE: Partial<Record<Exclude<VersionType, 'unknown'>, string>> = {
  spigot: '1.15.2',
  papermc: '1.15.2',
};

/**
 * `--nogui` を認識しないサーバーの起動の引数から `--nogui` を取り除く
 *
 * @param version 起動するサーバーの種類とバージョン
 * @param args 起動の引数
 * @returns `--nogui` を認識しないサーバーでは取り除いた引数，それ以外は元の引数
 */
export function removeUnsupportedNoGui(
  version: Pick<Exclude<Version, UnknownVersion>, 'type' | 'id'>,
  args: string[]
): string[] {
  const since = NO_GUI_SINCE[version.type];
  if (since === undefined || !isOlderRelease(version.id, since)) return args;
  return args.filter((arg) => arg !== NO_GUI_ARG);
}

/**
 * リリース版のバージョン（`1.12.2` など数字を `.` でつないだもの）同士を比べる
 *
 * @param id 比べるバージョン
 * @param base 基準のバージョン
 * @returns `id` が `base` より古い場合は true（どちらかがリリース版の形式でない場合は false）
 */
function isOlderRelease(id: string, base: string): boolean {
  const parse = (v: string) =>
    /^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : undefined;
  const a = parse(id);
  const b = parse(base);
  if (a === undefined || b === undefined) return false;

  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}

/** In Source Testing */
if (import.meta.vitest) {
  const { asBrand } = await import('app/src-electron/util/zod/brand');
  const { VersionId } = await import('app/src-electron/schema/version');
  const args = ['-jar', 'version.jar', '--nogui'];

  describe('removeUnsupportedNoGui', () => {
    // 1.12.2 の Spigot・PaperMC は `--nogui` を認識せず起動直後に停止する（#347）
    test.each([
      { type: 'spigot', id: '1.12.2' },
      { type: 'papermc', id: '1.12.2' },
      { type: 'papermc', id: '1.15.1' },
    ] as const)('$type $id は `--nogui` を付けない', ({ type, id }) => {
      expect(
        removeUnsupportedNoGui({ type, id: asBrand(VersionId, id) }, args)
      ).toEqual(['-jar', 'version.jar']);
    });

    test.each([
      { type: 'spigot', id: '1.15.2' },
      { type: 'papermc', id: '1.16.5' },
      { type: 'papermc', id: '1.21.10' },
      { type: 'mohistmc', id: '1.12.2' },
      { type: 'vanilla', id: '1.12.2' },
      // リリース版の形式でないバージョンは，新しいバージョンとして扱う
      { type: 'papermc', id: '26.1-snapshot-1' },
    ] as const)('$type $id は `--nogui` を付けたまま', ({ type, id }) => {
      expect(
        removeUnsupportedNoGui({ type, id: asBrand(VersionId, id) }, args)
      ).toEqual(args);
    });
  });
}
