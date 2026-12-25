import { assertOk } from 'app/test/util/assert';
import { promises } from 'fs';
import fs from 'fs-extra';
import { c } from 'tar';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from 'vitest';
import { GroupProgressor } from 'app/src-electron/common/progress';
import { api, setBackAPI } from 'app/src-electron/core/api';
import { WorldContainer, WorldName } from 'app/src-electron/schema/brands';
import { ProgressMessage } from 'app/src-electron/schema/progressMessage';
import { Remote } from 'app/src-electron/schema/remote';
import { ServerStartNotification } from 'app/src-electron/schema/server';
import { ServerProperties } from 'app/src-electron/schema/serverproperty';
import { SystemSettings } from 'app/src-electron/schema/system';
import { WorldEdited } from 'app/src-electron/schema/world';
import { Path } from 'app/src-electron/util/binary/path';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { isError } from 'app/src-electron/util/error/error';
import { Failable } from 'app/src-electron/util/error/failable';
import { getCurrentTimestamp } from 'app/src-electron/util/timestamp';
import type { RunRebootableServer } from '../server/server';
import { serverJsonFile } from './files/json';
import { serverPropertiesFile } from './files/properties';
import { WorldHandler } from './handler';

const NGROK_TOKEN = 'dummy-token';

/** 起動したサーバー（疑似）の一覧 */
const servers: FakeServer[] = [];

/**
 * 実際のサーバーは起動準備（Jarの準備やEulaへの同意など）が済んでからserver.propertiesを読み込むため，
 * 読み込むタイミング（boot）と終了するタイミング（stop）をテストから制御できる疑似サーバー
 */
type FakeServer = {
  /** 起動時にフロントエンドへ通知されるポート番号等の情報 */
  notification: ServerStartNotification;
  /** サーバーがserver.propertiesを読み込んで起動する */
  boot: () => Promise<ServerProperties>;
  /** サーバーを終了する（引数を指定した場合は異常終了） */
  stop: (result?: Failable<undefined>) => void;
  /** サーバーの実行処理が例外で終了する */
  crash: (error: Error) => void;
};

vi.mock('../server/server', () => ({
  runRebootableServer: vi.fn(
    (
      cwdPath: Path,
      _id: unknown,
      _settings: unknown,
      _progress: unknown,
      notification: ServerStartNotification
    ): RunRebootableServer => {
      let stop: FakeServer['stop'] = () => {};
      let crash: FakeServer['crash'] = () => {};
      const promise = new Promise<Failable<undefined>>((resolve, reject) => {
        stop = (result) => resolve(result);
        crash = (error) => reject(error);
      });
      servers.push({
        notification,
        boot: async () => {
          const props = await serverPropertiesFile.load(cwdPath);
          if (isError(props))
            throw new Error('failed to load server.properties');
          return props;
        },
        stop,
        crash,
      });
      return Object.assign(promise, {
        runCommand: vi.fn(async () => {}),
        reboot: vi.fn(async () => {}),
      });
    }
  ),
}));

vi.mock('../server/setup/ngrok', () => ({
  runNgrok: vi.fn(async (_token: string, port: number) => ({
    url: () => `tcp://0.tcp.jp.ngrok.io:${port}`,
  })),
  closeNgrok: vi.fn(async () => {}),
}));

/** テストから切り替える自動シャットダウンの設定 */
const autoShutDownSetting = vi.hoisted(() => ({ enabled: false }));

vi.mock('../stores/system', () => ({
  getSystemSettings: vi.fn(async () => {
    const settings = SystemSettings.parse({ container: [] });
    settings.user.ngrokToken = NGROK_TOKEN;
    settings.user.autoShutDown = autoShutDownSetting.enabled;
    return settings;
  }),
}));

// テストの実行環境（PC）を実際にシャットダウンしないよう差し替える
vi.mock('../../lifecycle/exit', () => ({
  closeServerStarterAndShutDown: vi.fn(async () => {}),
}));

// ファイルのロックなどによる圧縮の失敗を再現できるようにする（既定では実際に圧縮する）
vi.mock('tar', async (importOriginal) => {
  const original = await importOriginal<typeof import('tar')>();
  return { ...original, c: vi.fn(original.c) };
});

