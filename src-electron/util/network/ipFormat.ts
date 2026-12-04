/**
 * IP アドレスの形式の判定
 *
 * ロガー（ログの中の IP アドレスを伏せる処理）からも使うため，ロガー・ネットワークなど他の util に依存させない
 * （依存させると，ロガー → このモジュール → ロガーと循環する）
 */
import { z } from 'zod';

const IPAddress = z.union([z.ipv4(), z.ipv6()]);

/**
 * 文字列が IP アドレス（IPv4・IPv6）の形式かどうかを判定する
 *
 * @param ip 判定する文字列
 * @returns IP アドレスの形式であれば true
 */
export function isValidIP(ip: string): boolean {
  return IPAddress.safeParse(ip).success;
}

/** In Source Testing */
if (import.meta.vitest) {
  test.each([
    '192.168.1.1',
    '10.0.0.1',
    '172.16.254.1',
    '8.8.8.8',
    '127.0.0.1',
    '2001:db8:3333:4444:5555:6666:7777:8888',
    '2001:db8::',
    '::1',
    '2001:db8::1234:56',
    'fe80::394:a9b4:14d:7993',
    'fe80::1',
  ])('%s は IP アドレスとして判定される', (ip) => {
    expect(isValidIP(ip)).toBe(true);
  });

  test.each(['', 'localhost', 'example.com', '256.0.0.1', '1.2.3', ':::1'])(
    '%s は IP アドレスとして判定されない',
    (value) => {
      expect(isValidIP(value)).toBe(false);
    }
  );
}
