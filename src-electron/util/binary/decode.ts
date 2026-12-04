/**
 * バイト列の文字列・JSON への変換
 *
 * BytesData と Path（ファイルの読み込み）の両方から使うため，ロガーなど他の util に依存させない
 * （Path が BytesData に依存すると，Path → BytesData → ロガー → Path と循環する）
 */
import { z } from 'zod';
import { fromRuntimeError, isError } from '../error/error';
import { Failable, safeExec } from '../error/failable';

/**
 * バイト列を文字列に変換する
 *
 * @param data 変換するバイト列
 * @param encoding 文字コード（TextDecoder の指定に従う。既定は utf-8）
 * @returns 変換した文字列（対応していない文字コードの場合はエラー）
 */
export function decodeText(
  data: Uint8Array,
  encoding = 'utf-8'
): Failable<string> {
  return safeExec(() => new TextDecoder(encoding).decode(data));
}

/**
 * バイト列を JSON として読み込み，スキーマで検証する
 *
 * @param data 変換するバイト列
 * @param validator 検証に使うスキーマ
 * @param encoding 文字コード（既定は utf-8）
 * @returns 検証した値（JSON として読めない・スキーマに合わない場合はエラー）
 */
export function decodeJson<T>(
  data: Uint8Array,
  validator: z.ZodType<T>,
  encoding = 'utf-8'
): Failable<T> {
  const text = decodeText(data, encoding);
  if (isError(text)) return text;
  const parsed = safeExec((): unknown => JSON.parse(text));
  if (isError(parsed)) return parsed;
  const result = validator.safeParse(parsed);
  if (!result.success) return fromRuntimeError(result.error);
  return result.data;
}

/** In Source Testing */
if (import.meta.vitest) {
  const encoded = new TextEncoder().encode('{"a":1}');

  test('バイト列を文字列に変換できる', () => {
    expect(decodeText(encoded)).toBe('{"a":1}');
  });

  test('対応していない文字コードはエラーになる', () => {
    expect(isError(decodeText(encoded, 'not-an-encoding'))).toBe(true);
  });

  test('JSON をスキーマで検証して読み込める', () => {
    expect(decodeJson(encoded, z.object({ a: z.number() }))).toEqual({ a: 1 });
  });

  test('JSON として読めない・スキーマに合わない場合はエラーになる', () => {
    const schema = z.object({ a: z.string() });
    expect(isError(decodeJson(encoded, schema))).toBe(true);
    expect(isError(decodeJson(new TextEncoder().encode('{'), schema))).toBe(
      true
    );
  });
}
