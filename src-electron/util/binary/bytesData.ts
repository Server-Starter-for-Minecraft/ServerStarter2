import { createHash } from 'crypto';
import { promises } from 'fs';
import prismarineNbt from 'prismarine-nbt';
import { z } from 'zod';
import { ImageURI } from 'app/src-electron/schema/brands';
import { isError, isValid } from 'app/src-electron/util/error/error';
import { electron } from '../electron/runtime';
import { errorMessage } from '../error/construct';
import { Failable, safeExec, safeExecAsync } from '../error/failable';
import { utilLoggers } from '../utilLogger';
import { asBrand } from '../zod/brand';
import { decodeJson, decodeText } from './decode';
import { Path } from './path';

const loggers = () => utilLoggers().BytesData;

/**
 * 通信の処理を実行し，例外を，どの URL への通信がなぜ失敗したかが分かるエラーにして返す
 *
 * fetch は通信の失敗を `fetch failed` などとだけ伝え，接続の拒否・切断・時間切れなどの理由を `cause` に持つ。
 * safeExecAsync で変換すると `cause` が失われ，失敗の理由を区別できないため，例外を直接受け取って変換する（#352）
 *
 * @param url 通信先の URL
 * @param operation 通信の処理（fetch・応答の本文の受信）
 * @returns 処理の結果（例外が投げられた場合は data.url.requestFailed）
 */
async function safeRequest<T>(
  url: string,
  operation: () => Promise<T>
): Promise<Failable<T>> {
  try {
    return await operation();
  } catch (e) {
    return errorMessage.data.url.requestFailed({
      url,
      message:
        e instanceof Error
          ? `${e.constructor.name}: ${describeRequestError(e)}`
          : `${typeof e}: ${String(e)}`,
    });
  }
}

/**
 * 通信の例外の内容を，原因（`cause`）を含めて文字列にする
 *
 * IPv4 と IPv6 の両方で接続を試みた場合の原因は `AggregateError` になり，メッセージは空で，
 * 理由はエラーコード（`code`）と個々の例外（`errors`）にのみ入るため，それらも含める。
 * 通信の例外の原因は Error であるため，Error 以外の原因はたどらない
 *
 * @param error 例外
 * @param visited 今たどっている経路の例外（原因が循環している場合に止めるため）
 * @returns `メッセージ [コード] (cause: 原因のメッセージ)` の形の文字列
 */
function describeRequestError(
  error: Error,
  visited: Set<Error> = new Set()
): string {
  visited.add(error);
  const describe = (e: Error) =>
    visited.has(e) ? '...' : describeRequestError(e, visited);

  const code =
    'code' in error && typeof error.code === 'string' ? error.code : undefined;
  let message = [error.message, code === undefined ? '' : `[${code}]`]
    .filter((m) => m !== '')
    .join(' ');
  if (error instanceof AggregateError) {
    const errors = error.errors.filter((e) => e instanceof Error);
    if (errors.length > 0) {
      message += ` (errors: ${errors.map(describe).join(', ')})`;
    }
  }
  if (error.cause instanceof Error) {
    message += ` (cause: ${describe(error.cause)})`;
  }
  // 循環ではなく，同じ例外が別の経路（errors と cause など）に現れた場合は省略しない
  visited.delete(error);
  return message;
}

/**
 * Electron上ではChromiumのネットワークスタック(net.fetch)を使用する
 * (ホストごとの同時接続数制限やシステムのプロキシ設定が適用される)
 * テスト環境などElectron外で実行される場合は標準のfetchを使用する
 */
const fetchURL = async (url: string, init?: RequestInit) =>
  // 通信の失敗（例外）は，URL と原因を含むエラーに変換する
  safeRequest(url, async () =>
    electron ? electron.net.fetch(url, init) : fetch(url, init)
  );

export type Hash = {
  type: 'sha1' | 'md5' | 'sha256';
  value: string;
};

/** BlobやFile等のBytesデータのクラス */
export class BytesData {
  data: Buffer;
  private constructor(data: Buffer) {
    this.data = data;
  }

