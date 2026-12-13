import { z } from 'zod';
import { sourceLoggers } from '../sourceLogger';

export const runtimeLoggers = () => sourceLoggers().runtime;

export const RuntimeMeta = z.object({
  /** アンインストール時にこのパスを丸ごと消せばOK */
  base: z.object({
    /** ServerStarterの実行パスからの相対パス or 絶対パス */
    path: z.string(),
  }),
  javaw: z.object({
    /** ServerStarterの実行パスからの相対パス or 絶対パス */
    path: z.string(),
    sha1: z.string(),
  }),
  java: z.object({ path: z.string(), sha1: z.string() }),
  /**
   * universal（Java のバージョンでの指定）の場合に，実体のランタイムを選んだ方法の版（`UNIVERSAL_SELECTION_VERSION`）
   *
   * 版が無い・古いメタは，選び方を変える前に選んだランタイムを指すため，選び直す
   */
  selectionVersion: z.number().optional(),
});
export type RuntimeMeta = z.infer<typeof RuntimeMeta>;
