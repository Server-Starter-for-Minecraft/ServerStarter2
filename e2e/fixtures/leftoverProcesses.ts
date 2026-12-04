/**
 * アプリのプロセスが userData を使っている（終了を確認できていない）ことを示す記録と，プロセスの終了
 *
 * プロセスがファイルを握ったまま userData を削除・退避すると，中途半端に消えたり，残ったプロセスが書き込み続けたりする。
 * userData のパスはテストをまたいで同じで，失敗後の再試行では Playwright のワーカー（このモジュールの状態）も作り直されるため，
 * 記録はメモリではなく userData の隣のファイルに残し，後始末と次のテストの開始時の削除の前に確かめる。
 *
 * 記録はアプリの起動前に作り，終了を確認してから消す。終了を確認できなかった場合に記録を作るのではないため，
 * 記録の更新に失敗しても，テストが中断されても，記録が残って userData は削除されない。
 *
 * プロセスの ID はすぐ再利用されるため，プロセスは ID と作成時刻の組で特定する。
 * 再利用された ID のプロセスを記録したプロセスとみなしたり，その子を子孫とみなして終了させたりしないためである
 */
import { execFile } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

/** プロセス（ID と作成時刻の組で特定する） */
export interface ProcessIdentity {
  /** プロセスの ID */
  pid: number;
  /** 作成時刻（UNIX 時刻のミリ秒） */
  created: number;
  /**
   * 終了を検知した時刻（UNIX 時刻のミリ秒。分かっている場合だけ）
   *
   * 終了の後に ID が再利用され，再利用したプロセスも終了していると，その子を作成時刻だけでは見分けられないため，
   * これより後に作られたプロセスは子とみなさない
   */
  exited?: number;
}

/** 記録の内容 */
interface LeftoverRecord {
  /** 終了を確認できていないプロセス */
  processes: ProcessIdentity[];
  /** `processes` の子孫のプロセスも，終了を確認できていないか */
  unknownDescendants: boolean;
}

/** 動いているプロセスの一覧（ID から，親の ID と作成時刻） */
export type ProcessTable = Map<number, { ppid: number; created: number }>;

/**
 * 作成時刻の誤差（ミリ秒）
 *
 * Windows では作成時刻をそのまま読むため，同じプロセスは常に同じ値になる（誤差は無い）。
 * Windows 以外では経過秒数（切り捨て）と ps の実行の後の時刻から求めるため，求めるたびに最大で 1 秒と ps の実行時間ほどずれる。
 * 同じプロセスとみなす作成時刻の差，および子とみなす親との作成時刻の差に使う
 */
const CREATED_TOLERANCE = process.platform === 'win32' ? 0 : 3000;

/** 強制終了したプロセスが終了するまで待つ時間 */
const KILL_TIMEOUT = 30_000;

/** アプリの終了後に，子孫のプロセス（サーバーの Java など）が自ら終了するまで待つ時間 */
const EXIT_GRACE = 30_000;

/**
 * アプリの終了後に，子孫のプロセスの確認と強制終了にかかる時間の上限（フィクスチャの後始末の制限時間に使う）
 *
 * 自ら終了するのを待つ時間と，強制終了した後に終了を待つ時間に，一覧（PowerShell の起動）にかかる時間の余裕を足す
 */
export const PROCESS_CLEANUP_TIMEOUT = EXIT_GRACE + KILL_TIMEOUT + 30_000;

/** 親が終了しても，子の親の ID が書き換わらず子孫を辿れるか（Windows 以外では init などに付け替えられる） */
const canTraceOrphans = process.platform === 'win32';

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
 * 記録が残ったときの対処の手順
 *
 * @param userDataDir userData
 * @returns 対処の手順
 */
function howToClear(userDataDir: string) {
  // ID の再利用などで，無関係のプロセスを終了させないよう，記録を手で消す手順も示す
  return `残ったプロセス（ServerStarter2 や Minecraft サーバーの Java など）を終了させてから実行し直してください。該当するプロセスが無いことを確かめた場合は，${recordPath(userDataDir)} を削除してください`;
}

