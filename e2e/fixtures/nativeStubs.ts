/**
 * OS のネイティブな UI（ファイル選択ダイアログ・エクスプローラー・ブラウザ）の差し替え
 *
 * ネイティブのダイアログは Playwright から操作できず，エクスプローラーやブラウザが開くと
 * テストの環境（CI など）を汚すため，メインプロセスの Electron の API を差し替える。
 * 差し替えた API は呼び出しを記録し，テストから「何が開かれようとしたか」を検証できるようにする
 */
import type { ElectronApplication } from '@playwright/test';

/** メインプロセスに置く，差し替えの状態 */
interface NativeStubState {
  /** 次以降のファイル選択ダイアログで選ばれるパス（先頭から順に使う。空ならキャンセル扱い） */
  openDialogQueue: string[][];
  /** `shell.openPath` で開こうとしたパス */
  openedPaths: string[];
  /** `shell.openExternal` で開こうとした URL */
  openedUrls: string[];
}

declare global {
  var __e2eNativeStub: NativeStubState | undefined;
}

/**
 * ネイティブの UI を差し替える（アプリの起動直後に 1 度だけ呼ぶ）
 *
 * @param app 起動したアプリ
 */
export async function installNativeStubs(app: ElectronApplication) {
  await app.evaluate(({ dialog, shell }) => {
    const state: NativeStubState = {
      openDialogQueue: [],
      openedPaths: [],
      openedUrls: [],
    };
    globalThis.__e2eNativeStub = state;

    // 選ばれるパスが予約されていなければ，利用者がキャンセルしたものとして扱う
    dialog.showOpenDialog = async () => {
      const filePaths = state.openDialogQueue.shift() ?? [];
      return { canceled: filePaths.length === 0, filePaths };
    };
    shell.openPath = async (path) => {
      state.openedPaths.push(path);
      return '';
    };
    shell.openExternal = async (url) => {
      state.openedUrls.push(url);
    };
  });
}

/**
 * 次に開かれるファイル選択ダイアログで選ばれるパスを予約する
 *
 * @param app 起動したアプリ
 * @param paths 選ばれるパス（空の配列ならキャンセル）
 */
export async function reserveOpenDialog(
  app: ElectronApplication,
  paths: string[]
) {
  await app.evaluate((_, paths) => {
    globalThis.__e2eNativeStub?.openDialogQueue.push(paths);
  }, paths);
}

/**
 * エクスプローラーで開こうとしたパスの一覧を返す
 *
 * @param app 起動したアプリ
 * @returns 開こうとした順のパス
 */
export async function openedPaths(app: ElectronApplication) {
  return app.evaluate(() => globalThis.__e2eNativeStub?.openedPaths ?? []);
}

/**
 * ブラウザで開こうとした URL の一覧を返す
 *
 * @param app 起動したアプリ
 * @returns 開こうとした順の URL
 */
export async function openedUrls(app: ElectronApplication) {
  return app.evaluate(() => globalThis.__e2eNativeStub?.openedUrls ?? []);
}
