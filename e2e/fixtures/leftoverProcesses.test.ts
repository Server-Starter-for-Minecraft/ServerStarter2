import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import {
  assertNoLeftoverProcesses,
  confirmExitedTree,
  confirmTreeExited,
  hasLeftoverProcesses,
  identifyProcess,
  killProcessTree,
  listDescendants,
  parseElapsedSeconds,
  protectUserData,
  recordLeftoverProcesses,
  releaseUserData,
  snapshotProcessTree,
} from './leftoverProcesses';

/**
 * テストごとの userData のパスを用意する（テストの終了時に消す）
 *
 * @returns userData のパス（フォルダ自体は作らない）
 */
async function tempUserDataDir() {
  const root = await mkdtemp(join(tmpdir(), 'ss2-leftover-'));
  onTestFinished(async () => rm(root, { recursive: true, force: true }));
  return join(root, 'userData');
}

/** 終了させるまで動き続けるスクリプト */
const LONG_RUNNING = 'setTimeout(() => {}, 60000)';

/**
 * 終了させるまで動き続ける子のプロセスを起動し，その ID を出力して動き続けるスクリプト
 *
 * Bun は親の終了時に子を終了させるため，detached で切り離す（親子関係は残り，親の ID から辿れる）
 */
const WITH_CHILD = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(LONG_RUNNING)}], { stdio: 'ignore', detached: true }); console.log(c.pid); ${LONG_RUNNING}`;

/** `WITH_CHILD` と同じく子を起動するが，親の作成から 3 秒後に起動する（親の作成と子の作成の間の時刻を作るため） */
const WITH_DELAYED_CHILD = `setTimeout(() => { ${WITH_CHILD} }, 3000)`;

/**
 * 動いているプロセスを特定する
 *
 * @param pid プロセスの ID
 * @returns プロセス
 */
async function identify(pid: number) {
  const identity = await identifyProcess(pid);
  if (identity === undefined) throw new Error(`${pid} を特定できません`);
  return identity;
}

/**
 * プロセスが動いているか
 *
 * @param pid プロセスの ID
 * @returns 動いていれば true
 */
function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 終了するまで動き続けるプロセスを起動する（テストの終了時に終了させる）
 *
 * @param script 実行するスクリプト（既定は何もせずに動き続ける）
 * @returns プロセスの ID・作成時刻・標準出力の最初の行・プロセスを終了させて終了を待つ関数
 */
async function spawnLongRunning(script = LONG_RUNNING) {
  const child = spawn(process.execPath, ['-e', script]);
  // 起動できなかった場合は exit が通知されないことがあるため，起動の成否を spawn と error で確かめてから終了の待ち方を決める
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', () => resolve());
    child.once('error', reject);
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const firstLine = new Promise<string>((resolve) =>
    child.stdout.once('data', (data: Buffer) => resolve(data.toString().trim()))
  );
  const stop = async () => {
    child.kill();
    await exited;
  };
  onTestFinished(stop);
  if (child.pid === undefined) throw new Error('プロセスを起動できません');
  const identity = await identifyProcess(child.pid);
  if (identity === undefined) throw new Error('プロセスを特定できません');
  return { identity, firstLine, stop };
}

/**
 * 子のプロセスを持つプロセスを起動する（サーバーの Java を起動したアプリ）
 *
 * @param script 実行するスクリプト（子の ID を最初の行に出力する）
 * @returns 親と，子の ID
 */
async function spawnWithChild(script = WITH_CHILD) {
  const parent = await spawnLongRunning(script);
  const child = Number(await parent.firstLine);
  onTestFinished(async () => stopProcess(child));
  return { parent, child };
}

/**
 * プロセスを終了させ，終了するまで待つ
 *
 * @param pid プロセスの ID
 */
async function stopProcess(pid: number) {
  if (!isAlive(pid)) return;
  process.kill(pid);
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false));
}

/** 親が終了しても，残った子を親の ID から辿れるか（Windows 以外の OS では辿れない） */
const canTraceOrphans = process.platform === 'win32';

describe('userData を使うプロセスの記録', () => {
  test('記録が無ければ，userData を削除してよい', async () => {
    const dir = await tempUserDataDir();
    expect(await hasLeftoverProcesses(dir)).toBe(false);
    await expect(assertNoLeftoverProcesses(dir)).resolves.toBeUndefined();
  });

  test('アプリの起動前に作った記録は，終了を確認して消すまで残り，その間は削除を止める', async () => {
    const dir = await tempUserDataDir();
    await protectUserData(dir);
    // 起動後の記録の更新や後始末が行われないまま中断されても，次のテストは削除しない
    expect(await hasLeftoverProcesses(dir)).toBe(true);
    await expect(assertNoLeftoverProcesses(dir)).rejects.toThrow(
      'leftover-processes.json を削除'
    );

    await releaseUserData(dir);
    expect(await hasLeftoverProcesses(dir)).toBe(false);
  });

  test('記録を作れない場合や，終了を確認していない記録が既にある場合は，起動の前に失敗する', async () => {
    const dir = await tempUserDataDir();
    // userData を置くフォルダが無く，記録のファイルを作れない
    await expect(
      protectUserData(join(dir, 'missing', 'userData'))
    ).rejects.toMatchObject({ code: 'ENOENT' });

    // 前のアプリの記録（残ったプロセス）を上書きしない
    const { identity } = await spawnLongRunning();
    await recordLeftoverProcesses(dir, {
      processes: [identity],
      unknownDescendants: false,
    });
    await expect(protectUserData(dir)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    await expect(assertNoLeftoverProcesses(dir)).rejects.toThrow(
      `${identity.pid}`
    );
  });

  test('記録したプロセスが動いている間は削除を止め，終了した後は記録を消して削除を許す', async () => {
    const dir = await tempUserDataDir();
    const leftover = await spawnLongRunning();
    // 記録はファイルに残るため，別のワーカー（再試行・次のテスト）から確かめても残っている
    await recordLeftoverProcesses(dir, {
      processes: [leftover.identity],
      unknownDescendants: false,
    });
    await expect(assertNoLeftoverProcesses(dir)).rejects.toThrow(
      `${leftover.identity.pid}`
    );
    expect(await hasLeftoverProcesses(dir)).toBe(true);

    await leftover.stop();
    await expect(assertNoLeftoverProcesses(dir)).resolves.toBeUndefined();
    expect(await hasLeftoverProcesses(dir)).toBe(false);
  });

  test('同じ ID でも作成時刻が違うプロセスは，記録したプロセスとはみなさない（ID の再利用）', async () => {
    const dir = await tempUserDataDir();
    const { identity } = await spawnLongRunning();
    await recordLeftoverProcesses(dir, {
      processes: [{ pid: identity.pid, created: identity.created - 60_000 }],
      unknownDescendants: false,
    });
    await expect(assertNoLeftoverProcesses(dir)).resolves.toBeUndefined();
  });

  test('作成時刻がわずかに違うプロセスは，Windows では記録したプロセスとはみなさない（Windows 以外は誤差の範囲で同じとみなす）', async () => {
    const dir = await tempUserDataDir();
    const { identity } = await spawnLongRunning();
    await recordLeftoverProcesses(dir, {
      processes: [{ pid: identity.pid, created: identity.created - 500 }],
      unknownDescendants: false,
    });
    // Windows では作成時刻をそのまま読むため誤差を許さず，Windows 以外は経過時間から求めるため誤差を許す
    const removable = await assertNoLeftoverProcesses(dir).then(
      () => true,
      () => false
    );
    expect(removable).toBe(process.platform === 'win32');
  });

  test('記録したプロセスが終了していても，残った子孫のプロセスが動いている間は削除を止め，子孫の終了を確かめられれば削除を許す', async () => {
    const dir = await tempUserDataDir();
    const { parent, child } = await spawnWithChild();
    await recordLeftoverProcesses(dir, {
      processes: [parent.identity],
      unknownDescendants: true,
    });
    await parent.stop();
    await expect(assertNoLeftoverProcesses(dir)).rejects.toThrow();
    expect(await hasLeftoverProcesses(dir)).toBe(true);

    await stopProcess(child);
    const cleared = await assertNoLeftoverProcesses(dir).then(
      () => true,
      () => false
    );
    expect(cleared).toBe(canTraceOrphans);
    expect(await hasLeftoverProcesses(dir)).toBe(!canTraceOrphans);
  });

  test('内容が不正な記録は，プロセスが無い記録とはみなさず，削除を止める', async () => {
    const dir = await tempUserDataDir();
    // 書き込みの途中で失敗した記録や，要素の一部が不正な記録
    for (const text of [
      '{"processes":[',
      '{"processes":[{"pid":"1","created":0}],"unknownDescendants":false}',
      // 終了の時刻が不正な記録（子孫の判定がすべて偽になり，残った子孫を見逃すため）
      '{"processes":[{"pid":1,"created":0,"exited":"invalid"}],"unknownDescendants":true}',
    ]) {
      await writeFile(`${dir}.leftover-processes.json`, text);
      await expect(assertNoLeftoverProcesses(dir)).rejects.toThrow(
        '内容が不正'
      );
    }
  });
});

describe('プロセスの強制終了', () => {
  test('プロセスとその子孫を終了させ，終了を確かめて記録を消す', async () => {
    const dir = await tempUserDataDir();
    const { parent, child } = await spawnWithChild();
    await protectUserData(dir);
    await killProcessTree(parent.identity.pid, dir);
    expect(isAlive(parent.identity.pid)).toBe(false);
    expect(isAlive(child)).toBe(false);
    expect(await hasLeftoverProcesses(dir)).toBe(false);
  });

  test('記録したプロセスの ID が再利用されていれば，再利用したプロセスもその子も終了させない', async () => {
    const dir = await tempUserDataDir();
    const { parent, child } = await spawnWithChild();
    // 記録したプロセスが終了し，同じ ID が後から作られたプロセス（とその子）に再利用された状態
    await recordLeftoverProcesses(dir, {
      processes: [
        { pid: parent.identity.pid, created: parent.identity.created - 60_000 },
      ],
      unknownDescendants: true,
    });
    await killProcessTree(parent.identity.pid, dir).catch(() => undefined);
    expect(isAlive(parent.identity.pid)).toBe(true);
    expect(isAlive(child)).toBe(true);
  });

  test(
    '終了を検知した後に作られたプロセスは，同じ親 ID でも子孫とみなさず終了させない',
    { timeout: 20_000 },
    async () => {
      const dir = await tempUserDataDir();
      const { parent, child } = await spawnWithChild(WITH_DELAYED_CHILD);
      const childIdentity = await identify(child);
      await recordLeftoverProcesses(dir, {
        processes: [parent.identity],
        unknownDescendants: true,
      });
      await parent.stop();
      // 親の作成と子の作成の間（子の作成より許容誤差以上前）に親の終了を検知したことにする。
      // 終了を検知した後に，ID を再利用したプロセスが作って残した子と同じ状況になる
      const exitedAt = childIdentity.created - 2000;
      expect(exitedAt).toBeGreaterThan(parent.identity.created);
      const succeeded = await killProcessTree(
        parent.identity.pid,
        dir,
        exitedAt
      ).then(
        () => true,
        () => false
      );
      // 辿れる OS では子孫が無いことを確かめて記録を消す。辿れない OS では記録を残して失敗する。どちらでも子は終了させない
      expect(succeeded).toBe(canTraceOrphans);
      expect(isAlive(child)).toBe(true);
    }
  );

  test('自ら終了したプロセスが残した子孫も終了させる（辿れない OS では記録を残して失敗する）', async () => {
    const dir = await tempUserDataDir();
    const { parent, child } = await spawnWithChild();
    await recordLeftoverProcesses(dir, {
      processes: [parent.identity],
      unknownDescendants: true,
    });
    await parent.stop();

    const killed = await killProcessTree(parent.identity.pid, dir).then(
      () => true,
      () => false
    );
    expect(killed).toBe(canTraceOrphans);
    expect(isAlive(child)).toBe(!canTraceOrphans);
    expect(await hasLeftoverProcesses(dir)).toBe(!canTraceOrphans);
  });
});

describe('正常に終了したアプリの子孫の確認', () => {
  test('子孫も終了していれば，記録を消す', async () => {
    const dir = await tempUserDataDir();
    const { parent, child } = await spawnWithChild();
    await protectUserData(dir);
    const tree = await snapshotProcessTree(parent.identity.pid, dir);
    await stopProcess(child);
    await parent.stop();
    await confirmTreeExited(tree, dir, 1000);
    expect(await hasLeftoverProcesses(dir)).toBe(false);
  });

  test('待っても子孫が残っていれば，強制終了したうえで失敗させる（終了処理の退行の検知）', async () => {
    const dir = await tempUserDataDir();
    const { parent, child } = await spawnWithChild();
    await protectUserData(dir);
    const tree = await snapshotProcessTree(parent.identity.pid, dir);
    await parent.stop();
    await expect(confirmTreeExited(tree, dir, 1000)).rejects.toThrow(
      '強制終了しました'
    );
    expect(isAlive(child)).toBe(false);
    expect(await hasLeftoverProcesses(dir)).toBe(false);
  });

  test('終了の前に一覧できなかった場合も，終了後に残った子孫を確かめ，強制終了が必要なら失敗させる（辿れない OS では記録を残す）', async () => {
    const dir = await tempUserDataDir();
    const { parent, child } = await spawnWithChild();
    // 起動時と同じく，アプリのプロセスを記録しておく（終了後に子孫を辿る手がかり）
    await protectUserData(dir);
    await recordLeftoverProcesses(dir, {
      processes: [parent.identity],
      unknownDescendants: true,
    });
    await parent.stop();
    await expect(
      confirmExitedTree(parent.identity.pid, dir, Date.now(), 1000)
    ).rejects.toThrow(canTraceOrphans ? '強制終了しました' : '辿れません');
    expect(isAlive(child)).toBe(!canTraceOrphans);
    expect(await hasLeftoverProcesses(dir)).toBe(!canTraceOrphans);
  });
});

describe('子孫のプロセスの一覧', () => {
  test('同じ親の新しい子が，以前に見つけた子の ID を再利用していても，別のプロセスとして子孫に含める', () => {
    const parent = { pid: 100, created: 0 };
    // 以前に見つけた子（終了済み）と，同じ ID を再利用した新しい子
    const previousChild = { pid: 200, created: 10_000 };
    const table = new Map([
      [100, { ppid: 1, created: 0 }],
      [200, { ppid: 100, created: 60_000 }],
    ]);
    expect(listDescendants([parent, previousChild], table)).toEqual([
      { pid: 200, created: 60_000 },
    ]);
  });
});

describe('ps の経過時間の変換', () => {
  test('macOS と Linux の ps の etime の形式（[[日-]時:]分:秒）を秒にする', () => {
    expect(parseElapsedSeconds('01:05')).toBe(65);
    expect(parseElapsedSeconds('02:01:05')).toBe(2 * 3600 + 65);
    expect(parseElapsedSeconds('3-02:01:05')).toBe(3 * 86400 + 2 * 3600 + 65);
    expect(parseElapsedSeconds('abc')).toBeNaN();
    expect(parseElapsedSeconds(undefined)).toBeNaN();
  });
});
