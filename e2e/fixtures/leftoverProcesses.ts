/**
 * 強制終了しても終了を確認できなかったプロセスの記録
 *
 * プロセスがファイルを握ったまま userData を削除・退避すると，中途半端に消えたり，残ったプロセスが書き込み続けたりする。
 * userData のパスはテストをまたいで同じで，失敗後の再試行では Playwright のワーカー（このモジュールの状態）も作り直されるため，
 * 記録はメモリではなく userData の隣のファイルに残し，後始末と次のテストの開始時の削除の前に確かめる
 */
import { readFile, rm, writeFile } from 'node:fs/promises';

/** 記録の内容 */
interface LeftoverRecord {
  /** 終了を確認できなかったプロセスの ID */
  pids: number[];
  /** 子孫のプロセスを一覧できず，終了を確認できていないプロセスが他にもありうるか */
  unknownDescendants: boolean;
}

/**
 * userData に対応する記録のファイル（userData の中に置くと，userData と一緒に削除されるため隣に置く）
 *
 * @param userDataDir userData
 * @returns 記録のファイルのパス
 */
function recordPath(userDataDir: string) {
  return `${userDataDir}.leftover-processes.json`;
}

/**
 * 終了を確認できなかったプロセスを記録する
 *
 * @param userDataDir そのプロセスが使っていた userData
 * @param record 終了を確認できなかったプロセス
 */
export async function recordLeftoverProcesses(
  userDataDir: string,
  record: LeftoverRecord
) {
  await writeFile(recordPath(userDataDir), JSON.stringify(record));
}

/**
 * 終了を確認できなかったプロセスの記録があるか
 *
 * @param userDataDir userData
 * @returns 記録があれば true
 */
export async function hasLeftoverProcesses(userDataDir: string) {
  return (await readRecord(userDataDir)) !== undefined;
}

/**
 * 記録したプロセスがすべて終了していることを確かめ，記録を消す（userData を削除する前に呼ぶ）
 *
 * 子孫のプロセスを一覧できなかった記録は，残ったプロセスを特定できないため，手で確かめて記録を消すまで失敗させる
 *
 * @param userDataDir userData
 * @throws 記録したプロセスがまだ動いている場合，または終了を確かめられない場合
 */
export async function assertNoLeftoverProcesses(userDataDir: string) {
  const record = await readRecord(userDataDir);
  if (record === undefined) return;
  const path = recordPath(userDataDir);
  // PID はすぐ再利用されるため，無関係のプロセスを終了させないよう，記録を手で消す手順も示す
  const howToClear = `残ったプロセス（Minecraft サーバーの Java など）を終了させてから実行し直してください。該当するプロセスが無いことを確かめた場合は，${path} を削除してください`;
  if (record.unknownDescendants) {
    throw new Error(
      `前回のテストで子孫のプロセスの終了を確かめられなかったため，${userDataDir} を削除できません。${howToClear}`
    );
  }
  const alive = record.pids.filter(isAlive);
  if (alive.length > 0) {
    throw new Error(
      `前回のテストで終了を確認できなかったプロセスが動いているため，${userDataDir} を削除できません（PID: ${alive.join(', ')}）。${howToClear}`
    );
  }
  await rm(path, { force: true });
}

/**
 * 記録を読む
 *
 * @param userDataDir userData
 * @returns 記録（記録が無ければ undefined）
 */
async function readRecord(userDataDir: string) {
  const text = await readFile(recordPath(userDataDir), 'utf8').catch(
    (e: unknown) => {
      if (e instanceof Error && 'code' in e && e.code === 'ENOENT') {
        return undefined;
      }
      throw e;
    }
  );
  if (text === undefined) return undefined;
  const record: unknown = JSON.parse(text);
  if (
    typeof record !== 'object' ||
    record === null ||
    !('pids' in record) ||
    !Array.isArray(record.pids) ||
    !('unknownDescendants' in record) ||
    typeof record.unknownDescendants !== 'boolean'
  ) {
    throw new Error(`${recordPath(userDataDir)} の内容が不正です`);
  }
  return {
    pids: record.pids.filter((pid): pid is number => Number.isInteger(pid)),
    unknownDescendants: record.unknownDescendants,
  };
}

/**
 * プロセスが動いているか
 *
 * @param pid プロセスの ID
 * @returns 動いていれば true（権限が無く確かめられない場合も，動いているものとして扱う）
 */
export function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Error && 'code' in e && e.code === 'EPERM';
  }
}
