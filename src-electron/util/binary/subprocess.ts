import { ChildProcess, spawn } from 'child_process';
import { ErrorMessage } from 'app/src-electron/schema/error';
import { Failable } from 'app/src-electron/util/error/failable';
import { onQuit } from '../../lifecycle/lifecycle';
import { errorMessage } from '../error/construct';
import { fromRuntimeError, isError } from '../error/error';
import { safeExec } from '../error/failable';
import { decoratePromise } from '../promise/promiseDecorator';
import { sleep } from '../promise/sleep';
import { utilLoggers } from '../utilLogger';
import { Path } from './path';

const loggers = () => utilLoggers().subprocess;

export type ChildProcessPromise = Promise<Failable<undefined>> & {
  finished(): boolean;
  kill(signal?: number | NodeJS.Signals | undefined): Promise<void>;
  write(msg: string): Promise<void>;
};

/**
 * 起動できなかった子プロセスを表す ChildProcessPromise を作る
 *
 * spawn は起動の失敗の多くを error イベントで通知するが，Windows で shell なしに .bat を起動する場合（EINVAL）や
 * 引数に NUL 文字を含む場合などは同期的に例外を投げるため，その失敗を同じ形で返す
 *
 * @param error 起動の失敗
 * @returns 直ちに error で完了する ChildProcessPromise
 */
function failedProcess(error: ErrorMessage): ChildProcessPromise {
  return decoratePromise(Promise.resolve(error), {
    finished: () => true,
    kill: async () => {},
    write: async () => {},
  });
}

function promissifyProcess(
  process: ChildProcess,
  processPath: Path,
  args: string[],
  beforeKill: (child: ChildProcessPromise) => void | Promise<void> = () => {},
  beforeKillTimeout = 1000
): ChildProcessPromise {
  const logger = loggers().promissifyProcess({
    command: `${processPath.quotedPath} ${args.join(' ')}`,
  });
  logger.info('start');

  let isFinished = false;

  function onExit(code: number | null): Failable<undefined> {
    if (code === 0 || code === null) return undefined;
    return errorMessage.system.subprocess({
      processPath: processPath.quotedPath,
      args,
      exitcode: code,
    });
  }

  const executor: (
    resolve: (
      value: Failable<undefined> | PromiseLike<Failable<undefined>>
    ) => void
  ) => void = (resolve) => {
    process.on('exit', (code) => {
      logger.info(['success', code]);
      isFinished = true;
      // プロセスkillの購読を解除
      dispatch();
      resolve(onExit(code));
    });
    process.on('error', (err) => {
      logger.error(err);
      isFinished = true;
      // プロセスkillの購読を解除
      dispatch();
      resolve(fromRuntimeError(err));
    });
  };

  const exited = new Promise(executor);

  const kill = async (
    signal?: number | NodeJS.Signals | undefined
  ): Promise<void> => {
    if (process.exitCode === null) {
      // killの前処理
      await Promise.any([beforeKill(promise), sleep(beforeKillTimeout)]);
      const killed = safeExec(() => process.kill(signal));
      if (isError(killed)) logger.warn('failed to kill process', killed);
    }
  };

  // アプリケーション終了時にプロセスをkill
  const dispatch = onQuit(async () => kill(), true);

  // 終了直後のプロセスへの書き込み（EPIPE など）は error イベントで通知されるため，ログに残す
  // （リスナーが無いと未処理のエラーとしてメインプロセスの例外になる）
  process.stdin?.on('error', (err) => logger.warn(err));

  const write = async (msg: string) =>
    new Promise<void>((resolve) => {
      if (process.stdin) process.stdin.write(`${msg}\n`, () => resolve());
      else resolve();
    });
  // 終了を待つ Promise に，プロセスを操作するメソッドを付け足す
  const promise: ChildProcessPromise = decoratePromise(exited, {
    finished: () => isFinished,
    kill,
    write,
  });
  return promise;
}

/**
 * 標準入出力をやり取りできる子プロセスを起動する
 *
 * シェルを介さずに実行ファイルを直接起動するため，引数はエスケープや引用符で囲む必要がなく，
 * スペースやシェルの特殊文字を含む値もそのまま1つの引数として渡される
 *
 * @param process 起動する実行ファイルのパス
 * @param args 実行ファイルに渡す引数（1要素が1つの引数となる）
 * @param onout 標準出力を受け取るコールバック（未指定の場合は出力を破棄する）
 * @param onerr 標準エラー出力を受け取るコールバック（未指定の場合は出力を破棄する）
 * @param cwd 作業ディレクトリ
 * @param beforeKill プロセスをkillする前に実行する処理
 * @param beforeKillTimeout `beforeKill`の完了を待つ最大時間（ミリ秒）
 * @param env 子プロセスの環境変数（未指定の場合は親プロセスの環境変数を引き継ぐ）
 */
export const interactiveProcess = (
  process: Path,
  args: string[],
  onout: ((chunk: string) => void) | undefined,
  onerr: ((chunk: string) => void) | undefined,
  cwd: Path | undefined = undefined,
  beforeKill: (child: ChildProcessPromise) => void | Promise<void> = () => {},
  beforeKillTimeout = 1000,
  env: NodeJS.ProcessEnv | undefined = undefined
): ChildProcessPromise => {
  const child = safeExec(() =>
    spawn(process.path, args, {
      cwd: cwd?.path,
      env,
      stdio: ['pipe', onout ? 'pipe' : 'ignore', onerr ? 'pipe' : 'ignore'],
    })
  );
  if (isError(child)) return failedProcess(child);

  if (onout) {
    child.stdout?.setEncoding('utf-8');
    child.stdout?.on('data', onout);
  }

  if (onerr) {
    child.stderr?.setEncoding('utf-8');
    child.stderr?.on('data', onerr);
  }

  const result = promissifyProcess(
    child,
    process,
    args,
    beforeKill,
    beforeKillTimeout
  );

  return result;
};

/**
 * 子プロセスを起動して終了を待つ
 *
 * `interactiveProcess`と同様に，シェルを介さずに実行ファイルを直接起動する
 *
 * @param process 起動する実行ファイルのパス
 * @param args 実行ファイルに渡す引数（1要素が1つの引数となる）
 * @param cwd 作業ディレクトリ
 */
export function execProcess(
  process: Path,
  args: string[],
  cwd: Path | undefined = undefined
): ChildProcessPromise {
  const child = safeExec(() => spawn(process.path, args, { cwd: cwd?.path }));
  if (isError(child)) return failedProcess(child);
  return promissifyProcess(child, process, args);
}
