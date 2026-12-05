/**
 * ワールドの画面の各タブ（プロパティ・追加コンテンツ・その他の設定）
 */
import { expect, type Page } from '@playwright/test';

/**
 * 文字列を，正規表現の中でそのままの文字として扱えるようにする
 *
 * @param text 文字列
 * @returns 正規表現の記号を退避した文字列
 */
function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 確認のダイアログ（危険な操作の確認など） */
export function dialog(page: Page, title: string | RegExp) {
  return page.getByRole('dialog').filter({ hasText: title });
}

/** プロパティのタブ（システム設定の「規定プロパティ」も同じ画面） */
export class PropertyTab {
  constructor(private readonly page: Page) {}

  /** プロパティの検索欄 */
  get searchBox() {
    return this.page.getByPlaceholder('プロパティを検索');
  }

  /**
   * 文字列・数値のプロパティの入力欄（名前はプロパティ名）
   *
   * @param name プロパティ名（例：`motd`）
   */
  field(name: string) {
    return this.page
      .getByRole('textbox', { name, exact: true })
      .or(this.page.getByRole('spinbutton', { name, exact: true }));
  }

  /**
   * 真偽値のプロパティの切り替え（名前はプロパティ名）
   *
   * @param name プロパティ名（例：`online-mode`）
   */
  toggle(name: string) {
    return this.page.getByRole('switch', { name, exact: true });
  }

  /**
   * プロパティを検索し，文字列・数値の値を入力する
   *
   * @param name プロパティ名
   * @param value 入力する値
   */
  async set(name: string, value: string) {
    await this.searchBox.fill(name);
    await this.field(name).fill(value);
    // 入力欄からフォーカスを外して確定する
    await this.searchBox.click();
  }

  /**
   * プロパティを検索し，真偽値を設定する
   *
   * @param name プロパティ名
   * @param value 設定する値
   */
  async setBoolean(name: string, value: boolean) {
    await this.searchBox.fill(name);
    await this.toggle(name).setChecked(value);
  }
}

/** プレイヤーのタブ */
export class PlayerTab {
  constructor(private readonly page: Page) {}

  /** プレイヤーを名前で検索する欄 */
  get searchBox() {
    return this.page.getByPlaceholder('ゲーム中のプレイヤー名を入力');
  }

  /**
   * 追加済みのプレイヤー
   *
   * @param name プレイヤー名
   */
  registered(name: string) {
    return this.page
      .getByRole('button', { name: new RegExp(`^${escapeRegExp(name)} `) })
      .filter({ has: this.page.getByRole('button', { name: '削除' }) });
  }

  /**
   * プレイヤーを名前で検索して追加する（Mojang の API で検索する）
   *
   * @param name プレイヤー名
   */
  async register(name: string) {
    const search = this.searchBox;
    await search.fill(name);
    await this.page
      .getByRole('listitem')
      .filter({ hasText: name })
      .getByRole('button', { name: 'このプレイヤーを追加' })
      .click({ timeout: 60_000 });
    await expect(this.registered(name)).toBeVisible();
    await search.fill('');
  }

  /**
   * プレイヤーの OP レベルを変更する
   *
   * @param name プレイヤー名
   * @param level OP レベル（0 は権限なし）
   */
  async setOpLevel(name: string, level: 0 | 1 | 2 | 3 | 4) {
    await this.registered(name).getByRole('button', { name: /^OP/ }).click();
    await this.page
      .getByRole('button', {
        name: level === 0 ? 'OP権限なし' : `OPレベル${level}`,
        exact: true,
      })
      .last()
      .click();
    await this.page.keyboard.press('Escape');
  }

  /**
   * 選択したプレイヤーでグループを作る
   *
   * @param names グループに入れるプレイヤー名
   */
  async createGroup(names: string[]) {
    for (const name of names) await this.registered(name).click();
    await this.page
      .getByRole('button', { name: 'プレイヤーをグループ化' })
      .click();
  }