  /** URLからデータを取得. ステータスコードが200でない場合はすべてエラーとみなす */
  static async fromURL(
    url: string,
    hash: Hash | undefined = undefined,
    headers?: { [key in string]: string }
  ): Promise<Failable<BytesData>> {
    const logger = loggers().fromURL({ url, hash });
    logger.trace('start');

    const res = await fetchURL(url, { headers });
    if (isError(res)) {
      logger.error(res);
      return res;
    }
    if (res.status !== 200) {
      logger.error({ status: res.status, statusText: res.statusText });
      return errorMessage.data.url.fetch({
        url: url,
        status: res.status,
        statusText: res.statusText,
      });
    }
    // 応答の本文の受信の途中で通信が切れた場合も，どの URL かと原因を残す
    const buffer = await safeRequest(url, async () =>
      Buffer.from(await res.arrayBuffer())
    );
    if (isError(buffer)) {
      logger.error(buffer);
      return buffer;
    }
    const result = new BytesData(buffer);

    if (hash === undefined) {
      logger.trace('success');
      return result;
    }
    const calcHash = await result.hash(hash.type);
    if (isError(calcHash)) {
      logger.error(calcHash);
      return calcHash;
    }
    if (hash.value === calcHash) {
      logger.trace('success');
      return result;
    }

    logger.error('hash value mismatch', {
      expected: hash.value,
      calculated: calcHash,
    });
    return errorMessage.data.hashNotMatch({
      hashtype: hash.type,
      type: 'url',
      path: url,
    });
  }

  static async fromPath(
    path: Path,
    hash: Hash | undefined = undefined
  ): Promise<Failable<BytesData>> {
    const logger = loggers().fromPath({
      path: path.path,
      hash,
    });
    logger.trace('start');

    // ファイルが存在しない・読み込めない場合はエラー
    const buffer = await path.readBuffer();
    if (isError(buffer)) {
      logger.error(buffer);
      return buffer;
    }
    const data = new BytesData(buffer);
    if (hash === undefined) {
      logger.trace('success');
      return data;
    }

    const calcHash = await data.hash(hash.type);
    if (isError(calcHash)) {
      logger.error(calcHash);
      return calcHash;
    }
    if (hash.value === calcHash) {
      logger.trace('success');
      return data;
    }
    const msg = `hash value unmatch expected: ${hash} calculated: ${calcHash}`;
    logger.error(msg);
    return errorMessage.data.hashNotMatch({
      hashtype: hash.type,
      type: 'file',
      path: path.path,
    });
  }

  /** utf-8の形式でByteDataに変換 */
  static async fromText(text: string): Promise<Failable<BytesData>> {
    const buffer = safeExec(() => Buffer.from(new TextEncoder().encode(text)));
    if (isError(buffer)) return buffer;
    return new BytesData(buffer);
  }

  /** base64の形式でByteDataに変換 */
  static async fromBase64(base64: string): Promise<Failable<BytesData>> {
    const buffer = safeExec(() => Buffer.from(base64, 'base64'));
    if (isError(buffer)) return buffer;
    return new BytesData(buffer);
  }

  /** base64の形式でByteDataに変換 */
  static async fromBuffer(buffer: Buffer): Promise<Failable<BytesData>> {
    return new BytesData(buffer);
  }

  /**
   * TODO: ファイルに出力
   */
  async write(
    path: string,
    executable?: boolean,
    encoding?: BufferEncoding
  ): Promise<Failable<void>> {
    const logger = loggers().write({ path });
    logger.trace('start');
    const settings: { encoding?: BufferEncoding; mode?: number } = {};
    // 実行権限を与えて保存
    if (executable) {
      settings.mode = 0o755;
    }
    if (encoding) {
      settings.encoding = encoding;
    }
    const written = await safeExecAsync(async () =>
      promises.writeFile(path, new Uint8Array(this.data), settings)
    );
    if (isError(written)) {
      logger.error(written);
      return errorMessage.data.path.creationFailed({
        type: 'file',
        path: path,
      });
    }
    logger.trace('success');
  }
  /**
   * 非推奨
   *
   * fromPathOrUrl/fromUrlOrPathを使用すること
   *
   * @param path
   * @param url
   * @param hash undefined データの整合性チェックのためのsha1ハッシュ値
   * @param prioritizeUrl true Urlにアクセスできなかった場合のみローカルのデータを参照する
   * @param updateLocal true Urlにアクセス出来た場合ローカルのデータを更新する
   * @param compareHashOnFetch true URLアクセス時にhash値を比較するかどうか
   * @returns
   */