/**
 * アプリを起動する前に，userData を使うプロセスがあることを記録する（記録できなければ例外を投げ，起動させない）
 *
 * 起動するプロセスはまだ分からないため，起動後に `recordLeftoverProcesses` で記録する。
 * 終了を確認できていない前のアプリの記録を上書きしないよう，記録が既にある場合も失敗させる
 *
 * @param userDataDir アプリに使わせる userData
 * @throws 記録を作れない場合，または記録が既にある場合
 */
export async function protectUserData(userDataDir: string) {
  const record: LeftoverRecord = { processes: [], unknownDescendants: true };
  await writeFile(recordPath(userDataDir), JSON.stringify(record), {
    flag: 'wx',
  });
}

/**
 * 終了を確認できていないプロセスを記録する（記録を上書きする）
 *
 * @param userDataDir そのプロセスが使っている userData
 * @param record 終了を確認できていないプロセス
 */
export async function recordLeftoverProcesses(
  userDataDir: string,
  record: LeftoverRecord
) {
  await writeFile(recordPath(userDataDir), JSON.stringify(record));
}

/**
 * userData を使うプロセスがすべて終了したことを確認した後に，記録を消す
 *
 * @param userDataDir userData
 */
export async function releaseUserData(userDataDir: string) {
  await rm(recordPath(userDataDir), { force: true });
}

/**
 * 終了を確認できていないプロセスの記録があるか
 *
 * @param userDataDir userData
 * @returns 記録があれば true
 */
export async function hasLeftoverProcesses(userDataDir: string) {
  return (await readRecord(userDataDir)) !== undefined;
}

/**
 * 記録したプロセスとその子孫がすべて終了していることを確かめ，記録を消す（userData を削除する前に呼ぶ）
 *
 * 子孫の終了を確認できていない記録は，Windows では終了した親の子孫を辿って確かめる。
 * それ以外の OS では子孫を辿れないため，手で確かめて記録を消すまで失敗させる
 *
 * @param userDataDir userData
 * @throws 記録したプロセスやその子孫が動いている場合，または終了を確かめられない場合
 */
export async function assertNoLeftoverProcesses(userDataDir: string) {
  const record = await readRecord(userDataDir);
  if (record === undefined) return;
  const table = await listProcesses();
  const running = [
    ...record.processes.filter((p) => isRunning(p, table)),
    ...(record.unknownDescendants
      ? listDescendants(record.processes, table)
      : []),
  ];
  if (running.length > 0) {
    throw new Error(
      `前回のテストで終了を確認できなかったプロセスが動いているため，${userDataDir} を削除できません（PID: ${running.map((p) => p.pid).join(', ')}）。${howToClear(userDataDir)}`
    );
  }
  // 起動の直後に中断された（記録したプロセスが無い）場合や，親の終了後に子孫を辿れない OS では確かめられない
  if (
    record.unknownDescendants &&
    (record.processes.length === 0 || !canTraceOrphans)
  ) {
    throw new Error(
      `前回のテストでプロセスの終了を確かめられなかったため，${userDataDir} を削除できません。${howToClear(userDataDir)}`
    );
  }
  await rm(recordPath(userDataDir), { force: true });
}

/**
 * プロセスとその子孫のプロセス（Minecraft サーバーの Java など）を強制終了し，すべて終了したことを確かめる
 *
 * プロセスが既に終了している場合も，残った子孫を終了させる（記録したプロセスの作成時刻を使い，ID が再利用されていても誤って終了させない）。
 * 終了を確認できた場合だけ，userData を使うプロセスの記録（`protectUserData`）を消す。
 * 確認できなかった場合は記録を残すため，後始末でも次のテストでも userData を削除・退避しない
 *
 * @param pid 終了するプロセスの ID（起動できず ID が無い場合は undefined）
 * @param userDataDir そのプロセスが使っている userData
 * @param exitedAt プロセスが既に終了している場合，終了を検知した時刻
 * @throws 時間内に終了を確認できなかった場合
 */