  /**
   * グループ一覧のグループ
   *
   * @param name グループ名（作成直後は `NewGroup`）
   */
  group(name: string) {
    return this.page.getByRole('button', { name, exact: true });
  }

  /**
   * プレイヤーがサーバーに参加中であることを示す印
   *
   * @param name プレイヤー名
   */
  onlineBadge(name: string) {
    return this.registered(name).getByLabel('サーバーに参加中');
  }
}

/** 追加コンテンツのタブ */
export class ContentsTab {
  constructor(private readonly page: Page) {}

  /**
   * 追加済みのコンテンツ
   *
   * @param name コンテンツの名前
   */
  installed(name: string) {
    // 他のワールドで使ったコンテンツ（新規追加の候補）には「導入」，追加済みのコンテンツには「削除」のボタンが付く
    // （読み込みに失敗したコンテンツにも「削除」のボタンが付くため除く）
    return this.page
      .getByRole('listitem')
      .filter({ hasText: name })
      .filter({ has: this.page.getByRole('button', { name: '削除' }) })
      .filter({ hasNotText: '読み込めませんでした' });
  }

  /**
   * 読み込みに失敗した追加済みのコンテンツ（失敗の理由とともに一覧に表示される）
   *
   * @param name コンテンツの名前
   */
  failed(name: string) {
    return this.page
      .getByRole('listitem')
      .filter({ hasText: name })
      .filter({ hasText: '読み込めませんでした' });
  }

  /**
   * コンテンツをフォルダから追加する（フォルダの選択は事前に `reserveOpenDialog` で予約する）
   */
  async addFromFolder() {
    await this.page.getByRole('button', { name: 'フォルダーから追加' }).click();
  }

  /**
   * 追加済みのコンテンツを削除する
   *
   * @param name コンテンツの名前
   */
  async remove(name: string) {
    await this.installed(name).getByRole('button', { name: '削除' }).click();
  }

  /**
   * 読み込みに失敗したコンテンツを，確認のダイアログに同意して削除する
   *
   * @param name コンテンツの名前
   */
  async removeFailed(name: string) {
    await this.failed(name).getByRole('button', { name: '削除' }).click();
    const confirm = this.page
      .getByRole('dialog')
      .filter({ hasText: '削除する' });
    await confirm.getByRole('button', { name: '削除する' }).click();
    await expect(confirm).toBeHidden();
  }

  /**
   * 同名のコンテンツの導入で表示される，上書きの確認に同意する
   */
  async confirmOverwrite() {
    const confirm = this.page
      .getByRole('dialog')
      .filter({ hasText: '上書きして導入する' });
    await confirm.getByRole('button', { name: '上書きして導入する' }).click();
    await expect(confirm).toBeHidden();
  }
}

/** その他の設定のタブ */
export class OthersTab {
  constructor(private readonly page: Page) {}

  /** 保存場所を開く */
  async openSaveFolder() {
    await this.page.getByRole('button', { name: 'フォルダを開く' }).click();
  }

  /** メモリサイズの入力欄 */
  get memorySize() {
    return this.page.getByRole('spinbutton');
  }

  /** JVM 引数の入力欄 */
  get jvmArguments() {
    return this.page.getByRole('textbox', { name: 'JVM引数' });
  }

  /**
   * バックアップを作成し，作成の完了が通知されるまで待つ
   *
   * @param worldName ワールド名
   */
  async createBackup(worldName: string) {
    await this.page.getByRole('button', { name: 'バックアップを作成' }).click();
    await expect(
      this.page.getByText(`${worldName}のバックアップを作成しました`)
    ).toBeVisible({ timeout: 120_000 });
  }

