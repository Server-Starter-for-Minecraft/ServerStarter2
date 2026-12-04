/**
 * サーバーのタブ（起動・EULA への同意・コンソール・コマンド・停止）
 */
import { expect, type Page } from '@playwright/test';
import { dialog } from './Tabs';

/** サーバーの起動が完了するまで待つ時間（初回は jar・Java のダウンロードや Spigot のビルドを含む） */
export const SERVER_START_TIMEOUT = 30 * 60_000;

/** サーバーが停止するまで待つ時間 */
const SERVER_STOP_TIMEOUT = 3 * 60_000;

/** サーバーの状態の表示 */
export type ServerStatus = '停止中' | '準備中' | '起動中' | 'ログ確認中';

export class ConsoleTab {
  constructor(private readonly page: Page) {}

  /**
   * サーバーの起動ボタン
   *
   * @param worldName ワールド名
   */
  startButton(worldName: string) {
    return this.page.getByRole('button', { name: `${worldName} を起動` });
  }

  /** EULA への同意を求めるダイアログ */
  get eulaDialog() {
    return dialog(this.page, 'Minecraft EULA に同意');
  }

  /** ヘッダーに表示される，表示中のワールドのサーバーの状態 */
  status(status: ServerStatus) {
    return this.page.getByText(status, { exact: true }).first();
  }

  /** コンソールの出力（起動中のサーバーのログ） */
  get output() {
    return this.page.getByRole('log', { name: 'コンソール' });
  }

  /**
   * コンソールに出力された行
   *
   * @param text 行の内容（文字列は部分一致）
   */
  lines(text: string | RegExp) {
    return this.output.getByText(text);
  }

  /** サーバーの起動の完了を示す行 */
  get startedLine() {
    return this.lines(/Done \(\d/).first();
  }

  /**
   * ワールドのシード値をサーバーに問い合わせる（起動中のサーバーで呼ぶ）
   *
   * @returns シード値
   */
  async querySeed() {
    // コンソールには前回の起動時の出力（シード値の行を含む）が残っていることがあるため，
    // 送信前の行数を記録し，今回の問い合わせへの応答の行が増えるまで待つ
    const seedLines = this.lines(/Seed: \[-?\d+\]/);
    const before = await seedLines.count();
    await this.sendCommand('seed');
    await expect(seedLines).toHaveCount(before + 1);
    return (await seedLines.last().innerText()).match(/Seed: \[(-?\d+)\]/)?.[1];
  }

  /**
   * サーバーを起動する
   *
   * @param worldName ワールド名
   * @param options.agreeEula EULA への同意を求められることを想定し，同意するか（既定: true）。
   *   一度同意したワールド（バックアップから復元したワールドを含む）では同意を求められないため false にする
   */
  async start(worldName: string, options: { agreeEula?: boolean } = {}) {
    await this.startButton(worldName).click();
    // 起動の準備が始まる（停止中でなくなる）まで待つ（起動に失敗して停止したことを判別できるようにする）
    await expect(this.status('停止中')).toBeHidden();
    if (options.agreeEula ?? true) await this.agreeEula();
  }

  /** EULA への同意を求めるダイアログに同意する */
  async agreeEula() {
    // ワールドを切り替えた直後は，切り替え前のワールドの確認がフェードアウトしながら一時的に残るため，1 つになるまで待つ
    await expect(this.eulaDialog).toHaveCount(1, {
      timeout: SERVER_START_TIMEOUT,
    });
    await this.eulaDialog
      .getByRole('button', { name: 'EULA に同意して実行' })
      .click();
    await expect(this.eulaDialog).toBeHidden();
  }

  /**
   * サーバーを起動し，起動が完了するまで待つ（サーバーのタブで呼ぶ）
   *
   * @param worldName ワールド名
   * @param options 起動の設定（`start` を参照）
   */
  async startAndWait(worldName: string, options: { agreeEula?: boolean } = {}) {
    await this.start(worldName, options);
    await this.waitUntilRunning();
  }

  /**
   * サーバーの起動が完了する（コンソールに完了のログが出る）まで待つ
   *
   * 起動に失敗してサーバーが停止した場合は，完了を待ち続けずに失敗させる
   */
  async waitUntilRunning() {
    const done = this.startedLine;
    await expect(done.or(this.status('停止中'))).toBeVisible({
      timeout: SERVER_START_TIMEOUT,
    });
    await expect(done, 'サーバーが起動を完了せずに停止しました').toBeVisible({
      timeout: 1_000,
    });
  }

  /**
   * コマンドを送る
   *
   * @param command コマンド（先頭の `/` は不要）
   */
  async sendCommand(command: string) {
    const input = this.page.getByPlaceholder('コマンドを入力');
    await input.fill(command);
    await input.press('Enter');
  }

  /** サーバーを停止し，停止が完了するまで待つ */
  async stop() {
    await this.page.getByRole('button', { name: '停止', exact: true }).click();
    await expect(this.status('停止中')).toBeVisible({
      timeout: SERVER_STOP_TIMEOUT,
    });
  }

  /** 直前のサーバーのログを表示する */
  async showLatestLog() {
    await this.page
      .getByRole('button', { name: '直前のサーバログを表示' })
      .click();
  }
}