const { runNgrok, closeNgrok } = await import('../server/setup/ngrok');
const { closeServerStarterAndShutDown } = await import('../../lifecycle/exit');

const workPath = new Path(__dirname).child('work', 'handler');
const container = WorldContainer.parse(workPath.absolute().path);
let worldIdx = 0;

/** ユーザーが設定したポート番号 */
const USER_PORT = 25570;

/**
 * 指定した進捗の表示で例外を投げる進捗（フロントエンドへの進捗の通知の失敗などを再現する）
 *
 * `subtitle` は副題の表示を，`deleteTitle` は表題の表示の削除を，指定したメッセージのときに失敗させる
 */
class FailingProgressor extends GroupProgressor {
  constructor(
    private readonly failOn: {
      subtitle?: ProgressMessage['key'];
      deleteTitle?: ProgressMessage['key'];
    }
  ) {
    super();
  }

  subtitle(subtitle: ProgressMessage) {
    if (subtitle.key === this.failOn.subtitle) {
      throw new Error('failed to send progress');
    }
    return super.subtitle(subtitle);
  }

  title(title: ProgressMessage) {
    const titleProgressor = super.title(title);
    if (title.key === this.failOn.deleteTitle) {
      titleProgressor.delete = () => {
        throw new Error('failed to send progress');
      };
    }
    return titleProgressor;
  }
}

/** テスト用のワールドを作成する */
async function createWorld(useNgrok: boolean) {
  const name = WorldName.parse(`world${worldIdx++}`);
  const id = WorldHandler.register(name, container);
  const handler = WorldHandler.get(id);
  if (isError(handler)) throw new Error('failed to register world');

  const world: WorldEdited = {
    name,
    container,
    id,
    version: {
      type: 'vanilla',
      id: '1.20.4',
      release: true,
    } as WorldEdited['version'],
    using: false,
    remote: undefined,
    last_date: getCurrentTimestamp(true),
    last_user: undefined,
    memory: { size: 2, unit: 'GB' },
    javaArguments: undefined,
    properties: ServerProperties.parse({
      'server-port': USER_PORT.toString(),
      'query.port': USER_PORT.toString(),
    }),
    players: [],
    additional: { datapacks: [], plugins: [], mods: [] },
    ngrok_setting: { use_ngrok: useNgrok },
  };
  const created = await handler.create(world);
  if (isError(created.value)) throw new Error('failed to create world');

  return { handler, world };
}

/** 疑似サーバーが起動されるまで待機する */
async function waitServerLaunched(count: number) {
  await vi.waitFor(() => expect(servers.length).toBe(count), {
    timeout: 5000,
  });
  return servers[count - 1];
}

/** ワールドのserver.propertiesを読み込む */
async function loadProperties(handler: WorldHandler) {
  const props = await serverPropertiesFile.load(handler.getSavePath());
  if (isError(props)) throw new Error('failed to load server.properties');
  return props;
}

/** server.propertiesのポート番号をユーザーの設定値として変更したワールドを返す */
function changeUserPort(world: WorldEdited, port: number): WorldEdited {
  if (isError(world.properties)) throw new Error('invalid properties');
  return {
    ...world,
    properties: { ...world.properties, 'server-port': port },
  };
}

