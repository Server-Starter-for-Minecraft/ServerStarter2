import { z } from 'zod';
import { Failable } from '../../schema/error';
import { BytesData } from '../binary/bytesData';
import { errorMessage } from '../error/construct';
import { isError, isValid } from '../error/error';
import { utilLoggers } from '../utilLogger';

const IpinfoSchema = z.object({
  ip: z.string(),
  hostname: z.string(),
  city: z.string(),
  region: z.string(),
  country: z.string(),
  loc: z.string(),
  org: z.string(),
  postal: z.string(),
  timezone: z.string(),
  readme: z.literal('https://ipinfo.io/missingauth'),
});
type IpinfoSchema = z.infer<typeof IpinfoSchema>;

/**
 * globalIPの取得先（先頭から順に試す）
 *
 * 取得先が使えない場合に備えて，複数の取得先を用意している
 */
const GLOBAL_IP_SOURCES: {
  url: string;
  parse: (data: BytesData) => Promise<Failable<string>>;
}[] = [
  // https://ipv4.icanhazip.com から取得
  {
    url: 'https://ipv4.icanhazip.com',
    parse: async (data) => {
      const text = await data.text();
      return isError(text) ? text : text.trim();
    },
  },
  // https://ipinfo.io/json から取得
  {
    url: 'https://ipinfo.io/json',
    parse: async (data) => {
      const json = await data.json(IpinfoSchema);
      return isError(json) ? json : json.ip;
    },
  },
  // https://api.ipify.org から取得
  {
    url: 'https://api.ipify.org',
    parse: async (data) => {
      const text = await data.text();
      return isError(text) ? text : text.trim();
    },
  },
];

/** globalIPを取得 000.00.00.000 */
export async function getGlobalIP(): Promise<Failable<string>> {
  for (const { url, parse } of GLOBAL_IP_SOURCES) {
    const data = await BytesData.fromURL(url);
    const ip = isError(data) ? data : await parse(data);
    if (isValid(ip)) return ip;
    // 次の取得先で再試行する（すべて失敗した場合のみエラーを返すため，各取得先の失敗はログに残す）
    utilLoggers().getGlobalIP({ url }).warn(ip);
  }
  return errorMessage.core.failGetGlobalIP();
}