  /**
   * ワールドを別のワールドフォルダへ移動する
   *
   * @param folderName 移動先のフォルダの表示名
   */
  async moveTo(folderName: string) {
    // 選択欄は「フォルダ名 (パス)」の形式で現在のフォルダを表示する
    await this.page.getByRole('combobox', { name: /\(.+\)$/ }).click();
    await this.page.getByRole('option').filter({ hasText: folderName }).click();
  }
}

/** システム設定の画面 */
export class SystemSettings {
  constructor(private readonly page: Page) {}

  /**
   * システム設定のタブを開く
   *
   * @param tab タブの名前
   */
  async openTab(
    tab: '共有設定' | '規定プロパティ' | 'ワールドフォルダ' | 'システム情報'
  ) {
    await this.page.getByRole('tab', { name: tab }).click();
    await expect(this.page.getByRole('tab', { name: tab })).toHaveAttribute(
      'aria-selected',
      'true'
    );
  }

  /**
   * 表示言語を変える（共有設定のタブ）
   *
   * @param label 言語の表示名（`日本語`・`English`）
   */
  async changeLanguage(label: '日本語' | 'English') {
    // 言語の選択欄は，選択中の言語の名前で表示される
    await this.page
      .getByRole('combobox', { name: /^(日本語|English)$/ })
      .click();
    await this.page.getByRole('option', { name: label }).click();
  }

  /**
   * ワールドフォルダを追加する（ワールドフォルダのタブ。フォルダの選択は事前に `reserveOpenDialog` で予約する）
   *
   * @param name フォルダの表示名
   */
  async addWorldFolder(name: string) {
    await this.page
      .getByRole('button', { name: 'ワールドフォルダを追加' })
      .click();
    const add = dialog(this.page, 'ワールドフォルダ名');
    await add.getByRole('button', { name: 'フォルダを選択' }).click();
    await add.getByRole('textbox', { name: 'ワールドフォルダ名' }).fill(name);
    // 追加のボタンは「<フォルダ名>を追加」と表示される
    await add.getByRole('button').filter({ hasText: name }).click();
    await expect(add).toBeHidden();
  }

  /**
   * ワールドフォルダの表示・非表示を切り替える（ワールドフォルダのタブ）
   *
   * @param name フォルダの表示名
   */
  async toggleWorldFolderVisible(name: string) {
    await this.worldFolderCard(name)
      .getByRole('button', {
        name: /^ワールド一覧にこのフォルダに保存されたワールドを表示/,
      })
      .click();
  }

  /**
   * ワールドフォルダの設定の表示
   *
   * @param name フォルダの表示名
   */
  worldFolderCard(name: string) {
    return this.page.getByRole('group', { name, exact: true });
  }

  /**
   * 画面の文言（表示言語の確認に使う）
   *
   * @param text 文言
   */
  text(text: string) {
    return this.page.getByText(text, { exact: true }).first();
  }

  /** アプリのバージョンの表示（システム情報のタブ） */
  get appVersion() {
    return this.page.getByText(/^\d+\.\d+\.\d+$/);
  }

  /** ログのフォルダを開く（システム情報のタブ） */
  async openLogFolder() {
    await this.page.getByRole('button', { name: 'ログを開く' }).click();
  }

  /**
   * オーナープレイヤーを名前で検索して登録する（Mojang の API で検索する）
   *
   * @param name プレイヤー名
   */
  async registerOwner(name: string) {
    await this.page
      .getByRole('button', { name: 'オーナープレイヤーの登録' })
      .click();
    const owner = dialog(this.page, 'オーナープレイヤー設定');
    await owner.getByRole('textbox').fill(name);
    await owner
      .getByRole('button', { name: 'このプレイヤーを登録' })
      .click({ timeout: 60_000 });
    await owner.getByRole('button', { name: 'オーナーを登録' }).click();
    await expect(owner).toBeHidden();
  }

  /**
   * 登録されたオーナープレイヤーの名前の表示（共有設定のタブ）
   *
   * @param name プレイヤー名
   */
  ownerName(name: string) {
    return this.page.getByText(name, { exact: true });
  }
}
