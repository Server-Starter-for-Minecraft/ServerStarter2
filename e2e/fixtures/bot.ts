/**
 * Minecraft のクライアントの代わりにサーバーへ参加するボット（mineflayer）
 *
 * 参加中のプレイヤーの表示など，プレイヤーが実際に参加しないと確認できない機能の検証に使う。
 * 正規のアカウントを使わないため，サーバーは `online-mode=false` にしておく必要がある
 */
import { type Bot, createBot } from 'mineflayer';

/** サーバーへの参加を待つ時間（ミリ秒） */
const JOIN_TIMEOUT = 60_000;

/**
 * ボットをサーバーに参加させる
 *
 * @param options 接続先とプレイヤー名
 * @returns 参加したボット
 */
export async function joinBot(options: {
  port: number;
  username: string;
  version: string;
}): Promise<Bot> {
  const bot = createBot({
    host: '127.0.0.1',
    port: options.port,
    username: options.username,
    version: options.version,
    auth: 'offline',
  });
  return new Promise<Bot>((resolve, reject) => {
    const timer = setTimeout(() => {
      bot.end();
      reject(
        new Error(
          `ボットが ${JOIN_TIMEOUT / 1000} 秒以内に参加できませんでした`
        )
      );
    }, JOIN_TIMEOUT);
    bot.once('spawn', () => {
      clearTimeout(timer);
      resolve(bot);
    });
    bot.once('kicked', (reason) => {
      clearTimeout(timer);
      reject(
        new Error(`ボットがサーバーから切断されました: ${String(reason)}`)
      );
    });
    bot.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

/**
 * ボットをサーバーから退出させる
 *
 * @param bot 退出させるボット
 */
export async function leaveBot(bot: Bot) {
  await new Promise<void>((resolve) => {
    bot.once('end', () => resolve());
    bot.quit();
  });
}
