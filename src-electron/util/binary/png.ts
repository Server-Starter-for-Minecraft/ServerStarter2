import sharp, { type Sharp } from 'sharp';
import { isError } from '../error/error';
import { Failable, safeExec, safeExecAsync } from '../error/failable';
import { BytesData } from './bytesData';

/**
 * PNG などの画像データ（sharp で扱う）
 *
 * BytesData から画像への変換はこのクラスで行う（BytesData が Png に依存すると，Png → BytesData と循環するため）
 */
export class Png {
  data: Sharp;
  constructor(data: Sharp) {
    this.data = data;
  }

  /**
   * バイト列を画像として読み込む
   *
   * @param bytes 画像のバイト列
   * @returns 読み込んだ画像
   */
  static async fromBytesData(bytes: BytesData): Promise<Failable<Png>> {
    return safeExec(() => new Png(sharp(bytes.data)));
  }

  /**
   * 切り抜いた画像データを返す
   *
   * @param region 切り抜く範囲
   * @returns 切り抜いた画像（範囲が不正な場合はエラー）
   */
  async crop(region: {
    top: number;
    left: number;
    width: number;
    height: number;
  }): Promise<Failable<Png>> {
    return safeExec(() => new Png(this.data.clone().extract(region)));
  }

  /**
   * 画像をバイト列に変換する
   *
   * @returns 変換したバイト列（画像が壊れている・切り抜く範囲が画像の外にある場合などはエラー）
   */
  async toBeyesData(): Promise<Failable<BytesData>> {
    const buffer = await safeExecAsync(async () => this.data.toBuffer());
    if (isError(buffer)) return buffer;
    return BytesData.fromBuffer(buffer);
  }
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;

  describe('Png', () => {
    const base64uri =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAACXBIWXMAAAsTAAALEwEAmpwYAAAARElEQVR4nGNI9rT5jw3vZRAG0wz4JFEUfNgwAYxBkiAaRQG6JAyDFcAkkCVjwv////XrF5iNUwEIgBWgG4uOwSbgUwAA9rumUIV0HXQAAAAASUVORK5CYII=';

    test('PNG のバイト列を画像として読み込める', async () => {
      const bytes = await BytesData.fromBase64URI(base64uri);
      assertOk(bytes);
      const png = await Png.fromBytesData(bytes);
      assertOk(png);
      // 読み込んだ画像の大きさ（8x8）が分かる
      await expect(png.data.metadata()).resolves.toMatchObject({
        width: 8,
        height: 8,
      });
    });

    test('画像の外を切り抜くと，例外ではなくエラーを返す', async () => {
      const bytes = await BytesData.fromBase64URI(base64uri);
      assertOk(bytes);
      const png = await Png.fromBytesData(bytes);
      assertOk(png);
      const cropped = await png.crop({ top: 4, left: 4, width: 8, height: 8 });
      // 範囲の検査は切り抜く時・変換する時のいずれかで行われる
      const converted = isError(cropped)
        ? cropped
        : await cropped.toBeyesData();
      expect(isError(converted)).toBe(true);
    });
  });
}
