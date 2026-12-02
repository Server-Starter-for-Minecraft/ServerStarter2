/**
 * 画面差分の確認用のスクリーンショット
 *
 * テストの途中で主要な画面を撮影しておき，CI で main ブランチの画像と比べて，
 * 見た目が変わった画面を PR にコメントする（`e2e/tools/screenshotPreview.ts`）。
 * 見た目の変化はテストの失敗としては扱わない（意図した変更かどうかは人が判断する）
 */
import type { Locator, Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { screenshotDir } from './paths';

/** 撮影の設定 */
export interface CaptureOptions {
  /** 実行のたびに変わる部分（日時・パスなど）。塗りつぶして比較の対象から外す */
  mask?: Locator[];
}

/**
 * 実行のたびに変わる，画面の共通部分
 *
 * @param page 画面
 * @returns 塗りつぶす部分
 */
function commonMasks(page: Page) {
  return [
    // ヘッダーの IP アドレス（実行環境のグローバル IP）
    page.getByText(/^IP\s*:/),
    // ワールド一覧の最終プレイ日時（表示の言語によらず，括弧で囲まれた時刻を含む表示）
    page.getByRole('complementary').getByText(/^\(.*\d{1,2}:\d{2}.*\)$/),
  ];
}

/**
 * 画面を撮影する
 *
 * 名前は画面を表す一意な名前にする（main ブランチの画像との対応付けに使うため，変更すると別の画面として扱われる）
 *
 * @param page 画面
 * @param name 画面の名前（例：`world-home`）
 * @param options 撮影の設定
 */
export async function captureScreen(
  page: Page,
  name: string,
  options: CaptureOptions = {}
) {
  await mkdir(screenshotDir, { recursive: true });
  // 直前の操作によるマウスの重なり（ホバー）とフォーカスの表示は，撮影のたびに変わりうるため外す
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  await page.screenshot({
    path: join(screenshotDir, `${name}.png`),
    animations: 'disabled',
    caret: 'hide',
    mask: [...commonMasks(page), ...(options.mask ?? [])],
  });
}
