/**
 * E2E テストの共通のフィクスチャ（ビルドしたアプリの起動・隔離・後始末）
 *
 * - アプリはテストごとに空にした一時フォルダを userData（`--user-data-dir`）として起動し，
 *   利用者の実データ（%APPDATA% など）や開発用の `userData/` には一切触れない
 * - サーバーの jar・Java ランタイムのキャッシュだけはテスト間で共有する（`paths.ts` の `sharedCacheDir`）
 * - ネイティブのダイアログ・エクスプローラー・ブラウザは差し替える（`nativeStubs.ts`）
 */
import {
  test as base,
  _electron as electron,
  type ElectronApplication,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { type ChildProcess, execFile } from 'node:child_process';
import { mkdir, readFile, rename, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { FirstLaunch } from '../pages/FirstLaunch';
import { MainLayout } from '../pages/MainLayout';
import { installNativeStubs } from './nativeStubs';
import { appExecutablePath, sharedCacheDir } from './paths';

/**
 * 画面の大きさ（スクリーンショットを実行環境の画面解像度に左右されないよう固定する）
 *
 * タブの名前は幅の広い画面（Quasar の lg 以上）でのみ表示されるため，利用者に見える名前で操作できるよう lg の幅にする
 */
export const VIEWPORT = { width: 1600, height: 900 };

/** アプリが終了するまで待つ時間（ミリ秒。起動中のサーバーがあれば，それらの停止を待つ時間を含む） */
const CLOSE_TIMEOUT = 120_000;

/**
 * テスト間で共有するキャッシュ（userData の `serverstarter/cache` からの相対パス）
 *
 * 追加コンテンツのキャッシュ（`additionals`）はワールドの一覧の表示に影響するため共有しない
 */
const SHARED_CACHE_ENTRIES = ['bin/runtime', 'versions'];

/**
 * テストで使う userData の置き場所
 *
 * アプリは Java ランタイムのキャッシュに，導入した場所の絶対パス（userData の下のパス）を記録する。
 * テストごとに異なるパスを使うと，共有したキャッシュに前のテストの userData のパスが残り，
 * そのフォルダが削除されていればランタイムを導入し直し，残っていれば別のテストのフォルダを参照してしまう。
 * そのため，userData は常に同じパスを使い，テストの開始時に空にする（テストは 1 つずつ実行する。`playwright.config.ts` の workers）
 */
const userDataRoot = join(tmpdir(), 'ss2-e2e');
const userDataPath = join(userDataRoot, 'userData');

/** 起動の設定 */
export interface LaunchOptions {
  /**
   * 初回起動のダイアログ（利用規約の同意・オーナー登録）を済ませてから返すか（既定: true）
   *
   * 初回起動の画面そのものを検証するテストでは false にする
   */
  completeFirstLaunch?: boolean;
}

/** 起動したアプリ */
export class AppSession {
  /** アプリのプロセス（終了後は Playwright から取得できなくなるため，起動時に保持する） */
  private readonly process: ChildProcess;
  /** アプリのプロセスが終了したときに解決される */
  private readonly exitedPromise: Promise<void>;

  constructor(
    /** Electron のアプリ（メインプロセスの操作に使う） */
    readonly app: ElectronApplication,
    /** アプリの画面 */
    readonly page: Page,
    /** このアプリの userData */
    readonly userDataDir: string
  ) {
    this.process = app.process();
    this.exitedPromise = new Promise<void>((resolve) => {
      if (this.exited) resolve();
      this.process.once('exit', () => resolve());
    });
  }

  /** 画面の共通部分（ワールド一覧など） */
  get layout() {
    return new MainLayout(this.page);
  }

  /** アプリが終了済みか（シグナルで終了した場合は exitCode が null のまま signalCode が設定される） */
  get exited() {
    return this.process.exitCode !== null || this.process.signalCode !== null;
  }

  /** アプリのプロセスの ID */
  get pid() {
    return this.process.pid;
  }

  /**
   * 利用者がウィンドウを閉じたときと同じ経路でアプリを終了する
   *
   * 終了を求める操作に失敗した場合や，時間内に終了しない場合は，プロセスを強制終了したうえで失敗させる
   * （終了処理の退行を見逃さないため。強制終了にも失敗した場合は，両方の失敗を伝える）
   */
  async close() {
    if (this.exited) return;
    const error = await this.requestClose().then(
      () => undefined,
      (e: unknown) => e
    );
    if (error === undefined) return;
    const errors: unknown[] = [error];
    await killProcessTree(this.pid, this.userDataDir).catch((e: unknown) =>
      errors.push(e)
    );
    throw errors.length === 1
      ? error
      : new AggregateError(errors, errors.map(String).join(' / '));
  }

  /**
   * すべてのウィンドウを閉じ，アプリが終了するまで待つ
   *
   * @throws 時間内に終了しなかった場合
   */
  private async requestClose() {
    await this.app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.close();
    });
    const timedOut = await Promise.race([
      this.exitedPromise.then(() => false),
      new Promise<boolean>((resolve) =>
        setTimeout(() => resolve(true), CLOSE_TIMEOUT)
      ),
    ]);
    if (timedOut) {
      throw new Error(
        `アプリが ${CLOSE_TIMEOUT / 1000} 秒以内に終了しなかったため，強制終了します`
      );
    }
  }
}

