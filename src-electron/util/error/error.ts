import { ErrorMessage } from 'app/src-electron/schema/error';
import { errorMessage } from './construct';

export const isValid = <S>(value: ErrorMessage | S): value is S =>
  !isError(value);

export const isError = <S>(value: ErrorMessage | S): value is ErrorMessage =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'error';

/**
 * 捕捉した例外を ErrorMessage に変換する（catch 節で実行することを想定）
 *
 * Error 以外の値が投げられた場合も，その値の型と文字列表現で ErrorMessage にする
 *
 * @param error 捕捉した例外
 * @returns 例外の内容を表す ErrorMessage
 */
export function fromRuntimeError(error: unknown) {
  if (error instanceof Error) {
    return errorMessage.system.runtime({
      type: error.constructor.name,
      message: describeErrorMessage(error),
    });
  }
  return errorMessage.system.runtime({
    type: typeof error,
    message: toText(error),
  });
}

/**
 * 例外として投げられた値を文字列にする
 *
 * オブジェクトを `String()` で文字列にすると，`toString` を持たない（`Object.create(null)`）・
 * `toString` が文字列以外を返すなどの場合に例外を投げ，例外の変換自体が失敗する。
 * そのため，オブジェクトは利用者の定義に依存しない値の種類（`[object Object]` など）で表す
 *
 * @param value 文字列にする値
 * @returns 値の文字列表現
 */
function toText(value: unknown): string {
  if (typeof value === 'object' && value !== null) {
    return Object.prototype.toString.call(value);
  }
  if (typeof value === 'function') return Object.prototype.toString.call(value);
  return String(value);
}

/**
 * 例外の内容を，原因（`cause`）を含めて文字列にする
 *
 * Node.js の `fetch` は通信の失敗を `fetch failed` とだけ伝え，接続の切断・時間切れなどの理由を `cause` に持つため，
 * 原因を含めないと失敗の理由を区別できない（#352）。
 * IPv4 と IPv6 の両方で接続を試みた場合の原因は `AggregateError` になり，メッセージは空で，
 * 理由はエラーコード（`code`）と個々の例外（`errors`）にのみ入るため，それらも含める
 *
 * @param error 例外
 * @param visited たどった例外（原因が循環している場合に止めるため）
 * @returns `メッセージ [コード] (cause: 原因のメッセージ)` の形の文字列
 */
function describeErrorMessage(
  error: Error,
  visited: Set<unknown> = new Set()
): string {
  visited.add(error);
  const describe = (e: unknown) => {
    if (!(e instanceof Error)) return toText(e);
    if (visited.has(e)) return '...';
    return describeErrorMessage(e, visited);
  };

  const code = 'code' in error ? error.code : undefined;
  let message = [error.message, code === undefined ? '' : `[${toText(code)}]`]
    .filter((m) => m !== '')
    .join(' ');
  if (error instanceof AggregateError && error.errors.length > 0) {
    message += ` (errors: ${error.errors.map(describe).join(', ')})`;
  }
  if (error.cause !== undefined) {
    message += ` (cause: ${describe(error.cause)})`;
  }
  return message;
}

/** In Source Testing */
if (import.meta.vitest) {
  describe('fromRuntimeError', () => {
    /** 変換したエラーのメッセージ */
    const messageOf = (error: unknown) => {
      const converted = fromRuntimeError(error);
      return converted.key === 'system.runtime' ? converted.arg.message : '';
    };

    test('入れ子の原因をメッセージに含める', () => {
      const error = new Error('fetch failed', {
        cause: new Error('socket closed', { cause: 'timeout' }),
      });
      expect(messageOf(error)).toBe(
        'fetch failed (cause: socket closed (cause: timeout))'
      );
    });

    test('原因の AggregateError のエラーコードと個々の例外をメッセージに含める', () => {
      // localhost のように IPv4 と IPv6 の両方で接続に失敗した場合，原因のメッセージは空になる
      const refused = (address: string) =>
        Object.assign(new Error(`connect ECONNREFUSED ${address}`), {
          code: 'ECONNREFUSED',
        });
      const aggregate = Object.assign(
        new AggregateError([refused('::1:80'), refused('127.0.0.1:80')], ''),
        { code: 'ECONNREFUSED' }
      );
      const message = messageOf(
        new Error('fetch failed', { cause: aggregate })
      );
      expect(message).toContain('ECONNREFUSED ::1:80');
      expect(message).toContain('ECONNREFUSED 127.0.0.1:80');
      expect(message).toMatch(/^fetch failed \(cause: \[ECONNREFUSED\]/);
    });

    test('文字列にできない値が原因でも，元のエラーのメッセージを残して変換する', () => {
      const error = new Error('outer', { cause: Object.create(null) });
      expect(messageOf(error)).toBe('outer (cause: [object Object])');
      expect(messageOf(Object.create(null))).toBe('[object Object]');
      // toString が文字列に変換できない値を返す場合も，String() は例外を投げる
      const unconvertible = { toString: () => ({}), valueOf: () => ({}) };
      expect(messageOf(new Error('outer', { cause: unconvertible }))).toBe(
        'outer (cause: [object Object])'
      );
      expect(messageOf(new AggregateError([unconvertible], 'aggregate'))).toBe(
        'aggregate (errors: [object Object])'
      );
    });

    test('原因が循環していても止まる', () => {
      const error = new Error('outer');
      error.cause = new Error('inner', { cause: error });
      expect(messageOf(error)).toBe('outer (cause: inner (cause: ...))');
    });
  });
}