describe('WorldHandler サーバー起動時のポート番号', () => {
  beforeAll(async () => {
    await workPath.emptyDir();
  });
  beforeEach(() => {
    servers.length = 0;
    vi.mocked(runNgrok).mockClear();
  });
  afterEach(() => {
    // テストが失敗した場合でも実行中の疑似サーバーを終了させる
    servers.forEach((s) => s.stop());
  });

  test('Ngrokを利用しない場合はユーザーが設定したポート番号で起動する', async () => {
    const { handler } = await createWorld(false);

    const running = handler.run(new GroupProgressor());
    const server = await waitServerLaunched(1);

    const booted = await server.boot();
    expect(booted['server-port']).toBe(USER_PORT);
    expect(runNgrok).not.toHaveBeenCalled();

    server.stop();
    const result = await running;
    assertOk(result.value);
  });

  test('Ngrok利用時は起動直後に保存が行われても，Ngrokが転送するポート番号で起動する', async () => {
    const { handler, world } = await createWorld(true);

    // 起動ボタンを押した直後にフロントエンドから保存が要求された状況
    const running = handler.run(new GroupProgressor());
    const saving = handler.save(world);

    const server = await waitServerLaunched(1);
    await saving;

    // Ngrokが転送するポート番号（フロントエンドに通知されるポート番号）で起動している
    const booted = await server.boot();
    expect(runNgrok).toHaveBeenCalledWith(
      NGROK_TOKEN,
      server.notification.port,
      undefined
    );
    expect(booted['server-port']).toBe(server.notification.port);

    server.stop();
    await running;
  });

  test('サーバーがserver.propertiesを読み込む前に保存が行われても，Ngrokが転送するポート番号で起動する', async () => {
    const { handler, world } = await createWorld(true);

    const running = handler.run(new GroupProgressor());
    // サーバーの起動準備中（Jarの準備中など）に保存が行われた状況
    const server = await waitServerLaunched(1);
    await handler.save(world);

    // Ngrokが転送するポート番号（フロントエンドに通知されるポート番号）で起動している
    const booted = await server.boot();
    expect(runNgrok).toHaveBeenCalledWith(
      NGROK_TOKEN,
      server.notification.port,
      undefined
    );
    expect(booted['server-port']).toBe(server.notification.port);

    server.stop();
    await running;
  });

  test('サーバー終了後はユーザーが設定したポート番号に戻り，実行中に変更した値も反映される', async () => {
    const { handler, world } = await createWorld(true);

    const running = handler.run(new GroupProgressor());
    const server = await waitServerLaunched(1);

    // 実行中にユーザーがポート番号を変更
    const CHANGED_PORT = 25580;
    const saved = await handler.save(changeUserPort(world, CHANGED_PORT));
    // フロントエンドにはユーザーが設定した値を返す
    expect(saved.value).toMatchObject({
      properties: { 'server-port': CHANGED_PORT },
    });
    // 実行中に再読み込みした場合もユーザーが設定した値を返す
    const loaded = await handler.load();
    expect(loaded.value).toMatchObject({
      properties: { 'server-port': CHANGED_PORT },
    });

    server.stop();
    const result = await running;

    // 戻り値のワールドとserver.propertiesの両方がユーザーの設定値になっている
    expect(result.value).toMatchObject({
      properties: { 'server-port': CHANGED_PORT },
    });
    expect((await loadProperties(handler))['server-port']).toBe(CHANGED_PORT);
  });

  test('サーバーが異常終了した場合もユーザーが設定したポート番号に戻る', async () => {
    const { handler } = await createWorld(true);

    const running = handler.run(new GroupProgressor());
    const server = await waitServerLaunched(1);

    server.stop(
      errorMessage.system.subprocess({
        processPath: 'java',
        args: [],
        exitcode: 1,
      })
    );
    const result = await running;

    expect(isError(result.value)).toBe(true);
    expect((await loadProperties(handler))['server-port']).toBe(USER_PORT);
  });

  test('Ngrokの起動に失敗した場合はサーバーを起動せず，再度起動できる', async () => {
    const { handler } = await createWorld(true);

    vi.mocked(runNgrok).mockResolvedValueOnce(
      errorMessage.lib.ngrok.unknown({ message: 'failed' })
    );
    const failed = await handler.run(new GroupProgressor());

    expect(isError(failed.value)).toBe(true);
    expect(servers.length).toBe(0);
    expect((await loadProperties(handler))['server-port']).toBe(USER_PORT);

    // 失敗後に改めて起動できる
    const running = handler.run(new GroupProgressor());
    const server = await waitServerLaunched(1);
    server.stop();
    const result = await running;
    assertOk(result.value);
  });

  /** 書き込む内容（文字列・バイト列のどちらで渡されても）を文字列として返す */
  const writtenText = (data: unknown) =>
    typeof data === 'string'
      ? data
      : data instanceof Uint8Array
        ? new TextDecoder().decode(data)
        : '';

  test('Ngrokの起動に失敗し，ポート番号を戻せなかった場合はその失敗も返す', async () => {
    const { handler } = await createWorld(true);

    const ngrokError = errorMessage.lib.ngrok.unknown({ message: 'failed' });
    vi.mocked(runNgrok).mockResolvedValueOnce(ngrokError);
    // ユーザーが設定したポート番号の書き戻し（server.properties の書き込み）だけが失敗する状況
    const originalWriteFile = promises.writeFile.bind(promises);
    const writeSpy = vi
      .spyOn(promises, 'writeFile')
      .mockImplementation(async (file, data, options) =>
        String(file).endsWith('server.properties') &&
        writtenText(data).includes(`server-port=${USER_PORT}`)
          ? Promise.reject(
              Object.assign(new Error('EACCES'), { code: 'EACCES' })
            )
          : originalWriteFile(file, data, options)
      );

    try {
      const failed = await handler.run(new GroupProgressor());
      // 起動に失敗した原因（Ngrokのエラー）を返しつつ，書き戻しの失敗も伝える
      expect(failed.value).toEqual(ngrokError);
      const writeErrors = failed.errors.filter(
        (e) => e.key === 'data.path.creationFailed'
      );
      expect(writeErrors).toHaveLength(1);
      expect(writeErrors[0]?.arg).toHaveProperty(
        'path',
        expect.stringContaining('server.properties')
      );
    } finally {
      writeSpy.mockRestore();
    }
  });

  test('起動準備の途中で例外が発生した場合も，Ngrokを終了しポート番号を戻して再度起動できる', async () => {
    const { handler } = await createWorld(true);
    vi.mocked(closeNgrok).mockClear();
    // Ngrokの起動後に行われる準備処理で例外が発生した状況
    // （Ngrokの起動後のいずれかの処理であればよく，ここでは最初に行う設定の保存の進捗の表示で発生させる）
    const failed = await handler.run(
      new FailingProgressor({ subtitle: 'server.local.savingSettingFiles' })
    );

    expect(isError(failed.value)).toBe(true);
    expect(servers.length).toBe(0);
    expect(closeNgrok).toHaveBeenCalledTimes(1);
    expect((await loadProperties(handler))['server-port']).toBe(USER_PORT);

    // 実行中のまま残らず，改めて起動できる
    const running = handler.run(new GroupProgressor());
    const server = await waitServerLaunched(1);
    server.stop();
    assertOk((await running).value);
  });

  test('起動準備中の進捗表示で例外が発生しても，サーバーが管理できない状態で起動したまま残らない', async () => {
    const { handler } = await createWorld(true);
    // 起動直前のフロントエンドへの進捗の通知（起動準備の表示の削除）が失敗する状況
    const failed = await handler.run(
      new FailingProgressor({ deleteTitle: 'server.run.before.title' })
    );

    expect(isError(failed.value)).toBe(true);
    expect(servers.length).toBe(0);
    expect((await loadProperties(handler))['server-port']).toBe(USER_PORT);

    // 改めて起動できる
    const running = handler.run(new GroupProgressor());
    const server = await waitServerLaunched(1);
    server.stop();
    assertOk((await running).value);
  });

  test('サーバーの実行処理が例外で終了した場合も，ポート番号を戻して再度起動できる', async () => {
    const { handler } = await createWorld(true);

    const running = handler.run(new GroupProgressor());
    const server = await waitServerLaunched(1);
    server.crash(new Error('unexpected error'));

    const result = await running;
    expect(isError(result.value)).toBe(true);
    expect((await loadProperties(handler))['server-port']).toBe(USER_PORT);

    // 実行中のまま残らず，改めて起動できる
    const rerun = handler.run(new GroupProgressor());
    const server2 = await waitServerLaunched(2);
    server2.stop();
    assertOk((await rerun).value);
  });

  test('Ngrokの終了に失敗しても，ポート番号を戻して終了する', async () => {
    const { handler } = await createWorld(true);
    vi.mocked(closeNgrok).mockRejectedValueOnce(new Error('failed to close'));

    const running = handler.run(new GroupProgressor());
    const server = await waitServerLaunched(1);
    server.stop();
    const result = await running;

    assertOk(result.value);
    expect((await loadProperties(handler))['server-port']).toBe(USER_PORT);
  });
});