/** 強制終了したプロセスが終了するまで待つ時間 */
const KILL_TIMEOUT = 30_000;

/**
 * 強制終了しても終了を確認できなかったプロセスが使っていた userData
 *
 * プロセスがファイルを握ったまま削除・退避すると，中途半端に消えたり，残ったプロセスが書き込み続けたりするため，
 * テストの後始末で削除・退避しない（次のテストの開始時の削除で，プロセスが残っていれば失敗として表に出る）
 */
const occupiedUserDataDirs = new Set<string>();

/**
 * プロセスとその子孫のプロセス（Minecraft サーバーの Java など）を強制終了し，すべて終了したことを確かめる
 *
 * @param pid 終了するプロセスの ID
 * @param userDataDir そのプロセスが使っている userData（終了を確認できなければ，後始末で削除・退避しない）
 * @throws 時間内に終了を確認できなかった場合
 */
async function killProcessTree(pid: number | undefined, userDataDir: string) {
  if (pid === undefined) return;
  // 親が終了すると子孫を辿れなくなるため，強制終了の前に一覧を取る
  const descendants = await listDescendants(pid).then(
    (pids) => ({ pids, error: undefined }),
    (e: unknown) => ({ pids: [], error: e })
  );
  const targets = [pid, ...descendants.pids];
  if (process.platform === 'win32') {
    // 親が先に終了していると /T では辿れない（子の親 ID が終了した親のまま残る）ため，一覧したプロセスをそれぞれ指定する。
    // 終了済みのプロセスを含むと失敗するため，taskkill の結果ではなく，下で実際に終了したかを確かめる
    await promisify(execFile)('taskkill', [
      '/F',
      '/T',
      ...targets.flatMap((target) => ['/PID', `${target}`]),
    ]).catch(() => undefined);
  } else {
    for (const target of targets) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        // すでに終了している場合は何もしない（終了したかは下で確かめる）
      }
    }
  }
  const remaining = await waitForExit(targets, KILL_TIMEOUT);
  if (remaining.length > 0 || descendants.error !== undefined) {
    occupiedUserDataDirs.add(userDataDir);
    const reason =
      remaining.length > 0
        ? `強制終了したプロセスが ${KILL_TIMEOUT / 1000} 秒以内に終了しませんでした（PID: ${remaining.join(', ')}）`
        : `子孫のプロセスを一覧できず，終了を確認できませんでした（${String(descendants.error)}）`;
    throw new Error(`${reason}。${userDataDir} は削除・退避せずに残します`);
  }
}

/**
 * プロセスの子孫のプロセスの ID を一覧する
 *
 * @param pid 親のプロセスの ID
 * @returns 子孫のプロセスの ID
 */