export async function killProcessTree(
  pid: number | undefined,
  userDataDir: string,
  exitedAt?: number
) {
  // ID が無いのはプロセスを起動できなかった場合（終了させるプロセスが無い）
  if (pid === undefined) {
    await releaseUserData(userDataDir);
    return;
  }
  const found = await findTargets(pid, userDataDir, exitedAt).then(
    (targets) => ({ targets, error: undefined }),
    (e: unknown) => ({ targets: undefined, error: e })
  );
  // 一覧できない場合は，ID が再利用された別のプロセスかもしれないため，ここでは何も終了させない
  // （呼び出し元が，自ら起動したプロセスの handle で終了させる）
  if (found.targets !== undefined) {
    await killAll(found.targets.map((p) => p.pid));
  }
  const remaining = await waitForExit(found.targets ?? [], KILL_TIMEOUT).catch(
    (e: unknown) => {
      throw new AggregateError(
        [found.error, e].filter((x) => x !== undefined),
        `${userDataDir} は削除・退避せずに残します（${String(e)}）`
      );
    }
  );
  if (found.targets !== undefined && remaining.length === 0) {
    await releaseUserData(userDataDir);
    return;
  }
  const reason =
    found.targets === undefined
      ? `子孫のプロセスを一覧できず，終了を確認できませんでした（${String(found.error)}）`
      : `強制終了したプロセスが ${KILL_TIMEOUT / 1000} 秒以内に終了しませんでした（PID: ${remaining.map((p) => p.pid).join(', ')}）`;
  const error = new Error(
    `${reason}。${userDataDir} は削除・退避せずに残します`
  );
  // 次のテストで終了を確かめられるよう，記録を詳しくする（失敗しても起動前に作った記録が残るため，userData は保護される）
  if (found.targets !== undefined) {
    await recordLeftoverProcesses(userDataDir, {
      processes: remaining,
      unknownDescendants: false,
    }).catch((recordError: unknown) => {
      throw new AggregateError([error, recordError], error.message);
    });
  }
  throw error;
}

/**
 * 動いているプロセスとその子孫を一覧する（正常に終了させる前に呼び，終了後に `confirmTreeExited` で確かめる）
 *
 * 親が終了すると，Windows 以外の OS では子孫を辿れなくなるため，終了させる前に一覧しておく
 *
 * 終了させた後に一覧する場合は，終了を検知した時刻を渡す（終了したプロセスの子孫は，Windows でだけ辿れる）
 *
 * @param pid プロセスの ID
 * @param userDataDir そのプロセスが使っている userData
 * @param exitedAt プロセスが既に終了している場合，終了を検知した時刻
 * @returns プロセスとその子孫
 * @throws 一覧できない場合，または終了済みのプロセスの子孫を辿れない場合
 */
export async function snapshotProcessTree(
  pid: number,
  userDataDir: string,
  exitedAt?: number
) {
  return findTargets(pid, userDataDir, exitedAt);
}

/**
 * 正常に終了したアプリの子孫のプロセスも，終了したことを確かめて記録を消す
 *
 * 少し遅れて終了するプロセスもあるため，しばらく待つ。それでも残っていれば強制終了し，
 * アプリの終了処理の退行（サーバーの Java が残るなど）として失敗させる
 *
 * @param tree 終了させる前に一覧したプロセスとその子孫（`snapshotProcessTree`）
 * @param userDataDir そのプロセスが使っていた userData
 * @param grace 自ら終了するまで待つ時間
 * @throws 待っても終了しないプロセスがあった場合
 */
export async function confirmTreeExited(
  tree: ProcessIdentity[],
  userDataDir: string,
  grace = EXIT_GRACE
) {
  const remaining = await waitForExit(tree, grace, false);
  if (remaining.length === 0) {
    await releaseUserData(userDataDir);
    return;
  }
  const pids = remaining.map((p) => p.pid).join(', ');
  await killAll(remaining.map((p) => p.pid));
  const left = await waitForExit(remaining, KILL_TIMEOUT);
  if (left.length === 0) {
    await releaseUserData(userDataDir);
    throw new Error(
      `アプリの終了後も ${grace / 1000} 秒以上プロセスが残っていたため，強制終了しました（PID: ${pids}）`
    );
  }
  const error = new Error(
    `アプリの終了後もプロセスが残り，強制終了しても終了しませんでした（PID: ${left.map((p) => p.pid).join(', ')}）。${userDataDir} は削除・退避せずに残します`
  );
  await recordLeftoverProcesses(userDataDir, {
    processes: left,
    unknownDescendants: false,
  }).catch((recordError: unknown) => {
    throw new AggregateError([error, recordError], error.message);
  });
  throw error;
}

