import { isError } from '../util/error/error';
import { ignoreError } from '../util/error/ignore';
import { shutdown } from '../util/shutdown';
import { onQuit } from './lifecycle';

/**
 * アプリケーションを終了してPCをシャットダウン
 */
export async function closeServerStarterAndShutDown() {
  await onQuit.invoke();
  _app.exit();
  const result = await shutdown();
  if (isError(result)) {
    ignoreError(result, 'アプリの終了後のため通知先がない');
  }
}

let _app: Electron.App;
/** electron-main以外から呼ばないこと */
export function setServerStarterApp(app: Electron.App) {
  _app = app;
}
