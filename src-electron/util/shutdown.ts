import { exec } from 'child_process';
import { Failable } from '../schema/error';
import { fromRuntimeError, isError } from './error/error';
import { safeExec } from './error/failable';
import { osPlatform } from './os/os';

/**
 * PCをシャットダウンする
 *
 * @returns シャットダウンのコマンドを実行できなかった場合はエラー
 */
export async function shutdown(): Promise<Failable<void>> {
  switch (osPlatform) {
    case 'windows-x64':
      return shutdownWindows();
    case 'mac-os':
    case 'mac-os-arm64':
      return shutdownMac();
    case 'debian':
    case 'redhat':
      return shutdownLinux();
  }
}

/**
 * コマンドを実行し，終了を待つ
 *
 * @param command 実行するコマンド
 * @returns 実行できなかった・失敗した場合はエラー
 */
async function promiseProcess(command: string): Promise<Failable<void>> {
  return new Promise<Failable<void>>((resolve) => {
    // 起動の失敗の多くはコールバックで通知されるが，引数が不正な場合などは同期的に例外を投げる
    const started = safeExec(() =>
      exec(command, (error) =>
        resolve(error === null ? undefined : fromRuntimeError(error))
      )
    );
    if (isError(started)) resolve(started);
  });
}

async function shutdownWindows() {
  return promiseProcess('shutdown /s /t 0');
}

async function shutdownMac() {
  return promiseProcess(
    'osascript -e \'tell app "System Events" to shut down\''
  );
}

async function shutdownLinux() {
  // Linuxのディストリビューションによって効果ないこともある
  return promiseProcess('systemctl poweroff');
}
