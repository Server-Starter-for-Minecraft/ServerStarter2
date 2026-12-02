/**
 * 画面の共通部分（左側のワールド一覧と，ワールドの追加・システム設定・寄付への入口）
 */
import { expect, type Page } from '@playwright/test';

/** 「ワールドを追加」のメニューの項目 */
export type AddWorldMenu =
  | '新規ワールドを追加'
  | '既存のワールドを導入'
  | '表示中のワールドを複製'
  | 'バックアップワールドを導入';

export class MainLayout {
  constructor(private readonly page: Page) {}

  /** 左側のワールド一覧の領域 */
  private get sidebar() {
    return this.page.getByRole('complementary');
  }

  /** ワールド一覧の各ワールド（表示順） */
  get worldItems() {
    return this.sidebar.getByRole('list').getByRole('link');
  }

  /**
   * ワールド一覧のワールド
   *
   * @param name ワールド名
   */
  worldItem(name: string) {
    // 項目の名前は「ワールド名 バージョン (最終プレイ日時)」の形式
    return this.worldItems.filter({
      has: this.page.getByText(name, { exact: true }),
    });
  }

  /**
   * ワールド一覧に表示されているワールドのアイコンの画像
   *
   * @param name ワールド名
   */
  worldItemIcon(name: string) {
    // アイコン（名前はワールド名）の中の，表示している画像
    return this.worldItem(name).getByRole('img', { name }).locator('img');
  }

  /** 一覧に表示されているワールド名（表示順） */
  async worldNames() {
    const items = await this.worldItems.all();
    // 各項目は「ワールド名」「バージョン」「最終プレイ日時」の順に表示される
    return Promise.all(
      items.map(async (item) => (await item.innerText()).trim().split('\n')[0])
    );
  }

  /** ワールドの検索欄 */
  get searchBox() {
    return this.sidebar.getByRole('textbox', { name: 'ワールドを検索' });
  }

  /** 起動処理が終わり，ワールド一覧が操作できる状態になるまで待つ */
  async waitForReady() {
    await expect(
      this.page.getByText('ワールド一覧', { exact: true })
    ).toBeVisible({ timeout: 60_000 });
    // 起動時の読み込み（バージョン一覧・ワールド一覧）が終わると，ワールドの追加ができるようになる
    await expect(this.addWorldButton).toBeEnabled({ timeout: 60_000 });
  }

  /** 「ワールドを追加」のボタン */
  private get addWorldButton() {
    return this.sidebar
      .getByRole('button')
      .filter({ hasText: 'ワールドを追加' });
  }

  /**
   * 「ワールドを追加」のメニューから項目を選ぶ
   *
   * @param item 選ぶ項目
   */
  async addWorld(item: AddWorldMenu) {
    await this.addWorldButton.click();
    // メニューはワールド一覧の外（画面の最前面）に表示される
    await this.page.getByText(item, { exact: true }).click();
  }

  /**
   * 新しいワールドを作成し，作成したワールドが表示されるまで待つ
   *
   * @returns 作成したワールドの名前
   */
  async createWorld() {
    const before = await this.worldItems.count();
    await this.addWorld('新規ワールドを追加');
    await expect(this.worldItems).toHaveCount(before + 1);
    return (
      await this.page
        .getByRole('textbox', { name: '半角英数字でワールド名を入力' })
        .inputValue()
    ).trim();
  }

  /**
   * ワールドを選択して表示する
   *
   * @param name ワールド名
   */
  async selectWorld(name: string) {
    await this.worldItem(name).click();
    // 表示中のタブはそのままで，ヘッダーのワールド名が切り替わる
    await expect(this.shownWorldTitle(name)).toBeVisible();
  }

  /**
   * 画面の上部（ヘッダー）に見出しとして表示される，表示中のワールドの名前
   *
   * @param name ワールド名
   */
  shownWorldTitle(name: string) {
    return this.page.getByRole('heading', { name, exact: true, level: 1 });
  }

  /** システム設定を開く */
  async openSystemSettings() {
    await this.sidebar.getByRole('link', { name: 'システム設定' }).click();
  }

  /** 寄付（プロジェクトの応援）のダイアログを開く */
  async openDonation() {
    await this.sidebar
      .getByRole('button', { name: 'プロジェクトを応援！' })
      .click();
    return this.page
      .getByRole('dialog')
      .filter({ hasText: 'ServerStarter2 を応援！' });
  }
}
