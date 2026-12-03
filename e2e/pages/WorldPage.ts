/**
 * 選択中のワールドの画面（上部のヘッダー・タブと，各タブの内容）
 */
import { expect, type Page } from '@playwright/test';

/** ワールドの画面のタブ */
export type WorldTab =
  | 'ホーム'
  | 'サーバー'
  | 'プロパティ'
  | 'プレイヤー'
  | '追加コンテンツ'
  | 'その他の設定';

/** 追加コンテンツのタブの種類 */
export type ContentsKind = 'データパック' | 'プラグイン' | 'MOD';

/** 選択肢を探すときに，キーボードで移動する回数の上限 */
const MAX_OPTION_MOVES = 500;

/**
 * 開いている選択欄のメニューから選択肢を選ぶ
 *
 * 選択肢が多いメニューは表示範囲の外の選択肢を描画しない（仮想スクロール）ため，
 * 利用者と同じくキーボードで選択肢を移動しながら目的の選択肢を探す
 *
 * @param page 画面
 * @param label 選択肢の表示名（文字列は部分一致）
 */
export async function selectOption(page: Page, label: string | RegExp) {
  const option = page.getByRole('option').filter({ hasText: label }).first();
  await expect(page.getByRole('option').first()).toBeVisible();
  for (let i = 0; i < MAX_OPTION_MOVES && !(await option.isVisible()); i++) {
    await page.keyboard.press('ArrowDown');
  }
  await option.click();
}

export class WorldPage {
  constructor(private readonly page: Page) {}

  /**
   * ワールドの読み込みに失敗したことの表示
   *
   * @param name ワールド名
   */
  loadFailure(name: string) {
    return this.page.getByText(`${name}の読み込みに失敗しました`);
  }

  /** 読み込みに失敗したワールドのフォルダを開く */
  async openFailedWorldFolder() {
    await this.page.getByRole('button', { name: 'フォルダを開く' }).click();
  }

  /** サーバーアイコンの設定のダイアログ */
  get iconDialog() {
    return this.page
      .getByRole('dialog')
      .filter({ hasText: 'サーバーアイコンの設定' });
  }

  /**
   * アイコンの設定を開いて画像を選ぶ（画像の選択は事前に `reserveOpenDialog` で予約する）
   */
  async chooseIcon() {
    await this.page.getByRole('button', { name: 'アイコンを変更' }).click();
    await this.iconDialog.getByRole('button', { name: '画像を選択' }).click();
  }

