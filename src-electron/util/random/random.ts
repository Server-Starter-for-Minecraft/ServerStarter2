import { randomInt as cryptoRandomInt } from 'crypto';
import { Failable, safeExec } from '../error/failable';

/**
 * 暗号論的に安全な乱数で，整数を生成する
 *
 * @param min 最小値（この値を含む）
 * @param max 最大値（この値を含まない）
 * @returns min 以上 max 未満の整数（min・max が安全な整数でない場合や min >= max の場合はエラー）
 */
export function randomInt(min: number, max: number): Failable<number> {
  return safeExec(() => cryptoRandomInt(min, max));
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;
  const { isError } = await import('../error/error');

  test('範囲の中の整数を返す', () => {
    const value = randomInt(10, 20);
    assertOk(value);
    expect(Number.isInteger(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(10);
    expect(value).toBeLessThan(20);
  });

  test('不正な範囲は，例外ではなくエラーを返す', () => {
    expect(isError(randomInt(20, 10))).toBe(true);
    expect(isError(randomInt(0.5, 10))).toBe(true);
  });
}