/**
 * 終了したアプリが残した子孫のプロセスを，終了後に一覧して確かめる（終了させる前に一覧できなかった場合に使う）
 *
 * `confirmTreeExited` と同じく，待っても残っていれば強制終了したうえで失敗させる（強制終了で片付けたことを成功として扱わない）。
 * 終了したプロセスの子孫を辿れない OS や，一覧できない場合は，記録を残して失敗させる
 *
 * @param pid 終了したアプリのプロセスの ID
 * @param userDataDir そのプロセスが使っていた userData
 * @param exitedAt アプリの終了を検知した時刻
 * @param grace 自ら終了するまで待つ時間
 * @throws 子孫が残っていた場合，または終了を確かめられない場合
 */
export async function confirmExitedTree(
  pid: number,
  userDataDir: string,
  exitedAt: number | undefined,
  grace = EXIT_GRACE
) {
  const tree = await findTargets(pid, userDataDir, exitedAt);
  await confirmTreeExited(tree, userDataDir, grace);
}

/**
 * 強制終了するプロセス（プロセス自体と，その子孫）を探す
 *
 * @param pid プロセスの ID
 * @param userDataDir そのプロセスが使っている userData（終了済みのプロセスの作成時刻を記録から読む）
 * @returns 動いている，終了させるプロセス
 * @throws 一覧できない場合，または終了済みのプロセスの子孫を辿れない場合
 */
async function findTargets(
  pid: number,
  userDataDir: string,
  exitedAt?: number
) {
  const table = await listProcesses();
  // 記録した作成時刻で特定する（同じ ID が別のプロセスに再利用されていても，そのプロセスやその子を終了させないため）。
  // 記録に無い場合だけ，いま動いているプロセスを本人とみなす（起動の直後で，記録する前に失敗した場合）
  const recorded = (await readRecord(userDataDir))?.processes.find(
    (p) => p.pid === pid
  );
  const listed = table.get(pid);
  const identified =
    recorded ??
    (listed === undefined ? undefined : { pid, created: listed.created });
  const root =
    identified === undefined ? undefined : { ...identified, exited: exitedAt };
  if (root === undefined) {
    throw new Error(`終了したプロセス ${pid} の記録が無く，子孫を辿れません`);
  }
  const running = isRunning(root, table);
  if (!running && !canTraceOrphans) {
    throw new Error(`終了したプロセス ${pid} の子孫は，この OS では辿れません`);
  }
  return [...(running ? [root] : []), ...listDescendants([root], table)];
}

/**
 * プロセスを強制終了する（終了したかは呼び出し元で確かめる）
 *
 * @param pids プロセスの ID
 */
async function killAll(pids: number[]) {
  if (pids.length === 0) return;
  if (process.platform === 'win32') {
    // 子孫は作成時刻で親子を確かめて一覧済みのため，親の ID だけで子を辿る /T は付けない（ID が再利用された無関係のプロセスの子を終了させないため）。
    // 一覧の後に生まれた子孫は，呼び出し元が一覧し直して終了させる。
    // 終了済みのプロセスを含むと失敗するため，taskkill の結果ではなく，呼び出し元で実際に終了したかを確かめる
    await promisify(execFile)('taskkill', [
      '/F',
      ...pids.flatMap((pid) => ['/PID', `${pid}`]),
    ]).catch(() => undefined);
  } else {
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // すでに終了している場合は何もしない（終了したかは呼び出し元で確かめる）
      }
    }
  }
}

