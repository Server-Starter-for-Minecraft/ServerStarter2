import { Failable } from '../schema/error';
import { errorMessage } from './error/construct';
import { isError, isValid } from './error/error';

/** キャッシュが無いことを表す値 */
function notCached() {
  return errorMessage.data.path.loadingFailed({
    type: 'file',
    path: 'cache',
  });
}

/** 成否によらず，与えた Promise の完了を待つ Promise を返す */
async function settled(promise: Promise<unknown>): Promise<void> {
  await Promise.allSettled([promise]);
}

/**
 * 値を安全に読み書きするためのハンドラ
 *
 * - 排他制御により同時に複数の読み書きが発生しないためデータが破損しない
 * - キャッシュにより一度取得したデータを高速で再取得できる
 */
export class CacheableAccessor<T> {
  private getter: () => Promise<Failable<T>>;
  private setter: (value: T) => Promise<Failable<void>>;
  /**
   * 実行中の読み書きの完了（結果は読み書きを呼び出した側で扱うため，完了だけを待つ）
   *
   * 読み書きが reject しても未処理の reject にならないよう，成否によらず完了する Promise にする
   * （reject は読み書きを呼び出した側へ `await` で伝わる）
   */
  private lock: undefined | Promise<void>;
  private value: Failable<T>;

  constructor(
    getter: () => Promise<Failable<T>>,
    setter: (value: T) => Promise<Failable<void>>
  ) {
    this.getter = getter;
    this.setter = setter;
    this.lock = undefined;
    this.value = notCached();
  }

  /**
   * @param options.useCache [default : true] キャッシュデータがある場合それを使用する (高速)
   */
  async get(
    options: { useCache: boolean } = { useCache: true }
  ): Promise<Failable<T>> {
    await this.lock;
    if (options.useCache && isValid(this.value)) return this.value;
    const getting = this.getter();
    this.lock = settled(getting);
    this.value = await getting;
    return this.value;
  }

  /**
   * 値を書き込む
   *
   * 書き込みに成功した場合は，書き込んだ値をキャッシュする。
   * 失敗した場合はキャッシュを破棄し，次の `get` で書き込み先から読み直す
   * （書き込み先の内容が書き込み前の値のままか，途中まで書き込まれたかが分からないため，
   * 書き込み前のキャッシュも書き込めなかった値も保持しない）。
   * setter が reject した場合も同様にキャッシュを破棄し，reject は呼び出し元へ伝える
   *
   * @returns 書き込みに失敗した場合はエラー
   */
  async set(value: T): Promise<Failable<void>> {
    await this.lock;
    // 書き込みの成否が分かるまではキャッシュを使わない（reject した場合も破棄したままにする）
    this.value = notCached();
    const setting = this.setter(value);
    this.lock = settled(setting);
    const written = await setting;
    if (isError(written)) {
      this.value = written;
      return written;
    }
    this.value = value;
    return undefined;
  }
}

/** In Source Testing */
if (import.meta.vitest) {
  /** 書き込みの成否を切り替えられる，メモリ上の書き込み先 */
  function memoryStore(initial: number) {
    const store = { value: initial, fail: false, reads: 0 };
    const accessor = new CacheableAccessor<number>(
      async () => {
        store.reads++;
        return store.value;
      },
      async (value) => {
        if (store.fail) {
          return errorMessage.data.path.creationFailed({
            type: 'file',
            path: 'memory',
          });
        }
        store.value = value;
        return undefined;
      }
    );
    return { store, accessor };
  }

  test('書き込みに成功した場合は，書き込んだ値をキャッシュから返す', async () => {
    const { store, accessor } = memoryStore(1);
    expect(await accessor.set(2)).toBeUndefined();
    expect(await accessor.get()).toBe(2);
    expect(store.reads).toBe(0);
  });

  test('書き込みが reject しても，呼び出し元へ伝わり，キャッシュを破棄して次の読み込みで書き込み先から読み直す', async () => {
    let reads = 0;
    const accessor = new CacheableAccessor<number>(
      async () => {
        reads++;
        return 1;
      },
      async () => Promise.reject(new Error('setter failed'))
    );
    expect(await accessor.get()).toBe(1);

    await expect(accessor.set(2)).rejects.toThrow('setter failed');
    // 完了を待つための Promise が未処理の reject にならない（なれば Vitest が失敗として報告する）
    await new Promise((resolve) => setImmediate(resolve));

    // 書き込み前のキャッシュではなく，書き込み先から読み直す
    expect(await accessor.get()).toBe(1);
    expect(reads).toBe(2);
  });

  test('書き込みに失敗した場合はエラーを返し，次の読み込みで書き込み先から読み直す', async () => {
    const { store, accessor } = memoryStore(1);
    expect(await accessor.get()).toBe(1);

    store.fail = true;
    expect(isError(await accessor.set(2))).toBe(true);

    // 書き込めなかった値ではなく，書き込み先の値を返す
    expect(await accessor.get()).toBe(1);
    expect(store.reads).toBe(2);
  });
}
