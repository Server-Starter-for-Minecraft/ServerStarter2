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
import type { ChildProcess } from 'node:child_process';
import { mkdir, readFile, rename, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FirstLaunch } from '../pages/FirstLaunch';
import { MainLayout } from '../pages/MainLayout';
import {
  assertNoLeftoverProcesses,
  confirmTreeExited,
  hasLeftoverProcesses,
  identifyProcess,
  killProcessTree,
  PROCESS_CLEANUP_TIMEOUT,
  protectUserData,
  recordLeftoverProcesses,
  releaseUserData,
  snapshotProcessTree,
} from './leftoverProcesses';
import { installNativeStubs } from './nativeStubs';
import { appExecutablePath, sharedCacheDir } from './paths';

/**
 * 画面の大きさ（実行環境の画面解像度に左右されないよう固定する）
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
  /** 終了処理（2 回目以降の `close` は同じ結果を返す。後で起動した別のアプリの記録を，このアプリの記録として扱わないため） */
  private closing: Promise<void> | undefined;
  /** アプリの終了を検知した時刻（終了済みのアプリの ID が再利用されても，その後に作られたプロセスを子孫とみなさないため） */
  private exitedAt: number | undefined;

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
      this.process.once('exit', () => {
        this.exitedAt = Date.now();
        resolve();
      });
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
   * （終了処理の退行を見逃さないため。強制終了にも失敗した場合は，両方の失敗を伝える）。
   * 終了を確認できた場合だけ，userData を使うプロセスの記録を消す
   */
  async close() {
    this.closing ??= this.closeOnce();
    return this.closing;
  }

  /** `close` の本体 */
  private async closeOnce() {
    if (this.exited) {
      // 起動の準備中に終了していた場合など，終了のイベントを受け取れず終了の時刻が分からないこともある（その場合は ID の再利用の判定だけに頼る）
      // アプリが自ら終了した場合も，残った子孫のプロセス（サーバーの Java など）を終了させ，終了を確かめてから記録を消す
      await killProcessTree(this.pid, this.userDataDir, this.exitedAt);
      return;
    }
    // 終了後に子孫のプロセス（サーバーの Java など）も終了したことを確かめるため，終了させる前に一覧しておく。
    // 一覧できなくてもアプリは終了させる（一覧の失敗でアプリが残ると，以降のテストがすべて失敗するため）
    const snapshot =
      this.pid === undefined
        ? { tree: [], error: undefined }
        : await snapshotProcessTree(this.pid, this.userDataDir).then(
            (tree) => ({ tree, error: undefined }),
            (e: unknown) => ({ tree: undefined, error: e })
          );
    const error = await this.requestClose().then(
      () => undefined,
      (e: unknown) => e
    );
    if (error === undefined) {
      if (snapshot.tree === undefined) {
        // 一覧できなかった場合は，終了したアプリの記録から残った子孫を一覧し，正常な経路と同じく自ら終了するのを待つ
        // （強制終了が必要なら失敗させる。辿れない OS では記録を残して失敗する）
        // 終了後の一覧の失敗も含め，終了前の一覧に失敗した理由と合わせて伝える
        const pid = this.pid;
        await (async () => {
          const after =
            pid === undefined
              ? []
              : await snapshotProcessTree(pid, this.userDataDir, this.exitedAt);
          await confirmTreeExited(after, this.userDataDir);
        })().catch((e: unknown) => {
          throw new AggregateError([snapshot.error, e], String(e));
        });
        return;
      }
      // 終了したアプリ自体には，終了を検知した時刻を付ける（その後に ID を再利用したプロセスの子を子孫とみなさないため）
      const tree = snapshot.tree.map((p) =>
        p.pid === this.pid ? { ...p, exited: this.exitedAt } : p
      );
      await confirmTreeExited(tree, this.userDataDir);
      return;
    }
    const errors: unknown[] = [error];
    // 終了の要求が時間切れになった直後に終了していることもあるため，分かっていれば終了の時刻も渡す
    await killProcessTree(this.pid, this.userDataDir, this.exitedAt).catch(
      (e: unknown) => {
        // 終了させる前の一覧にも失敗していれば，その理由も伝える
        if (snapshot.error !== undefined) errors.push(snapshot.error);
        errors.push(e);
        // 子孫を辿れなくても，起動したアプリ自体は確実に終了させる（handle で終了させるため，ID の再利用の影響を受けない）
        this.process.kill('SIGKILL');
      }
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

/**
 * 空の userData を用意し，共有するキャッシュをリンクする
 *
 * @returns 用意した userData のパス
 */
async function createUserDataDir() {
  const dir = userDataPath;
  // 前回の実行が中断された場合に残った userData を消す（終了を確認できなかったプロセスが動いていれば，消さずに失敗させる）
  await assertNoLeftoverProcesses(dir);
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
  // ビルド成果物が無いと例外を投げるため，記録を作る前に解決する（起動しないのに記録が残らないようにする）
  const executablePath = appExecutablePath();
  // 起動の前に記録を作る（記録できなければ起動しない）。終了を確認するまで記録は消さないため，
  // 以降の記録の更新に失敗しても，テストが中断されても，後始末や次のテストで userData は削除されない
  await protectUserData(userDataDir);
  const app = await electron
    .launch({
      executablePath,
      args: [`--user-data-dir=${userDataDir}`, '--lang=ja'],
      // アップデートの確認・適用は行わない（テスト中にアプリが置き換わらないようにする）
      env: { ...env, SERVERSTARTER_MODE: 'noupdate' },
    })
    .catch(async (e: unknown) => {
      // 起動に失敗した場合は，Playwright が起動したプロセスを終了させている（サーバーはまだ起動していない）
      await releaseUserData(userDataDir);
      throw e;
    });
  let session: AppSession;
  try {
    // 次のテストで，このアプリと，アプリが残した子孫のプロセスの終了を確かめられるよう，記録する
    const pid = app.process().pid;
    const root = pid === undefined ? undefined : await identifyProcess(pid);
    if (root !== undefined) {
      await recordLeftoverProcesses(userDataDir, {
        processes: [root],
        unknownDescendants: true,
      });
    }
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
        app.process().kill('SIGKILL');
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
    if (await hasLeftoverProcesses(dir)) {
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

  launchApp: [
    async ({ userDataDir }, use, testInfo) => {
      /** 起動したアプリの数（操作の記録 trace-N.zip のファイル名に使う） */
      let launched = 0;
      /** 終了させていないアプリ（単一インスタンスのロックがあるため，同時に起動するのは 1 つだけ） */
      let running: { session: AppSession; index: number } | undefined;
      /**
       * 操作の記録を保存してアプリを終了する
       *
       * 記録はテストの出力先に保存する（成功したテストの出力は playwright.config.ts の preserveOutput で削除される）
       */
      const finish = async (session: AppSession, index: number) => {
        // 記録の保存・終了・強制終了のどれが失敗しても，アプリの終了を試みたうえで，すべての失敗を伝える
        const errors: unknown[] = [];
        if (!session.exited) {
          await session.app
            .context()
            .tracing.stop({ path: testInfo.outputPath(`trace-${index}.zip`) })
            .catch((e: unknown) => errors.push(e));
        }
        // 終了に失敗した場合の強制終了や，自ら終了したアプリが残したプロセスの確認は close の中で行う
        await session.close().catch((e: unknown) => errors.push(e));
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) {
          throw new AggregateError(errors, errors.map(String).join(' / '));
        }
      };

      /** 終了させていないアプリを終了する（終了に失敗しても，同じアプリの終了を 2 度は試みない） */
      const finishRunning = async () => {
        const target = running;
        running = undefined;
        if (target !== undefined) await finish(target.session, target.index);
      };

      await use(async (options = {}) => {
        // 単一インスタンスのロックがあるため，前のアプリを終了してから起動する
        await finishRunning();
        return launch(userDataDir, options, (session) => {
          running = { session, index: launched++ };
        });
      });

      await finishRunning();
    },
    // 後始末（アプリの終了を待ち，残ったプロセスを確かめて強制終了する）は，テスト本体と別にテストの制限時間（smoke では短い）ほどしか与えられず，
    // 終了を待つ途中で打ち切られると強制終了に進まないため，その全体にかかる時間を与える
    { timeout: CLOSE_TIMEOUT + PROCESS_CLEANUP_TIMEOUT },
  ],

  session: async ({ launchApp }, use) => {
    await use(await launchApp());
  },

  page: async ({ session }, use) => {
    await use(session.page);
  },
});

export { expect } from '@playwright/test';
