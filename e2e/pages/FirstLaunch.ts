/**
 * 初回起動時のダイアログ（利用規約への同意・オーナープレイヤーの登録）
 */
import { expect, type Page } from '@playwright/test';

export class FirstLaunch {
  constructor(private readonly page: Page) {}

  /** 利用規約への同意を求めるダイアログ */
  get welcomeDialog() {
    return this.page
      .getByRole('dialog')
      .filter({ hasText: 'ServerStarter2へようこそ！' });
  }

  /** オーナープレイヤーの登録を求めるダイアログ */
  get ownerDialog() {
    return this.page
      .getByRole('dialog')
      .filter({ hasText: 'オーナープレイヤー設定' });
  }

  /** 利用規約に同意して次へ進む */
  async agreeTerms() {
    await this.welcomeDialog
      .getByRole('checkbox', { name: 'ServerStarter2の利用規約に同意する' })
      .click();
    await this.welcomeDialog
      .getByRole('button', { name: 'スタート！' })
      .click();
    await expect(this.welcomeDialog).toBeHidden();
  }

  /** オーナープレイヤーの登録をスキップする */
  async skipOwner() {
    await this.ownerDialog.getByRole('button', { name: 'スキップ' }).click();
    await expect(this.ownerDialog).toBeHidden();
  }

  /**
   * 初回起動のダイアログが表示されていれば，利用規約に同意してオーナー登録をスキップする
   *
   * 2 回目以降の起動（ダイアログが表示されない）でも呼べる
   */
  async completeIfShown() {
    const worldList = this.page.getByText('ワールド一覧', { exact: true });
    await expect(this.welcomeDialog.or(worldList).first()).toBeVisible({
      timeout: 60_000,
    });
    if (await this.welcomeDialog.isVisible()) {
      await this.agreeTerms();
      await this.skipOwner();
    }
  }
}