async function listDescendants(pid: number) {
  const { stdout } =
    process.platform === 'win32'
      ? await promisify(execFile)('powershell', [
          '-NoProfile',
          '-Command',
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
        ])
      : await promisify(execFile)('ps', ['-A', '-o', 'pid=,ppid=']);
  const children = new Map<number, number[]>();
  for (const line of stdout.split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (!Number.isInteger(child) || !Number.isInteger(parent)) continue;
    children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const result: number[] = [];
  const queue = [pid];
  for (
    let current = queue.shift();
    current !== undefined;
    current = queue.shift()
  ) {
    for (const child of children.get(current) ?? []) {
      // ID の再利用で親子関係が循環していても止まるよう，一度見たプロセスは辿らない
      if (child === pid || result.includes(child)) continue;
      result.push(child);
      queue.push(child);
    }
  }
  return result;
}

/**
 * プロセスが終了するまで待つ
 *
 * @param pids プロセスの ID
 * @param timeout 待つ時間
 * @returns 時間内に終了しなかったプロセスの ID
 */
async function waitForExit(pids: number[], timeout: number) {
  const deadline = Date.now() + timeout;
  let alive = pids.filter(isAlive);
  while (alive.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    alive = alive.filter(isAlive);
  }
  return alive;
}

/**
 * プロセスが動いているか
 *
 * @param pid プロセスの ID
 * @returns 動いていれば true（権限が無く確かめられない場合も，動いているものとして扱う）
 */
function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Error && 'code' in e && e.code === 'EPERM';
  }
}

/**
 * 空の userData を用意し，共有するキャッシュをリンクする
 *
 * @returns 用意した userData のパス
 */
async function createUserDataDir() {
  const dir = userDataPath;
  // 前回の実行が中断された場合に残った userData を消す
  await removeUserDataDir(dir);
  await mkdir(dir, { recursive: true });
  for (const entry of SHARED_CACHE_ENTRIES) {
    const shared = join(sharedCacheDir, entry);
    const linked = join(dir, 'serverstarter/cache', entry);
    await mkdir(shared, { recursive: true });
    await mkdir(join(linked, '..'), { recursive: true });
    // Windows のジャンクションは管理者権限なしで作れる（他の OS ではシンボリックリンクになる）
    await symlink(shared, linked, 'junction');
  }
  return dir;
}

/**
 * userData から，共有するキャッシュへのリンクを外す（キャッシュの中身は消さない）
 *
 * @param dir userData
 */
async function unlinkSharedCache(dir: string) {
  for (const entry of SHARED_CACHE_ENTRIES) {
    // リンクが無い場合だけを無視する。外せないまま削除に進むと，リンクをたどって共有キャッシュを消すおそれがあるため，それ以外は失敗させる
    await unlink(join(dir, 'serverstarter/cache', entry)).catch(
      (e: unknown) => {
        if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) {
          throw e;
        }
      }
    );
  }
}

/**
 * userData を削除する
 *
 * 共有するキャッシュの中身を消さないよう，先にリンクだけを外す
 *
 * @param dir 削除する userData
 */
async function removeUserDataDir(dir: string) {
  await unlinkSharedCache(dir);
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}

/**
 * 失敗したテストに，アプリのログ（latest.log）を添付する
 *
 * @param userDataDir アプリの userData
 * @param testInfo テストの情報
 */
async function attachLog(userDataDir: string, testInfo: TestInfo) {
  const log = await readFile(
    join(userDataDir, 'serverstarter/log/latest.log')
  ).catch(() => undefined);
  if (log !== undefined) {
    await testInfo.attach('latest.log', {
      body: log,
      contentType: 'text/plain',
    });
  }
}

/**
 * アプリを起動する
 *
 * @param userDataDir 使う userData
 * @param options 起動の設定
 * @param register 起動したアプリを後始末の対象に登録する（起動準備の途中で失敗しても終了させるため，準備の前に呼ぶ）
 * @returns 起動したアプリ
 */
