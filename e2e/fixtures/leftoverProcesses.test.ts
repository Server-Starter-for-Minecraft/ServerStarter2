import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import {
  assertNoLeftoverProcesses,
  hasLeftoverProcesses,
  recordLeftoverProcesses,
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

/**
 * 終了するまで動き続けるプロセスを起動する
 *
 * @returns プロセスの ID と，プロセスを終了させて終了を待つ関数
 */
function spawnLongRunning() {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const stop = async () => {
    child.kill();
    await exited;
  };
  onTestFinished(stop);
  if (child.pid === undefined) throw new Error('プロセスを起動できません');
  return { pid: child.pid, stop };
}

describe('終了を確認できなかったプロセスの記録', () => {
  test('記録が無ければ，userData を削除してよい', async () => {
    const dir = await tempUserDataDir();
    expect(await hasLeftoverProcesses(dir)).toBe(false);
    await expect(assertNoLeftoverProcesses(dir)).resolves.toBeUndefined();
  });

  test('記録したプロセスが動いている間は削除を止め，終了した後は記録を消して削除を許す', async () => {
    const dir = await tempUserDataDir();
    const leftover = spawnLongRunning();
    // 記録はファイルに残るため，別のワーカー（再試行・次のテスト）から確かめても残っている
    await recordLeftoverProcesses(dir, {
      pids: [leftover.pid],
      unknownDescendants: false,
    });
    expect(await hasLeftoverProcesses(dir)).toBe(true);
    await expect(assertNoLeftoverProcesses(dir)).rejects.toThrow(
      `${leftover.pid}`
    );
    expect(await hasLeftoverProcesses(dir)).toBe(true);

    await leftover.stop();
    await expect(assertNoLeftoverProcesses(dir)).resolves.toBeUndefined();
    expect(await hasLeftoverProcesses(dir)).toBe(false);
  });

  test('子孫のプロセスの終了を確かめられなかった場合は，記録したプロセスが終了していても削除を止める', async () => {
    const dir = await tempUserDataDir();
    const leftover = spawnLongRunning();
    await leftover.stop();
    await recordLeftoverProcesses(dir, {
      pids: [leftover.pid],
      unknownDescendants: true,
    });
    await expect(assertNoLeftoverProcesses(dir)).rejects.toThrow(
      'leftover-processes.json を削除'
    );
    expect(await hasLeftoverProcesses(dir)).toBe(true);
  });
});