describe('WorldHandler ワールドの複製', () => {
  beforeAll(async () => {
    await workPath.mkdir(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 指定したエラーコードのファイル操作エラーを生成する */
  /** fs-extra の copy（Promise を返す形）の型。コールバック形式のオーバーロードを除いて扱う */
  type PromiseCopy = (src: string, dest: string) => Promise<void>;

  /** fs-extra の copy を差し替える（モックの実装に async 関数を渡せるよう，Promise を返す形の型で扱う） */
  function spyOnCopy() {
    const original = fs.copy.bind(fs);
    const realCopy: PromiseCopy = async (src, dest) => original(src, dest);
    const spy = vi.spyOn(fs, 'copy') as unknown as MockInstance<PromiseCopy>;
    return { spy, realCopy };
  }

  function fsError(code: string) {
    return Object.assign(new Error(code), { code });
  }

  // ファイルロックなどのOSに起因する失敗を再現するため、ファイルコピーの実体であるfs-extraのcopyに失敗を注入する
  test('サーバー終了直後などでファイルが一時的にロックされていても複製できる', async () => {
    const { handler, world } = await createWorld(false);
    const { spy, realCopy } = spyOnCopy();
    spy.mockRejectedValueOnce(fsError('EBUSY')).mockImplementation(realCopy);

    const newName = WorldName.parse(`${world.name}_locked`);
    const result = await handler.duplicate(newName);

    assertOk(result.value);
    // 複製元のワールドデータがコピーされている
    expect(await workPath.child(newName, 'server.properties').exists()).toBe(
      true
    );
  });

  test('複製に失敗した場合はエラーを返し、複製途中のワールドを残さない', async () => {
    const { handler, world } = await createWorld(false);
    // コピー先のフォルダを作成した直後に失敗する状況を再現
    spyOnCopy().spy.mockImplementation(async (_src, dest) => {
      await fs.mkdir(dest);
      throw fsError('EACCES');
    });

    const newName = WorldName.parse(`${world.name}_failed`);
    const result = await handler.duplicate(newName);

    expect(isError(result.value)).toBe(true);
    expect(await workPath.child(newName).exists()).toBe(false);
    // 複製元のワールドはそのまま残る
    expect(await handler.getSavePath().exists()).toBe(true);
  });

  test('既存のワールドと同じ名前を指定した場合は複製せず、既存のワールドを変更しない', async () => {
    const { handler } = await createWorld(false);
    const { handler: existing, world: existingWorld } =
      await createWorld(false);
    // 複製に失敗する状況でも既存のワールドが削除されないことを確認する
    vi.spyOn(fs, 'copy').mockRejectedValue(fsError('EACCES'));

    const result = await handler.duplicate(existingWorld.name);

    expect(isError(result.value)).toBe(true);
    expect(
      await existing.getSavePath().child('server.properties').exists()
    ).toBe(true);
    assertOk(WorldHandler.get(existing.id));
  });

  test('異なるワールドから同じ名前へ同時に複製しても、複製に成功したワールドを削除しない', async () => {
    const { handler: first } = await createWorld(false);
    const { handler: second } = await createWorld(false);
    // 先に始めた複製が遅れて失敗する状況を再現し、その後処理で他方の複製結果が消えないことを確認する
    const { spy, realCopy } = spyOnCopy();
    spy
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        throw fsError('EACCES');
      })
      .mockImplementation(realCopy);

    const newName = WorldName.parse(`world${worldIdx++}_concurrent`);
    const results = await Promise.all([
      first.duplicate(newName),
      second.duplicate(newName),
    ]);

    const succeeded = results.flatMap((r) =>
      isError(r.value) ? [] : [r.value]
    );
    expect(succeeded.length).toBeLessThanOrEqual(1);
    // 複製に失敗した場合は、複製先のデータを残さない
    expect(await workPath.child(newName).exists()).toBe(succeeded.length === 1);
    for (const world of succeeded) {
      expect(
        await workPath.child(world.name, 'server.properties').exists()
      ).toBe(true);
      assertOk(WorldHandler.get(world.id));
    }
  });

  test('名前を指定せずに同時に複製した場合はそれぞれ異なる名前で複製する', async () => {
    const base = `world${worldIdx++}`;
    // 「base」と「base_1」はどちらも「base」を元に複製先の名前を決めるため、同じ候補名が衝突する
    const sources = await Promise.all(
      [base, `${base}_1`].map(async (name) => {
        const { handler, world } = await createWorld(false);
        const renamed = await handler.save({
          ...world,
          name: WorldName.parse(name),
        });
        if (isError(renamed.value)) throw new Error('failed to rename world');
        return handler;
      })
    );

    const results = await Promise.all(sources.map(async (h) => h.duplicate()));

    const names = results.map((r) => {
      if (isError(r.value)) throw new Error('failed to duplicate world');
      return r.value.name;
    });
    expect(new Set(names).size).toBe(2);
    for (const name of names) {
      expect(await workPath.child(name, 'server.properties').exists()).toBe(
        true
      );
    }
  });
});

describe('WorldHandler バックアップ', () => {
  beforeAll(async () => {
    await workPath.mkdir(true);
  });

  /** リモートを設定したワールドを作成する */
  async function createRemoteWorld() {
    const { handler } = await createWorld(false);
    const savePath = handler.getSavePath();
    const json = await serverJsonFile.load(savePath);
    assertOk(json);
    const remote = Remote.parse({
      folder: { type: 'github', owner: 'owner', repo: 'repo' },
      name: 'remote-world',
    });
    assertOk(await serverJsonFile.save(savePath, { ...json, remote }));

    /** ディスク上のリモートの設定を読み込む */
    const loadRemote = async () => {
      const loaded = await serverJsonFile.load(savePath);
      assertOk(loaded);
      return loaded.remote;
    };
    return { handler, remote, loadRemote };
  }

  test('バックアップしても，ワールドのリモートの設定は残る', async () => {
    const { handler, remote, loadRemote } = await createRemoteWorld();

    assertOk((await handler.backup()).value);

    expect(await loadRemote()).toEqual(remote);
  });

  test('圧縮に失敗した場合はエラーを返し，ワールドのリモートの設定は残る', async () => {
    const { handler, remote, loadRemote } = await createRemoteWorld();
    vi.mocked(c).mockImplementationOnce(() => {
      throw new Error('EBUSY');
    });

    expect(isError((await handler.backup()).value)).toBe(true);

    expect(await loadRemote()).toEqual(remote);
  });
});

describe('WorldHandler サーバー終了後の自動シャットダウン', () => {
  /** フロントエンドへのシャットダウンの問い合わせ（疑似） */
  const checkShutdown = vi.fn<() => Promise<Failable<boolean>>>();

  beforeAll(async () => {
    await workPath.emptyDir();
    setBackAPI({
      send: {} as (typeof api)['send'],
      invoke: {
        AgreeEula: async () => true,
        CheckShutdown: checkShutdown,
      },
    });
  });
  beforeEach(() => {
    servers.length = 0;
    autoShutDownSetting.enabled = true;
    checkShutdown.mockReset();
    vi.mocked(closeServerStarterAndShutDown).mockClear();
  });
  afterEach(() => {
    servers.forEach((s) => s.stop());
    autoShutDownSetting.enabled = false;
  });

  /** サーバーを起動して正常に終了させ，シャットダウンの問い合わせが済むまで待つ */
  async function runAndStopServer() {
    const { handler } = await createWorld(false);
    const running = handler.run(new GroupProgressor());
    const server = await waitServerLaunched(1);
    server.stop();
    const result = await running;
    assertOk(result.value);
    await vi.waitFor(() => expect(checkShutdown).toHaveBeenCalled(), {
      timeout: 5000,
    });
    // 問い合わせの結果を受け取った後の処理が済むまで待つ
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  test('シャットダウンが選ばれた場合はシャットダウンする', async () => {
    checkShutdown.mockResolvedValue(true);

    await runAndStopServer();

    await vi.waitFor(() =>
      expect(closeServerStarterAndShutDown).toHaveBeenCalledTimes(1)
    );
  });

  test('シャットダウンがキャンセルされた場合はシャットダウンしない', async () => {
    checkShutdown.mockResolvedValue(false);

    await runAndStopServer();

    expect(closeServerStarterAndShutDown).not.toHaveBeenCalled();
  });

  test('問い合わせに失敗した場合は，確認が取れていないためシャットダウンしない', async () => {
    checkShutdown.mockResolvedValue(
      errorMessage.system.ipc({
        channel: 'CheckShutdown',
        type: 'invokeMainToWindow',
        message: 'window not exists',
      })
    );

    await runAndStopServer();

    expect(closeServerStarterAndShutDown).not.toHaveBeenCalled();
  });
});