  static async fromPathOrUrl(
    path: Path,
    url: string,
    hash: Hash | undefined = undefined,
    compareHashOnFetch = true,
    headers?: { [key in string]: string },
    executable?: boolean
  ): Promise<Failable<BytesData>> {
    const remoteHash = compareHashOnFetch ? hash : undefined;
    let data = await BytesData.fromPath(path, hash);
    if (isValid(data)) {
      return data;
    }

    data = await BytesData.fromURL(url, remoteHash, headers);
    if (isError(data)) {
      return data;
    }

    // 取得したデータをローカルに保存する（保存できなくても取得したデータは使えるため，失敗はログに残すのみとする）
    const made = await path.parent().mkdir(true);
    const written = isError(made)
      ? made
      : await data.write(path.path, executable);
    if (isError(written))
      loggers().fromPathOrUrl({ path: path.path }).warn(written);
    return data;
  }

  static async fromUrlOrPath(
    path: Path,
    url: string,
    hash: Hash | undefined = undefined,
    compareHashOnFetch = true,
    headers?: { [key in string]: string },
    executable?: boolean
  ): Promise<Failable<BytesData>> {
    const remoteHash = compareHashOnFetch ? hash : undefined;
    const data = await BytesData.fromURL(url, remoteHash, headers);
    if (isValid(data)) {
      // 取得したデータをローカルに保存する（保存できなくても取得したデータは使えるため，失敗はログに残すのみとする）
      const made = await path.parent().mkdir(true);
      const written = isError(made)
        ? made
        : await data.write(path.path, executable);
      if (isError(written)) {
        loggers().fromUrlOrPath({ path: path.path }).warn(written);
      }
      return data;
    }
    // 取得できなかった場合はローカルのデータを使う（取得の失敗はログに残す）
    loggers().fromUrlOrPath({ url }).warn(data);
    const result = await BytesData.fromPath(path, hash);
    return result;
  }