  /**
   * 選んだ画像をアイコンとして登録する
   *
   * 登録のボタンは画像の切り抜きが終わるまで無効になるが，画像を選んだ直後は，切り抜きが始まるまでの間だけ一時的に押せる。
   * 有効と判定してから押すまでの間に無効になると，押しても閉じないため，閉じるまで押し直す
   * （アプリ側で選んだ直後から無効にすれば，切り抜きが終わるのを待つ形に戻せる）
   * （登録できない退行では閉じないため，失敗として検知できる）
   */
  async registerIcon() {
    const register = this.iconDialog.getByRole('button', { name: '登録' });
    await expect(async () => {
      if (await register.isVisible()) await register.click({ timeout: 2_000 });
      await expect(this.iconDialog).toBeHidden({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
  }

  /**
   * タブを開く
   *
   * @param tab 開くタブ
   */
  async openTab(tab: Exclude<WorldTab, '追加コンテンツ'>) {
    const target = this.page.getByRole('tab', { name: tab });
    // 表示中のタブは押さない（EULA への同意待ちなどの確認が表示されている間は，タブを押せないため）
    if ((await target.getAttribute('aria-selected')) === 'true') return;
    await target.click();
    await expect(target).toHaveAttribute('aria-selected', 'true');
  }

  /**
   * 追加コンテンツのタブを開く
   *
   * @param kind 開くコンテンツの種類
   */
  async openContentsTab(kind: ContentsKind) {
    await this.page.getByRole('tablist').getByText('追加コンテンツ').click();
    await this.contentsMenu
      .getByRole('button', { name: kind, exact: true })
      .click();
  }

  /** 追加コンテンツのタブを押したときに表示される，コンテンツの種類のメニュー（データパックは必ず含まれる） */
  private get contentsMenu() {
    return this.page.getByRole('list').filter({
      has: this.page.getByRole('button', { name: 'データパック', exact: true }),
    });
  }

  /** 追加コンテンツのタブのメニューに表示されるコンテンツの種類 */
  async availableContentsKinds() {
    await this.page.getByRole('tablist').getByText('追加コンテンツ').click();
    const items = this.contentsMenu.getByRole('button');
    await expect(items.first()).toBeVisible();
    const kinds = (await items.allInnerTexts()).map((t) => t.trim());
    await this.page.keyboard.press('Escape');
    return kinds;
  }

  /** ワールド名の入力欄（ホームのタブ） */
  get worldNameInput() {
    return this.page.getByRole('textbox', {
      name: '半角英数字でワールド名を入力',
    });
  }

  /**
   * ワールド名を変更する（ホームのタブ）
   *
   * @param name 新しいワールド名
   */
  async rename(name: string) {
    await this.worldNameInput.fill(name);
    // 名前は入力が落ち着いてから検証・保存されるため，一覧に反映されるまで待つ
    // （待たずに別のワールドへ切り替えると，入力中の名前は保存されない）
    await expect(
      this.page.getByRole('complementary').getByText(name, { exact: true })
    ).toBeVisible();
  }

  /** 表示中のワールドの名前（ホームのタブの入力欄の値） */
  async currentName() {
    return (await this.worldNameInput.inputValue()).trim();
  }

  /** ワールド名の入力欄に表示されている検証エラー */
  get worldNameError() {
    return this.page.getByRole('alert');
  }

  /** サーバーの種類の選択欄（ホームのタブ） */
  get serverTypeSelect() {
    return this.page.getByRole('combobox', { name: 'サーバーの種類を選択' });
  }

  /** バージョンの選択欄（ホームのタブ） */
  get versionSelect() {
    return this.page.getByRole('combobox', { name: 'バージョンを選択' });
  }

  /**
   * サーバーの種類を選ぶ（ホームのタブ）
   *
   * @param label 表示名（例：`PaperMC`・`バニラ (公式)`）
   */
  async selectServerType(label: string) {
    await this.serverTypeSelect.click();
    await selectOption(this.page, label);
  }

  /**
   * バージョンを選ぶ（ホームのタブ）
   *
   * @param version バージョン（例：`1.20.1`）。`latest` は最新のリリース
   */
  async selectVersion(version: string) {
    await this.versionSelect.click();
    await selectOption(
      this.page,
      version === 'latest'
        ? // 最新版は「26.3【最新のリリース】」「26.2【最新のバージョン】」のように表示される
          /【最新の(リリース|バージョン)】/
        : new RegExp(`^${version.replaceAll('.', '\\.')}(【|$)`)
    );
  }

  /**
   * サーバーの種類の変更などで表示される，危険な操作の確認に同意する
   *
   * 起動したことのあるワールドで種類やバージョンを変えたときに表示される
   */
  async confirmDangerousChange() {
    const confirm = this.page
      .getByRole('dialog')
      .filter({ hasText: '危険性を理解して変更する' });
    await confirm
      .getByRole('button', { name: '危険性を理解して変更する' })
      .click();
    await expect(confirm).toBeHidden();
  }

  /** ワールドを削除する（ホームのタブ） */
  async deleteWorld() {
    await this.page.getByRole('button', { name: 'ワールドを削除する' }).click();
    const dialog = this.page
      .getByRole('dialog')
      .filter({ hasText: 'ワールドを削除します' });
    await dialog.getByRole('button', { name: '削除' }).click();
    await expect(dialog).toBeHidden();
  }
}
