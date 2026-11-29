import sharp, { type Sharp } from 'sharp';
import { Failable, safeExec } from '../error/failable';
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

  /** 切り抜いた画像データを返す */
  async crop(region: {
    top: number;
    left: number;
    width: number;
    height: number;
  }) {
    return new Png(this.data.clone().extract(region));
  }

  async toBeyesData() {
    return BytesData.fromBuffer(await this.data.toBuffer());
  }
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;

  describe('Png', () => {
    test('PNG のバイト列を画像として読み込める', async () => {
      const base64uri =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAACXBIWXMAAAsTAAALEwEAmpwYAAAARElEQVR4nGNI9rT5jw3vZRAG0wz4JFEUfNgwAYxBkiAaRQG6JAyDFcAkkCVjwv////XrF5iNUwEIgBWgG4uOwSbgUwAA9rumUIV0HXQAAAAASUVORK5CYII=';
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
  });
}
