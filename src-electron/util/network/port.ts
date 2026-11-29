import { createServer } from 'net';
import { isError } from '../error/error';
import { safeExec } from '../error/failable';
import { ignoreError } from '../error/ignore';

/** ポートが使用中か確認する */
export async function portInUse(port: number): Promise<boolean> {
  const p = new Promise<boolean>((resolve) => {
    const server = createServer((socket) => {
      socket.write('Echo server\r\n');
      socket.pipe(socket);
    });

    server.on('error', () => {
      resolve(true);
    });

    server.on('listening', () => {
      server.close();
      resolve(false);
    });

    // 範囲外のポート番号などは同期的に例外を投げるため，使えないポートとして扱う
    const listened = safeExec(() => server.listen(port, '127.0.0.1'));
    if (isError(listened)) {
      ignoreError(listened, '待ち受けられないポートは使用中として扱う');
      resolve(true);
    }
  });
  return p;
}