/**
 * プロセスとその子孫が終了するまで待つ
 *
 * 一覧した後に生まれた子孫も終了を確かめるため，待つたびに子孫を一覧し直す
 *
 * @param targets プロセス
 * @param timeout 待つ時間
 * @param kill 待つ間，動いているプロセスを強制終了するか
 * @returns 時間内に終了しなかったプロセス
 */
async function waitForExit(
  targets: ProcessIdentity[],
  timeout: number,
  kill = true
) {
  const deadline = Date.now() + timeout;
  // 一度見つけた子孫も起点にする（その子孫が終了した後も，その子孫が作った孫を辿れるようにする）
  const known = [...targets];
  for (;;) {
    const table = await listProcesses();
    // 同じ時点で同じ ID のプロセスは 1 つだけのため，ID で重複を除く
    const alive = [
      ...known.filter((p) => isRunning(p, table)),
      ...listDescendants(known, table),
    ].filter((p, i, all) => all.findIndex((q) => q.pid === p.pid) === i);
    for (const p of alive) {
      // Windows 以外では作成時刻を一覧のたびに求め直してずれるため，誤差の範囲で同じプロセスとみなす
      if (!known.some((k) => isSameProcess(k, p))) known.push(p);
    }
    if (alive.length === 0 || Date.now() >= deadline) return alive;
    // 一覧の直後に生まれた子孫も強制終了する
    if (kill) await killAll(alive.map((p) => p.pid));
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/**
 * 動いているプロセスを特定する（記録に残すため）
 *
 * @param pid プロセスの ID
 * @returns プロセス（動いていなければ undefined）
 */
export async function identifyProcess(pid: number) {
  const found = (await listProcesses()).get(pid);
  return found === undefined ? undefined : { pid, created: found.created };
}

/**
 * プロセスが動いているか（同じ ID でも作成時刻が違えば，ID が再利用された別のプロセスとみなす）
 *
 * @param target プロセス
 * @param table 動いているプロセスの一覧
 * @returns 動いていれば true
 */
function isRunning(target: ProcessIdentity, table: ProcessTable) {
  const found = table.get(target.pid);
  return (
    found !== undefined &&
    isSameProcess(target, { pid: target.pid, created: found.created })
  );
}

/**
 * 同じプロセスか（ID が同じで，作成時刻の差が誤差の範囲）
 *
 * @param a プロセス
 * @param b プロセス
 * @returns 同じプロセスなら true
 */
function isSameProcess(a: ProcessIdentity, b: ProcessIdentity) {
  return (
    a.pid === b.pid && Math.abs(a.created - b.created) <= CREATED_TOLERANCE
  );
}

/**
 * プロセスの ID が，別のプロセスに再利用されているか
 *
 * @param target プロセス
 * @param table 動いているプロセスの一覧
 * @returns 同じ ID で作成時刻の違うプロセスが動いていれば true
 */
function isReused(target: ProcessIdentity, table: ProcessTable) {
  return table.has(target.pid) && !isRunning(target, table);
}

/**
 * 動いている子孫のプロセスを一覧する
 *
 * 親より前に作られたプロセスは，親の ID が再利用される前の別のプロセスの子のため，子孫とみなさない。
 * 親が終了して ID が再利用されている場合，再利用した後に作られたプロセスや，親の終了を検知した後に作られたプロセスも子孫とみなさない
 *
 * @param roots 親のプロセス（終了していてもよい）
 * @param table 動いているプロセスの一覧
 * @returns 子孫のプロセス（`roots` は含まない）
 */
export function listDescendants(roots: ProcessIdentity[], table: ProcessTable) {
  const result: ProcessIdentity[] = [];
  const queue = [...roots];
  for (
    let parent = queue.shift();
    parent !== undefined;
    parent = queue.shift()
  ) {
    // 親が終了して ID が別のプロセスに再利用されている場合，再利用した後に作られたプロセスは，再利用したプロセスの子である
    const reusedAt = isReused(parent, table)
      ? table.get(parent.pid)?.created
      : undefined;
    for (const [pid, info] of table) {
      const isChild =
        info.ppid === parent.pid &&
        info.created >= parent.created - CREATED_TOLERANCE &&
        (reusedAt === undefined || info.created < reusedAt) &&
        (parent.exited === undefined ||
          info.created <= parent.exited + CREATED_TOLERANCE);
      // ID の再利用で親子関係が循環していても止まるよう，一度見たプロセスは辿らない
      // 同じ ID でも作成時刻の違う（ID が再利用された）プロセスは，別のプロセスとして辿る
      const child = { pid, created: info.created };
      const seen =
        roots.some((p) => isSameProcess(p, child)) ||
        result.some((p) => isSameProcess(p, child));
      if (!isChild || seen) continue;
      result.push(child);
      queue.push(child);
    }
  }
  return result;
}

/**
 * 動いているプロセスを一覧する
 *
 * @returns ID から，親の ID と作成時刻
 */
async function listProcesses(): Promise<ProcessTable> {
  const { stdout } =
    process.platform === 'win32'
      ? await promisify(execFile)('powershell', [
          '-NoProfile',
          '-Command',
          // 作成時刻の無いプロセス（System など）は 0 とする
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 })" }',
        ])
      : // 経過秒数の etimes は macOS の ps に無いため，どちらにもある etime（[[日-]時:]分:秒）を使う
        await promisify(execFile)('ps', ['-A', '-o', 'pid=,ppid=,etime=']);
  // 経過時間は ps の実行時点のものなので，実行の後の時刻から引く
  const now = Date.now();
  const table: ProcessTable = new Map();
  for (const line of stdout.split('\n')) {
    const [pidText, ppidText, timeText] = line.trim().split(/\s+/);
    const pid = Number(pidText);
    const ppid = Number(ppidText);
    // Windows 以外では作成からの経過時間から求める
    const created =
      process.platform === 'win32'
        ? Number(timeText)
        : now - parseElapsedSeconds(timeText) * 1000;
    if (![pid, ppid, created].every(Number.isInteger)) continue;
    table.set(pid, { ppid, created });
  }
  return table;
}