async function launch(
  userDataDir: string,
  options: LaunchOptions,
  register: (session: AppSession) => void
) {
  // VSCode などから引き継いだ ELECTRON_RUN_AS_NODE があると，Electron が Node.js として起動してしまう
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE'
    )
  );
  const app = await electron.launch({
    executablePath: appExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`, '--lang=ja'],
    // アップデートの確認・適用は行わない（テスト中にアプリが置き換わらないようにする）
    env: { ...env, SERVERSTARTER_MODE: 'noupdate' },
  });
  let session: AppSession;
  try {
    // 起動直後（初回起動のダイアログの処理を含む）から操作を記録する
    await app.context().tracing.start({ screenshots: true, snapshots: true });
    await installNativeStubs(app);
    const page = await app.firstWindow();
    await page.setViewportSize(VIEWPORT);
    session = new AppSession(app, page, userDataDir);
  } catch (e) {
    // 後始末の対象に登録する前に失敗した場合は，ここでアプリを終了させる
    await killProcessTree(app.process().pid, userDataDir).catch(
      (killError: unknown) => {
        throw new AggregateError([e, killError], String(e));
      }
    );
    throw e;
  }
  // 以降の起動準備が失敗しても，フィクスチャの後始末でアプリを終了できるようにする
  register(session);

  if (options.completeFirstLaunch ?? true) {
    await new FirstLaunch(session.page).completeIfShown();
    await session.layout.waitForReady();
  }
  return session;
}

/** E2E テストで使うフィクスチャ */
interface AppFixtures {
  /** テストごとの一時的な userData（同じテストの中で再起動しても引き継がれる） */
  userDataDir: string;
  /**
   * アプリを起動する（同じテストの中で何度でも呼べる。終了は自動で行う）
   *
   * 再起動の前後で設定が保持されることの確認などに使う
   */
  launchApp: (options?: LaunchOptions) => Promise<AppSession>;
  /** 初回起動を済ませた状態で起動したアプリ */
  session: AppSession;
  /** 初回起動を済ませた状態で起動したアプリの画面 */
  page: Page;
}

/** E2E テストの `test`（アプリの起動・後始末を行うフィクスチャ付き） */
export const test = base.extend<AppFixtures>({
  userDataDir: async ({}, use, testInfo) => {
    const dir = await createUserDataDir();
    await use(dir);
    await attachLog(dir, testInfo);
    if (occupiedUserDataDirs.delete(dir)) {
      testInfo.annotations.push({
        type: 'userData',
        description: `終了を確認できないプロセスがあるため，${dir} を削除・退避せずに残しました`,
      });
      return;
    }
    if (testInfo.status === testInfo.expectedStatus) {
      await removeUserDataDir(dir);
    } else {
      // 失敗の調査のため，失敗したテストの userData は別の名前で残す（そのまま削除できるよう，キャッシュへのリンクは外す）
      await unlinkSharedCache(dir);
      const kept = join(userDataRoot, `failed-${Date.now()}`);
      // サーバーのプロセスがファイルを握っていて改名できない場合は，テスト本来の失敗を隠さないよう注記に残すだけにする
      // （latest.log は添付済み。残った userData は次のテストの開始時に削除される）
      const renamed = await rename(dir, kept).then(
        () => true,
        (e: unknown) => {
          testInfo.annotations.push({
            type: 'userData',
            description: `${dir} を ${kept} へ改名できませんでした（${String(e)}）`,
          });
          return false;
        }
      );
      if (renamed) {
        testInfo.annotations.push({ type: 'userData', description: kept });
      }
    }
  },

  launchApp: async ({ userDataDir }, use, testInfo) => {
    const sessions: AppSession[] = [];
    /**
     * 操作の記録を保存してアプリを終了する
     *
     * 記録はテストの出力先に保存する（成功したテストの出力は playwright.config.ts の preserveOutput で削除される）
     */
    const finish = async (session: AppSession, index: number) => {
      if (session.exited) return;
      // 記録の保存・終了・強制終了のどれが失敗しても，アプリの終了を試みたうえで，すべての失敗を伝える
      const errors: unknown[] = [];
      await session.app
        .context()
        .tracing.stop({ path: testInfo.outputPath(`trace-${index}.zip`) })
        .catch((e: unknown) => errors.push(e));
      // 終了に失敗した場合の強制終了は close の中で済ませている
      await session.close().catch((e: unknown) => errors.push(e));
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) {
        throw new AggregateError(errors, errors.map(String).join(' / '));
      }
    };

    await use(async (options = {}) => {
      // 単一インスタンスのロックがあるため，前のアプリを終了してから起動する
      for (const [i, session] of sessions.entries()) await finish(session, i);
      return launch(userDataDir, options, (session) => sessions.push(session));
    });

    for (const [i, session] of sessions.entries()) await finish(session, i);
  },

  session: async ({ launchApp }, use) => {
    await use(await launchApp());
  },

  page: async ({ session }, use) => {
    await use(session.page);
  },
});

export { expect } from '@playwright/test';
