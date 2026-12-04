/**
 * 全種類のサーバーを，バージョンの時期ごとに並行して起動・操作・停止する
 *
 * サーバーの種類ごとの準備処理（jar の取得・ビルド・インストーラーの実行・Java の選択）と，
 * 複数のサーバーを同時に動かしたときの画面（ワールドごとの EULA の確認・コンソール）を確認する
 */
import { expect, test } from '../../fixtures/app';
import { spigotUnbuildableReason } from '../../fixtures/paths';
import { ConsoleTab } from '../../pages/ConsoleTab';
import { OthersTab, PropertyTab } from '../../pages/Tabs';
import { WorldPage } from '../../pages/WorldPage';
import {
  MAX_PARALLEL,
  SERVER_TYPES,
  SERVER_WAVES,
  type ServerType,
  splitKnownIssues,
} from '../../serverMatrix';

/** 各サーバーに割り当てるポートの先頭（既定の 25565 と重ならないようにする） */
const BASE_PORT = 25600;

/** 各サーバーに割り当てるメモリ（GB）。並行して起動するため最小限にする */
const MEMORY_GB = '1';

/**
 * 配列を指定した数ずつに分ける
 *
 * @param items 分ける配列
 * @param size 1 つの組の数
 * @returns 分けた組の一覧
 */
function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * 処理を実行し，失敗した場合はテストを止めずに失敗の内容を返す
 *
 * 1 つの種類のサーバーが失敗しても，同じ組の他の種類の結果を確認できるようにする
 *
 * @param label 失敗の内容に付ける名前（ワールド名）
 * @param body 実行する処理
 * @returns 失敗した場合はその内容
 */
async function collectFailure(label: string, body: () => Promise<void>) {
  try {
    await test.step(label, body);

    return undefined;
  } catch (e) {
    return `${label}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`;
  }
}

/**
 * 種類とバージョンから，テストで作るワールドの名前を決める
 *
 * @param type サーバーの種類
 * @param version バージョン
 */
function worldName(type: ServerType, version: string) {
  return `${type}_${version}`.replaceAll('.', '_');
}

/**
 * 実行環境のために準備できない種類を外し，その種類の失敗として返す
 *
 * userData の置き場所のパスで Spigot をビルドできない環境では，Spigot だけを失敗にして，同じ波の他の種類は確認する
 *
 * @param types 起動する種類
 * @param version 起動するバージョン（失敗に付けるワールド名に使う）
 * @returns 起動できる種類と，外した種類の失敗の内容
 */
function excludeUnbuildable(types: readonly ServerType[], version: string) {
  const reason = spigotUnbuildableReason();
  if (reason === undefined || !types.includes('spigot')) {
    return { buildable: types, failures: [] };
  }
  return {
    buildable: types.filter((type) => type !== 'spigot'),
    // 他の種類の失敗（`collectFailure`）と同じく，ワールド名を付ける
    failures: [`${worldName('spigot', version)}: ${reason}`],
  };
}

/**
 * 表示中のワールドのサーバーが動いていれば停止する
 *
 * @param consoleTab サーバーのタブ
 */
async function stopIfRunning(consoleTab: ConsoleTab) {
  if (await consoleTab.status('停止中').isVisible()) return;
  await consoleTab.stop();
}

for (const wave of SERVER_WAVES) {
  test(`${wave.version} の全種類のサーバーを並行して起動・操作・停止できる`, async ({
    session,
  }) => {
    const { page } = session;
    const world = new WorldPage(page);
    const consoleTab = new ConsoleTab(page);

    // 既知の不具合で起動できない種類は外し，結果に Issue を記録する
    const { types: candidates, issues } = splitKnownIssues(wave);
    for (const { type, issue } of issues) {
      test.info().annotations.push({
        type: 'known-issue',
        description: `${type} ${wave.version}: #${issue}`,
      });
    }

    // 実行環境のために準備できない種類は外し，失敗として記録する
    const { buildable: types, failures: unbuildable } = excludeUnbuildable(
      candidates,
      wave.version
    );

    // 種類ごとにワールドを用意する
    const names = types.map((type) => worldName(type, wave.version));
    for (const [i, type] of types.entries()) {
      await session.layout.createWorld();
      await world.rename(names[i]);
      await world.selectServerType(SERVER_TYPES[type]);
      await world.selectVersion(wave.version);
      await world.openTab('その他の設定');
      await new OthersTab(page).memorySize.fill(MEMORY_GB);
      // ngrok を使わない場合，ポートは設定のまま使われるため，同時に起動するワールドごとに分ける
      await world.openTab('プロパティ');
      await new PropertyTab(page).set('server-port', `${BASE_PORT + i}`);
      await world.openTab('ホーム');
    }

    const failures: string[] = [...unbuildable];
    for (const group of chunk(names, MAX_PARALLEL)) {
      // すべてのサーバーを起動してから EULA に同意する（準備処理を並行して進める）
      for (const name of group) {
        await session.layout.selectWorld(name);
        await world.openTab('サーバー');
        await consoleTab.startButton(name).click();
      }
      // EULA への同意は，ワールドごとにそのワールドを表示したときに求められる
      // （同意した後は，他のワールドが同意を待っていても，表示中のワールドには確認が出ない）
      for (const name of group) {
        await session.layout.selectWorld(name);
        await world.openTab('サーバー');
        await consoleTab.agreeEula();
        await expect(session.layout.shownWorldTitle(name)).toBeVisible();
      }

      // 起動の完了とコマンドの実行を，種類ごとに確認する（失敗しても残りの種類を確認する）
      for (const name of group) {
        const failure = await collectFailure(name, async () => {
          await session.layout.selectWorld(name);
          await world.openTab('サーバー');
          await consoleTab.waitUntilRunning();
          await consoleTab.sendCommand(`say e2e-${name}`);
          await expect(consoleTab.lines(`e2e-${name}`).last()).toBeVisible();
        });
        failures.push(...(failure === undefined ? [] : [failure]));
      }
      for (const name of group) {
        await session.layout.selectWorld(name);
        await world.openTab('サーバー');
        await stopIfRunning(consoleTab);
      }
    }
    expect(failures).toEqual([]);
  });
}