/**
 * ps の経過時間（`[[日-]時:]分:秒`）を秒に変換する
 *
 * @param text 経過時間
 * @returns 秒（形式が違えば NaN）
 */
export function parseElapsedSeconds(text: string | undefined) {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text ?? '');
  if (match === null) return NaN;
  const [days, hours, minutes, seconds] = match
    .slice(1)
    .map((x) => Number(x ?? 0));
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}

/**
 * 記録を読む
 *
 * @param userDataDir userData
 * @returns 記録（記録が無ければ undefined）
 * @throws 記録の内容が不正な場合（書き込みの途中で失敗した場合など。プロセスが無いとはみなさない）
 */
async function readRecord(
  userDataDir: string
): Promise<LeftoverRecord | undefined> {
  const path = recordPath(userDataDir);
  const text = await readFile(path, 'utf8').catch((e: unknown) => {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') {
      return undefined;
    }
    throw e;
  });
  if (text === undefined) return undefined;
  const invalid = () =>
    new Error(
      `${path} の内容が不正なため，${userDataDir} を削除できません。${howToClear(userDataDir)}`
    );
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch (e) {
    throw new AggregateError([e], invalid().message);
  }
  if (!isLeftoverRecord(record)) throw invalid();
  return record;
}

/**
 * 記録の形式か
 *
 * @param value 読んだ値
 * @returns 記録の形式なら true（要素の一部でも不正なら false。不正な要素を捨てると，プロセスが無い記録として消してしまうため）
 */
function isLeftoverRecord(value: unknown): value is LeftoverRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'unknownDescendants' in value &&
    typeof value.unknownDescendants === 'boolean' &&
    'processes' in value &&
    Array.isArray(value.processes) &&
    value.processes.every(
      (p: unknown) =>
        typeof p === 'object' &&
        p !== null &&
        'pid' in p &&
        Number.isInteger(p.pid) &&
        'created' in p &&
        Number.isInteger(p.created) &&
        // 終了の時刻は省略できるが，あれば整数でなければならない（不正な値では子孫の判定がすべて偽になり，子孫を見逃すため）
        (!('exited' in p) ||
          p.exited === undefined ||
          Number.isInteger(p.exited))
    )
  );
}