  /** data:{mimetype};base64,... の形式でデコード
   *
   * mimetypeの例 "image/png"
   */
  static async fromBase64URI(uri: string): Promise<Failable<BytesData>> {
    const regex =
      /^data:[0-9A-Za-z!#$%&'*+\.^_`|~/-]+;base64,([A-Za-z0-9+/]+=*)$/;
    const match = uri.match(regex);

    if (match === null) return errorMessage.value.base64URI({ value: uri });

    return this.fromBase64(match[1]);
  }

  // /** objectをJavaNBTの形でエンコード */
  // static async fromNbtData(
  //   data: object,
  //   compression?: 'deflate' | 'deflate-raw' | 'gzip' | null
  // ): Promise<Failable<BytesData>> {
  //   try {
  //     const result = await (
  //       await nbt
  //     ).write(data, {
  //       endian: 'big',
  //       compression: compression,
  //     });
  //     return new BytesData(result.buffer);
  //   } catch (e) {
  //     return fromRuntimeError(e);
  //   }
  // }

  /**
   * バイト列のハッシュ値を計算する
   *
   * @param algorithm ハッシュのアルゴリズム
   * @returns ハッシュ値（16進数の文字列）。計算できない場合はエラー
   */
  async hash(algorithm: 'sha1' | 'sha256' | 'md5'): Promise<Failable<string>> {
    return safeExec(() =>
      createHash(algorithm).update(Uint8Array.from(this.data)).digest('hex')
    );
  }

  /**
   * バイト列を文字列に変換する
   *
   * @param encoding 文字コード（TextDecoder の指定に従う。既定は utf-8）
   * @returns 変換した文字列（対応していない文字コードの場合はエラー）
   */
  async text(encoding = 'utf-8'): Promise<Failable<string>> {
    return decodeText(this.data, encoding);
  }

  /** Zod型定義によってパースしたJSONオブジェクトを返す */
  async json<T>(
    validator: z.ZodType<T>,
    encoding = 'utf-8'
  ): Promise<Failable<T>> {
    return decodeJson(this.data, validator, encoding);
  }

  /**
   * バイト列をjava NBTに変換
   *
   * @returns NBT の内容（形式は検証していないため，使う側でスキーマで検証する）
   */
  async nbt(): Promise<Failable<unknown>> {
    return safeExecAsync(async (): Promise<unknown> => {
      const nbt = prismarineNbt;
      const result = await nbt.parse(this.data, 'big');
      return nbt.simplify(result.parsed);
    });
  }

  /** data:{mimetype};base64,... の形式でエンコード
   *
   * mimetypeの例 "image/png"
   */
  async encodeURI(mimetype: string): Promise<ImageURI> {
    // Bufferからbase64に変換
    const base64uri = this.data.toString('base64');
    return asBrand(ImageURI, `data:${mimetype};base64,${base64uri}`);
  }

  arrayBuffer() {
    const arrayBuffer = new ArrayBuffer(this.data.length);
    const view = new Uint8Array(arrayBuffer);
    for (let i = 0; i < this.data.length; ++i) {
      view[i] = this.data[i];
    }
    return arrayBuffer;
  }
}

/** In Source Testing */
if (import.meta.vitest) {
  // アサーション関数は型注釈のある名前でしか呼べないため，型を明示して取り出す
  const assertions = await import('app/test/util/assert');
  const assertOk: typeof assertions.assertOk = assertions.assertOk;

  describe('BytesData', async () => {
    const { Path } = await import('./path');
    const path = await import('path');

    // 一時使用フォルダを初期化
    const workPath = new Path(__dirname).child(
      'work',
      path.basename(__filename, '.ts')
    );
    await workPath.emptyDir();
    // テストファイルのパス
    const testPath = new Path(__dirname).child('archive', 'test', 'sample.txt');

    // URLからの取得はローカルHTTPサーバーで検証する(外部サービスの状態にテスト結果を左右させない)
    const returnObj = {
      userId: 1,
      id: 1,
      title: 'delectus aut autem',
      completed: false,
    };
    const ReturnType = z.object({
      userId: z.number(),
      id: z.number(),
      title: z.string(),
      completed: z.boolean(),
    });
    const { startLocalServer } = await import('app/test/util/localServer');
    const server = await startLocalServer({
      '/todos/1': {
        body: JSON.stringify(returnObj),
        contentType: 'application/json',
      },
      '/text': { body: 'test' },
      '/server-error': { status: 500, body: 'error' },
    });
    afterAll(async () => server.close());
    const url = server.url('/todos/1');

    test('from', async () => {
      // テキスト
      const text = 'test';
      const data = await BytesData.fromText(text);
      assertOk(data);
      await expect(data.text()).resolves.toBe(text);

      // Base64
      const base64 = 'dGVzdA==';
      const data2 = await BytesData.fromBase64(base64);
      assertOk(data2);
      await expect(data2.text()).resolves.toBe(text);

      // Base64(Png)
      const base64uri =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAACXBIWXMAAAsTAAALEwEAmpwYAAAARElEQVR4nGNI9rT5jw3vZRAG0wz4JFEUfNgwAYxBkiAaRQG6JAyDFcAkkCVjwv////XrF5iNUwEIgBWgG4uOwSbgUwAA9rumUIV0HXQAAAAASUVORK5CYII=';
      const data4 = await BytesData.fromBase64URI(base64uri);
      assertOk(data4);
      assertOk(await data4.write(workPath.child('sample.png').path));
      await expect(data4.encodeURI('image/png')).resolves.toBe(base64uri);

      // URL
      const data3 = await BytesData.fromURL(url);
      assertOk(data3);
      await expect(data3.json(ReturnType)).resolves.toMatchObject(returnObj);

      // ステータスコードが200以外の場合はエラー
      const data5 = await BytesData.fromURL(server.url('/server-error'));
      expect(isError(data5)).toBe(true);
      const data6 = await BytesData.fromURL(server.url('/not-found'));
      expect(isError(data6)).toBe(true);
    });

    test('対応していない文字コードで文字列にすると，例外ではなくエラーを返す', async () => {
      const data = await BytesData.fromText('test');
      assertOk(data);
      expect(isError(await data.text('not-an-encoding'))).toBe(true);
    });

    test('fromPathOrUrl', async () => {
      const invalidPath = workPath.child('invalid.txt');
      const invalidPath2 = workPath.child('invalid2.txt');

      // Pathがある場合はURLよりもPathが優先される
      const data = await BytesData.fromPathOrUrl(testPath, url);
      assertOk(data);
      await expect(data.text()).resolves.toBe('Hello World!');

      // Pathがない場合はPathよりもURLが優先され，PathにURLの内容が書き込まれる
      const data2 = await BytesData.fromPathOrUrl(invalidPath, url);
      assertOk(data2);
      await expect(data2.json(ReturnType)).resolves.toMatchObject(returnObj);
      await expect(invalidPath.readJson(ReturnType)).resolves.toMatchObject(
        returnObj
      );

      // URLから優先して情報を取得し，ない場合はPathから取得する
      const data3 = await BytesData.fromUrlOrPath(invalidPath2, url);
      assertOk(data3);
      await expect(data3.json(ReturnType)).resolves.toMatchObject(returnObj);
      await expect(invalidPath2.readJson(ReturnType)).resolves.toMatchObject(
        returnObj
      );

      // URLが無効な場合はPathから取得する
      const data4 = await BytesData.fromUrlOrPath(testPath, 'invalid.url.com');
      assertOk(data4);
      await expect(data4.text()).resolves.toBe('Hello World!');
    });

    test('hash', async () => {
      const text = 'test';
      const sha1 = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';
      const data = await BytesData.fromText(text);
      assertOk(data);
      await expect(data.hash('sha256')).resolves.toBe(
        '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
      );
      await expect(data.hash('sha1')).resolves.toBe(sha1);
      await expect(data.hash('md5')).resolves.toBe(
        '098f6bcd4621d373cade4e832627b4f6'
      );

      // URLから取得したデータのハッシュ値が一致する場合は取得に成功する
      const bytes = await BytesData.fromURL(server.url('/text'), {
        type: 'sha1',
        value: sha1,
      });
      assertOk(bytes);

      // ハッシュ値が一致しない場合はエラー
      const mismatch = await BytesData.fromURL(server.url('/text'), {
        type: 'sha1',
        value: '0000000000000000000000000000000000000000',
      });
      expect(isError(mismatch)).toBe(true);
    });

    test('通信そのものに失敗した場合は，URL と失敗の原因をエラーに含める', async () => {
      // 使われていないポート（一度開いて閉じる）へ接続し，接続を拒否させる
      const { createServer } = await import('node:net');
      const probe = createServer();
      await new Promise<void>((resolve) => probe.listen(0, resolve));
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      await new Promise((resolve) => probe.close(resolve));
      const url = `http://127.0.0.1:${port}/closed`;

      const res = await BytesData.fromURL(url);
      // 失敗の理由（接続の拒否）が，fetch の例外の原因（cause）から取り出されている（#352）
      expect(res).toMatchObject({
        key: 'data.url.requestFailed',
        arg: { url },
      });
      expect(JSON.stringify(res)).toContain('ECONNREFUSED');
    });

    test('応答の本文の受信の途中で通信が切れた場合も，URL をエラーに含める', async () => {
      // 応答の先頭（HTTP 200）を返した後，本文の途中で接続を切るサーバー
      const { createServer } = await import('node:http');
      const server = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Length': '100' });
        res.write('partial', () => res.socket?.destroy());
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve)
      );
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/partial`;

      const res = await BytesData.fromURL(url);
      await new Promise((resolve) => server.close(resolve));

      expect(res).toMatchObject({
        key: 'data.url.requestFailed',
        arg: { url },
      });
    });
  });

  describe('通信の失敗の変換', () => {
    const url = 'https://example.com/';
    /** 例外を投げる通信の処理を変換したエラーのメッセージ */
    const messageOf = async (error: unknown) => {
      const converted = await safeRequest(url, async () => {
        throw error;
      });
      return isError(converted) && converted.key === 'data.url.requestFailed'
        ? converted.arg.message
        : undefined;
    };

    test('入れ子の原因をメッセージに含める', async () => {
      const error = new TypeError('fetch failed', {
        cause: new Error('socket closed', { cause: new Error('timeout') }),
      });
      expect(await messageOf(error)).toBe(
        'TypeError: fetch failed (cause: socket closed (cause: timeout))'
      );
    });

    test('原因の AggregateError のエラーコードと個々の例外をメッセージに含める', async () => {
      // localhost のように IPv4 と IPv6 の両方で接続に失敗した場合，原因のメッセージは空になる
      const refused = (address: string) =>
        Object.assign(new Error(`connect ECONNREFUSED ${address}`), {
          code: 'ECONNREFUSED',
        });
      const aggregate = Object.assign(
        new AggregateError([refused('::1:80'), refused('127.0.0.1:80')], ''),
        { code: 'ECONNREFUSED' }
      );
      const message = await messageOf(
        new TypeError('fetch failed', { cause: aggregate })
      );
      expect(message).toContain('ECONNREFUSED ::1:80');
      expect(message).toContain('ECONNREFUSED 127.0.0.1:80');
      expect(message).toMatch(
        /^TypeError: fetch failed \(cause: \[ECONNREFUSED\]/
      );
    });

    test('原因が循環していても止まる', async () => {
      const error = new Error('outer');
      error.cause = new Error('inner', { cause: error });
      expect(await messageOf(error)).toBe(
        'Error: outer (cause: inner (cause: ...))'
      );
    });
  });
}
