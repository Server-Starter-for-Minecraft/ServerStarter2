import type { Listener } from '@ngrok/ngrok';
import { runDetached } from 'app/src-public/scripts/promise/runDetached';
import { GroupProgressor } from 'app/src-electron/common/progress';
import { api } from 'app/src-electron/core/api';
import { closeServerStarterAndShutDown } from 'app/src-electron/lifecycle/exit';
import { WorldContainer, WorldName } from 'app/src-electron/schema/brands';
import {
  ErrorMessage,
  Failable,
  WithError,
} from 'app/src-electron/schema/error';
import { BackupData, ContentFile } from 'app/src-electron/schema/filedata';
import { isNgrokEnabled } from 'app/src-electron/schema/ngrok';
import { ServerStartNotification } from 'app/src-electron/schema/server';
import {
  ServerPortPropertyKey,
  ServerProperties,
} from 'app/src-electron/schema/serverproperty';
import {
  World,
  WorldAdditional,
  WorldEdited,
  WorldID,
} from 'app/src-electron/schema/world';
import { includes } from 'app/src-electron/util/array';
import {
  createTar,
  decompressTar,
} from 'app/src-electron/util/binary/archive/tar';
import { Path } from 'app/src-electron/util/binary/path';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { isError, isValid } from 'app/src-electron/util/error/error';
import {
  failabilify,
  safeExec,
  safeExecAsync,
} from 'app/src-electron/util/error/failable';
import { ignoreError } from 'app/src-electron/util/error/ignore';
import { withError } from 'app/src-electron/util/error/witherror';
import { portInUse } from 'app/src-electron/util/network/port';
import { asyncMap } from 'app/src-electron/util/obj/objmap';
import { sleep } from 'app/src-electron/util/promise/sleep';
import { randomInt } from 'app/src-electron/util/random/random';
import { genUUIDOf } from 'app/src-electron/util/random/uuid';
import { allocateTempDir } from 'app/src-electron/util/tempPath';
import { getCurrentTimestamp } from 'app/src-electron/util/timestamp';
import { serverAllAdditionalFiles } from '../additionalContents/all';
import { pullRemoteWorld, pushRemoteWorld } from '../remote/remote';
import { RunRebootableServer, runRebootableServer } from '../server/server';
import { closeNgrok, runNgrok } from '../server/setup/ngrok';
import { sourceLoggers } from '../sourceLogger';
import { getSystemSettings } from '../stores/system';
import { getBackUpPath, parseBackUpPath } from './backup';
import { serverJsonFile, WorldSettings } from './files/json';
import { serverPropertiesFile } from './files/properties';
import {
  constructWorldSettings,
  formatWorldDirectory,
  loadLocalFiles,
  saveLocalFiles,
} from './local';
import { validateNewWorldName } from './name';
import { getOpDiff } from './players';
import {
  addWorldHandler,
  allWorldHandlers,
  getWorldHandler,
  removeWorldHandler,
} from './registry';
import { worldContainerToPath } from './worldContainer';

/**
 * 一時フォルダを削除する
 *
 * 一時フォルダはアプリの終了時にも削除するため，ここで削除できなくても問題はない
 *
 * @param tempDir 削除する一時フォルダ
 */
async function removeTempDir(tempDir: Path) {
  const removed = await tempDir.remove();
  if (isError(removed)) {
    ignoreError(removed, '一時フォルダはアプリの終了時にも削除する');
  }
}

/**
 * 待機中の処理
 *
 * 処理ごとに結果の型が異なるため，結果は unknown として扱う（呼び出し元の型への対応は spool で行う）
 */
type SpoolItem = {
  /** 処理 */
  process: () => Promise<unknown>;
  /** 処理の結果を呼び出し元へ返す */
  resolve: (value: unknown) => void;
  /** 処理のチャンネル（同じチャンネルの処理は連続せず上書きされる） */
  channel: string | undefined;
};

/**
 * 複数の処理を並列で受け取って直列で処理
 *
 * `util/promise/spool.ts` の PromiseSpooler に，同じチャンネルの処理を最新のものだけ実行する機能を加えたもの
 * （ワールドの保存のように，連続した要求は最後の内容だけを反映すればよい処理に使う）
 */
class PromiseSpooler {
  /** 待機中の処理のQueue */
  spoolingQueue: SpoolItem[];
  running: boolean;

  constructor() {
    this.spoolingQueue = [];
    this.running = false;
  }

  /**
   * 処理を待機列に追加する
   *
   * 待機列の最後の処理と同じチャンネルの場合は，その処理を上書きし，両方の呼び出し元へ上書き後の処理の結果を返す
   *
   * @param item 追加する処理
   */
  private pushItem(item: SpoolItem) {
    const lastItem = this.spoolingQueue.at(-1);
    if (item.channel !== undefined && lastItem?.channel === item.channel) {
      const lastResolve = lastItem.resolve;
      lastItem.process = item.process;
      lastItem.resolve = (value) => {
        lastResolve(value);
        item.resolve(value);
      };
      return;
    }
    this.spoolingQueue.push(item);
  }

  /** channelを指定すると同じchannelの処理は連続せず上書きされる */
  async spool<T>(spollingItem: () => Promise<T>, channel?: string) {
    const resultPromise = new Promise<T>((resolve) => {
      this.pushItem({
        process: spollingItem,
        // 結果はこの処理の結果（T）か，上書きした同じチャンネルの処理の結果である。
        // 同じチャンネルの処理は同じ型の結果を返す前提とし，呼び出し元の型（T）として返す
        resolve: (value) => resolve(value as T | PromiseLike<T>),
        channel,
      });
    });
    // 処理の失敗は各処理の呼び出し元へ返すため，ここでは実行の基盤の異常のみをログに残す
    runDetached(this.start(), (e) =>
      sourceLoggers().world.promiseSpooler().error(e)
    );
    return resultPromise;
  }

  private async start() {
    if (this.running) return;
    this.running = true;
    while (true) {
      const item = this.spoolingQueue.shift();
      if (item === undefined) break;
      const { process, resolve } = item;
      try {
        resolve(await process());
      } catch (e) {
        // 例外は呼び出し元に伝え，後続の処理は止めずに続行する
        resolve(Promise.reject(e));
      }
    }
    this.running = false;
  }
}

/**
 * 新規ワールドとして使用できる名前かを検証する
 *
 * 保存先が存在しないことに加え、処理中の他の操作（複製など）がWorldHandlerに登録済みの名前でないことも確認する
 *
 * @param container ワールドを作成するコンテナ
 * @param name 検証する名前
 * @returns 使用可能な場合はその名前、使用できない場合はエラー
 */
async function validateUnusedWorldName(
  container: WorldContainer,
  name: string
): Promise<Failable<WorldName>> {
  const validated = await validateNewWorldName(container, name);
  if (isError(validated)) return validated;
  if (WorldHandler.isRegistered(validated, container))
    return errorMessage.value.worldName.alreadyUsed({ value: name });
  return validated;
}

/** 複製する際のワールド名を取得 */
async function getDuplicateWorldName(
  container: WorldContainer,
  name: WorldName
) {
  let baseName: string = name;
  const match = name.match(/^(.*)_\d+$/);
  if (match !== null) {
    baseName = match[1];
  }

  let worldName: string = baseName;
  let result = await validateUnusedWorldName(container, worldName);
  let i = 1;
  while (isError(result)) {
    worldName = `${baseName}_${i}`;
    i += 1;
    result = await validateUnusedWorldName(container, worldName);
  }
  return result;
}

/**
 * Ngrokを利用する場合の処理
 *
 * Ngrokを利用する場合はlistenerを返す
 * Ngrokを利用しない場合はundefinedを返す
 *
 * @param world 起動するワールド（Ngrokの利用設定を参照する）
 * @param port サーバーが使用するポート番号
 * @param ngrokToken NgrokのToken（未設定の場合はNgrokを利用しない）
 */
async function readyNgrok(
  world: World,
  port: number,
  ngrokToken: string | undefined
): Promise<Failable<Listener | undefined>> {
  // 各ワールドに設定されたUseNgrokの値に応じてNgrokの実行有無を制御
  if (isNgrokEnabled(world, ngrokToken)) {
    return runNgrok(ngrokToken, port, world.ngrok_setting.remote_addr);
  }

  return undefined;
}

/** server.propertiesに記載するポート番号の組 */
type ServerPorts = Pick<ServerProperties, ServerPortPropertyKey>;

/** server.propertiesからポート番号の組を取り出す */
function pickServerPorts(properties: ServerProperties): ServerPorts {
  return {
    'server-port': properties['server-port'],
    'query.port': properties['query.port'],
  };
}

/**
 * server.propertiesのポート番号を差し替える
 *
 * @param properties 元のserver.properties（変更しない）
 * @param ports 差し替えるポート番号（数値の場合はすべてのポートをその番号にする）
 * @returns ポート番号を差し替えたserver.properties
 */
function withServerPorts(
  properties: ServerProperties,
  ports: ServerPorts | number
): ServerProperties {
  const replace: ServerPorts =
    typeof ports === 'number'
      ? { 'server-port': ports, 'query.port': ports }
      : ports;
  return { ...properties, ...replace };
}

/** サーバー起動処理の準備が完了した時点の情報 */
type ReadyRunContext = {
  /** 実行中のサーバー */
  runner: RunRebootableServer;
  /** Ngrokを利用する場合のみ値が入る */
  ngrokListener: Listener | undefined;
  /** 起動時のワールド設定 */
  settings: WorldSettings;
};

/** ワールドの(取得/保存)/サーバーの実行を担うクラス */
export class WorldHandler {
  promiseSpooler: PromiseSpooler;
  name: WorldName;
  container: WorldContainer;
  id: WorldID;
  runner: RunRebootableServer | undefined;
  /** サーバーが実行中の場合のみポート番号が入る */
  port: number | undefined;
  /**
   * サーバーが実行中の場合のみ，ユーザーが設定しているポート番号が入る
   *
   * 実行中のserver.propertiesには実際に使用しているポート番号（Ngrok利用時はランダムなポート番号）を書き込むため，
   * サーバー終了後にこの値へ復元する
   */
  private userPorts: ServerPorts | undefined;

  private constructor(id: WorldID, name: WorldName, container: WorldContainer) {
    this.promiseSpooler = new PromiseSpooler();
    this.id = id;
    this.name = name;
    this.container = container;
    this.runner = undefined;
  }

  /** 起動中のワールドが一つでもあるかどうか */
  private static runningWorldExists() {
    return allWorldHandlers().some((x) => x.runner !== undefined);
  }

  /** WorldAbbr/WorldNewができた段階でここに登録し、idを生成 */
  static register(name: WorldName, container: WorldContainer): WorldID {
    // 既に登録済みの場合登録されたidを返す
    const registered = WorldHandler.findRegistered(name, container);
    if (registered !== undefined) {
      return registered.id;
    }
    const id = genUUIDOf(WorldID);
    addWorldHandler(new WorldHandler(id, name, container));
    return id;
  }

  /** 指定したコンテナ・名前で登録済みのハンドラを返す（未登録の場合はundefined） */
  private static findRegistered(name: WorldName, container: WorldContainer) {
    return allWorldHandlers().find(
      (value) => value.container == container && value.name == name
    );
  }

  /**
   * 指定したコンテナ・名前のワールドが登録済みかどうか
   *
   * @param name ワールド名
   * @param container ワールドのコンテナ
   * @returns 登録済みの場合はtrue
   */
  static isRegistered(name: WorldName, container: WorldContainer) {
    return WorldHandler.findRegistered(name, container) !== undefined;
  }

  /**
   * 新規に作成するワールドとして登録する
   *
   * `register` と異なり、同じコンテナ・名前のワールドが登録済みの場合は既存のハンドラを返さずエラーとする。
   * 確認と登録の間に非同期処理を挟まないため、並行する他の操作と同じ名前を確保することはない。
   *
   * @param name 登録するワールド名
   * @param container 登録するコンテナ
   * @returns 新規に作成したハンドラ、登録済みの場合はエラー
   */
  private static registerNew(
    name: WorldName,
    container: WorldContainer
  ): Failable<WorldHandler> {
    if (WorldHandler.isRegistered(name, container))
      return errorMessage.value.worldName.alreadyUsed({ value: name });
    const id = WorldHandler.register(name, container);
    return getWorldHandler(id, name, container);
  }

  // worldIDからWorldHandlerを取得する
  static get(
    id: WorldID,
    name?: WorldName,
    container?: WorldContainer
  ): Failable<WorldHandler> {
    return getWorldHandler(id, name, container);
  }

  /** 現在のワールドの保存場所を返す */
  getSavePath() {
    return worldContainerToPath(this.container).child(this.name);
  }

  /** セーブデータを移動する*/
  private async move(
    name: WorldName,
    container: WorldContainer
  ): Promise<Failable<void>> {
    // 現在のワールドの保存場所
    const currentPath = this.getSavePath();
    // 変更される保存先
    const targetPath = worldContainerToPath(container).child(name);

    // パスに変化がない場合はなにもしない
    if (currentPath.path === targetPath.path) return;

    // 保存ディレクトリを移動する
    const move2SaveDir = await currentPath.moveTo(targetPath);
    if (isError(move2SaveDir)) return move2SaveDir;

    // 保存先を変更
    this.name = name;
    this.container = container;
  }

  /** ローカルに保存されたワールド設定Jsonを読み込む */
  private async loadLocalServerJson() {
    const savePath = this.getSavePath();
    return serverJsonFile.load(savePath);
  }

  /** ワールド設定Jsonをローカルに保存 */
  private async saveLocalServerJson(settings: WorldSettings) {
    const savePath = this.getSavePath();
    return serverJsonFile.save(savePath, settings);
  }

  /** リモートがあるかをチェックして、ある場合はpull */
  private async pull(progress?: GroupProgressor) {
    // ローカルに保存されたワールド設定Jsonを読み込む(リモートの存在を確認するため)

    const sub = progress?.subtitle({ key: 'server.local.loadSettingFiles' });
    const worldSettings = await this.loadLocalServerJson();
    sub?.delete();

    if (isError(worldSettings)) return worldSettings;

    // リモートが存在する場合Pull
    if (worldSettings.remote) {
      const remote = worldSettings.remote;
      const savePath = this.getSavePath();

      const pull = await pullRemoteWorld(
        savePath,
        remote,
        progress?.subGroup()
      );

      // Pullに失敗した場合エラー
      if (isError(pull)) return pull;
    }
  }

  private async push(progress?: GroupProgressor) {
    // ローカルに保存されたワールド設定Jsonを読み込む(リモートの存在を確認するため)
    const prog = progress?.subtitle({ key: 'server.remote.check' });
    const worldSettings = await this.loadLocalServerJson();
    prog?.delete();

    if (isError(worldSettings)) return worldSettings;

    // リモートが存在する場合Push
    const remote = worldSettings.remote;
    if (remote) {
      const pushProgress = progress?.subGroup();

      const savePath = this.getSavePath();
      const prog = pushProgress?.subGroup();
      const push = await pushRemoteWorld(savePath, remote, prog);
      pushProgress?.delete();

      // Pushに失敗した場合エラー
      if (isError(push)) return push;
    }
  }

  private async loadLocal() {
    const savePath = this.getSavePath();
    // ローカルの設定ファイルを読み込む
    return loadLocalFiles(savePath, this.id, this.name, this.container);
  }

  async save(
    world: WorldEdited,
    progress?: GroupProgressor
  ): Promise<WithError<Failable<World>>> {
    const func = async () => this.saveExec(world, progress);
    return this.promiseSpooler.spool(func, 'SAVE');
  }
  /** サーバーのデータを保存 */
  private async saveExec(
    world: WorldEdited,
    progress?: GroupProgressor
  ): Promise<WithError<Failable<World>>> {
    if (this.runner === undefined) {
      // 非起動中に設定を反映
      return this.saveExecNonRunning(world, progress);
    } else {
      // 起動中に設定を反映
      return this.saveExecRunning(world);
    }
  }

  /** 起動していないサーバーのデータを保存 */
  private async saveExecNonRunning(
    world: WorldEdited,
    progress?: GroupProgressor
  ): Promise<WithError<Failable<World>>> {
    const errors: ErrorMessage[] = [];

    // ワールド名に変更があった場合正常な名前かどうかを確認してワールドの保存場所を変更
    const worldNameHasChanged =
      this.container !== world.container || this.name !== world.name;
    if (worldNameHasChanged) {
      const newWorldName = await validateNewWorldName(
        world.container,
        world.name
      );
      if (isValid(newWorldName)) {
        // セーブデータを移動
        const moveRes = await this.move(world.name, world.container);
        if (isError(moveRes)) return withError(moveRes);
      } else {
        // 移動をキャンセル
        world.container = this.container;
        world.name = this.name;
        errors.push(newWorldName);
      }
    }

    const savePath = this.getSavePath();

    // リモートからpull
    const pullResult = await this.pull(progress);
    if (isError(pullResult)) return withError(pullResult);

    const loadLocalServerJson = async () => this.loadLocalServerJson();

    // ローカルに保存されたワールド設定Jsonを読み込む(使用中かどうかを確認するため)
    const sub = progress?.subtitle({ key: 'server.load.loadLocalSetting' });
    const worldSettings = await loadLocalServerJson();
    sub?.delete();

    if (isError(worldSettings)) return withError(worldSettings);

    // 使用中の場合、現状のデータを再読み込みして終了
    if (worldSettings.using) {
      errors.push(
        errorMessage.core.world.worldAleradyRunning({
          container: this.container,
          name: this.name,
        })
      );
      const sub = progress?.subtitle({ key: 'server.local.reloading' });
      const world = await this.loadLocal();
      sub?.delete();

      world.errors.push(...errors);
      return world;
    }

    // 変更をローカルに保存
    // additionalの解決、custum_map,remote_sourceの導入も行う
    const saveLocalFilesprogress = progress?.subtitle({
      key: 'server.save.title',
    });
    const result = await saveLocalFiles(savePath, world);
    result.errors.push(...errors);
    saveLocalFilesprogress?.delete();

    // リモートの存在を確認して存在したらpush
    const push = await this.push(progress);
    if (isError(push)) return withError(push, errors);

    return result;
  }

  /** 起動しているサーバーのデータを保存 */
  private async saveExecRunning(
    world: WorldEdited
  ): Promise<WithError<Failable<World>>> {
    const errors: ErrorMessage[] = [];

    // ワールド名に変更があった場合エラーに追加
    const worldNameHasChanged =
      this.container !== world.container || this.name !== world.name;
    if (worldNameHasChanged) {
      errors.push(
        errorMessage.core.world.cannotChangeRunningWorldName({
          container: this.container,
          name: this.name,
        })
      );
    }

    const savePath = this.getSavePath();

    // 現状のサーバー設定データ
    const current = await this.loadLocal();

    // 変更をローカルに保存
    // additionalの解決、custum_map,remote_sourceの導入も行う
    // (server.propertiesのポート番号は実行中のものを維持し，ユーザーが設定した値はサーバー終了後に反映する)
    const result = await saveLocalFiles(savePath, this.pinRunningPorts(world));
    result.errors.push(...errors);
    if (isValid(result.value)) {
      if (isValid(world.properties)) {
        // 保存したポート番号はユーザーの設定値としてサーバー終了後に復元する
        this.userPorts = pickServerPorts(world.properties);
      } else {
        ignoreError(
          world.properties,
          'server.properties が不正な場合は，サーバー終了後に復元するポート番号を更新しない'
        );
      }
    }
    this.replaceWithUserPorts(result.value);

    // リロード
    await this.runCommand('reload');

    // プレイヤー周りの設定を反映
    await this.reflectPlayerSettings(current.value, world, result.errors);

    return result;
  }

  /**
   * 実行中のサーバーに，プレイヤーの設定（op 権限・ホワイトリスト）の変更をコマンドで反映する
   *
   * TODO: どこかに実装を移動
   *
   * @param before 保存前のワールド
   * @param world 保存したワールド
   * @param errors 反映できなかった変更を伝えるエラーの追加先
   */
  private async reflectPlayerSettings(
    before: Failable<World>,
    world: WorldEdited,
    errors: ErrorMessage[]
  ) {
    // 差分を求められない場合は，次のサーバーの起動時に設定ファイルから反映されるため，ここでは反映しない
    if (isError(before)) {
      return ignoreError(
        before,
        '保存前のワールドを読み込めない場合は，差分を反映しない'
      );
    }
    if (isError(before.players)) {
      return ignoreError(
        before.players,
        '保存前のプレイヤーの一覧を読み込めない場合は，差分を反映しない'
      );
    }
    if (isError(world.players)) {
      return ignoreError(
        world.players,
        '保存したプレイヤーの一覧が不正な場合は，差分を反映しない'
      );
    }
    const [diff, sameMember] = getOpDiff(before.players, world.players);
    // op権限レベルが0になったプレイヤーに対してdeopを実行
    await asyncMap(diff[0], async (x) => this.runCommand(`deop ${x}`));

    if (isError(before.properties)) {
      ignoreError(
        before.properties,
        'server.properties を読み込めない場合は，op 権限のレベルを変更しない'
      );
    } else {
      const opPermissionLevel = before.properties['op-permission-level'];

      if (includes([1, 2, 3, 4] as const, opPermissionLevel)) {
        const diffs = diff[opPermissionLevel];
        // op権限レベルがop-permission-levelになったプレイヤーに対してopを実行
        await asyncMap(diffs, async (x) => this.runCommand(`op ${x}`));
        // op-permission-level 以外のレベルには，コマンドで変更できないため変更できなかったことを伝える
        for (const i of [1, 2, 3, 4] as const) {
          if (i !== opPermissionLevel && diff[i].length > 0) {
            errors.push(
              errorMessage.core.world.failedChangingOp({
                users: diff[i],
                op: i,
              })
            );
          }
        }
      }
    }
    if (!sameMember) await this.runCommand('whitelist reload');
  }

  /**
   * 実行中のサーバーに保存するワールドのserver.propertiesのポート番号を，実行中のポート番号に置き換える
   *
   * @param world 保存するワールド
   * @returns ポート番号を置き換えたワールド（引数のワールドは変更しない）
   */
  private pinRunningPorts(world: WorldEdited): WorldEdited {
    if (this.port === undefined || isError(world.properties)) return world;
    return {
      ...world,
      properties: withServerPorts(world.properties, this.port),
    };
  }

  /**
   * ワールドのserver.propertiesのポート番号を，ユーザーが設定しているポート番号に置き換える
   *
   * 実行中に保存したワールドをフロントエンドに返す際，実行中のポート番号がユーザーの設定値として扱われないようにする
   *
   * @param world 置き換え対象のワールド（直接変更する）
   */
  private replaceWithUserPorts(world: Failable<World>) {
    if (this.userPorts === undefined) return;
    if (isError(world)) {
      ignoreError(world, 'ワールドの失敗は呼び出し元が結果として返す');
      return;
    }
    if (isError(world.properties)) {
      ignoreError(
        world.properties,
        'server.properties を読み込めない場合は，置き換えるポート番号が無い'
      );
      return;
    }
    Object.assign(world.properties, this.userPorts);
  }

  /**
   * 前回起動時にワールドがusingのまま終了した場合に呼ぶ。
   * usingフラグを折ってPush
   */
  private async fix(): Promise<WithError<Failable<World>>> {
    const local = await this.loadLocal();
    const world = local.value;
    if (isError(world)) return local;

    // フラグを折ってjsonに保存
    world.using = false;
    const saveJson = await serverJsonFile.save(
      this.getSavePath(),
      constructWorldSettings(world)
    );
    if (isError(saveJson)) return withError(saveJson);

    // リモートにpush
    const push = await this.push();
    if (isError(push)) return withError(push);

    return local;
  }

  async load(): Promise<WithError<Failable<World>>> {
    const func = async () => {
      const result = await this.loadExec();
      // 実行中のポート番号がユーザーの設定値としてフロントエンドに渡らないようにする
      this.replaceWithUserPorts(result.value);
      return result;
    };
    const r = await this.promiseSpooler.spool(func);
    return r;
  }

  /** サーバーのデータをロード(戻り値がLocalWorldResult) */
  private async loadExec(
    progress?: GroupProgressor
  ): Promise<WithError<Failable<World>>> {
    // プログレスのタイトルを設定
    progress?.title({ key: 'server.load.title' });

    // ローカルに保存されたワールド設定Jsonを読み込む(実行中フラグの確認)
    progress?.subtitle({ key: 'server.load.loadLocalSetting' });
    const worldSettings = await this.loadLocalServerJson();
    if (isError(worldSettings)) return withError(worldSettings);

    const env_id = (await getSystemSettings()).user.id;

    // プレイ中のフラグが立っている &&
    // この環境が最終利用 &&
    // 現在起動中でない場合
    // (前回の起動時に正常にサーバーが終了しなかった場合)
    if (
      worldSettings.using === true &&
      worldSettings.last_id === env_id &&
      this.runner === undefined
    ) {
      // フラグを折ってPush
      progress?.subtitle({ key: 'server.remote.fixing' });
      return this.fix();
    }
    // リモートからpull
    const group = progress?.subGroup();
    const pullResult = await this.pull(group);
    group?.delete();
    if (isError(pullResult)) return withError(pullResult);

    // ローカルデータをロード
    const result = await this.loadLocal();

    return result;
  }

  async create(world: WorldEdited): Promise<WithError<Failable<World>>> {
    const func = async () => this.createExec(world);
    return this.promiseSpooler.spool(func);
  }

  /** サーバーのデータを新規作成して保存 */
  private async createExec(
    world: WorldEdited
  ): Promise<WithError<Failable<World>>> {
    this.container = world.container;
    this.name = world.name;
    const savePath = this.getSavePath();

    const errors: ErrorMessage[] = [];

    // ワールド名が使用不能だった場合(たぶん起こらない)
    const worldNameValidated = validateNewWorldName(
      world.container,
      world.name
    );
    if (isError(worldNameValidated)) {
      return withError(worldNameValidated, errors);
    }

    // 保存先ディレクトリを作成
    const made = await savePath.mkdir(true);
    if (isError(made)) return withError(made, errors);

    // ワールド設定Jsonをローカルに保存(これがないとエラーが出るため)
    const worldSettings = constructWorldSettings(world);
    // リモートの設定だけは消しておく(存在しないブランチからPullしないように)
    // 新規作成時にPull元を指定する場合はworld.remote_sourceを指定することで可能
    delete worldSettings.remote;
    const savedJson = await this.saveLocalServerJson(worldSettings);
    if (isError(savedJson)) return withError(savedJson, errors);

    // ワールドの最終プレイを現在時刻に
    world.last_date = getCurrentTimestamp();

    // データを保存
    return this.saveExec(world);
  }

  async delete(): Promise<WithError<Failable<undefined>>> {
    const func = async () => this.deleteExec();
    return this.promiseSpooler.spool(func);
  }

  /** ワールドを削除(リモ－トは削除しない) */
  private async deleteExec(): Promise<WithError<Failable<undefined>>> {
    const result = await failabilify(async () => this.getSavePath().remove())();
    if (isError(result)) return withError(result);

    removeWorldHandler(this.id);
    return withError(undefined);
  }

  /**
   * 保存先にある追加コンテンツの一覧を読み込む
   *
   * 保存処理などと同じ待機列で実行し、実行中の保存（追加コンテンツのコピー・削除）が終わってから読み込む
   *
   * @returns 保存先にある追加コンテンツの一覧
   */
  async loadContents() {
    return this.promiseSpooler.spool(async () =>
      serverAllAdditionalFiles.load(this.getSavePath(), this.id)
    );
  }

  /**
   * 保存先で読み込みに失敗した追加コンテンツを削除する
   *
   * 起動中のサーバーが使っているファイルを削除しないよう，起動中は削除しない
   *
   * @param type コンテンツの種類
   * @param file 削除するコンテンツ
   */
  async removeFailedContent(
    type: keyof WorldAdditional,
    file: ContentFile
  ): Promise<Failable<void>> {
    return this.promiseSpooler.spool(async () => {
      if (this.runner !== undefined) {
        return errorMessage.core.world.worldAleradyRunning({
          container: this.container,
          name: this.name,
        });
      }
      return serverAllAdditionalFiles.removeFailed(
        this.getSavePath(),
        type,
        file
      );
    });
  }

  /**
   * 作成途中で失敗したワールドを破棄する
   *
   * 不完全なワールドとして読み込まれないように、データを削除してWorldHandlerの登録も解除する。
   * データの削除に失敗した場合（ファイルロックなど）でも登録は解除し、存在しないワールドとして扱う。
   *
   * @param handler 破棄するワールドのハンドラ
   */
  private static async discardIncompleteWorld(handler: WorldHandler) {
    const removed = await handler.getSavePath().remove();
    if (isError(removed)) {
      sourceLoggers()
        .world.discardIncompleteWorld({
          container: handler.container,
          name: handler.name,
        })
        .error(removed);
    }
    removeWorldHandler(handler.id);
  }

  /** ワールドを複製 */
  async duplicate(name?: WorldName): Promise<WithError<Failable<World>>> {
    const func = async () => this.duplicateExec(name);
    return this.promiseSpooler.spool(func);
  }

  /** ワールドを複製 */
  private async duplicateExec(
    name?: WorldName
  ): Promise<WithError<Failable<World>>> {
    // 実行中は複製できない
    if (this.runner !== undefined) {
      return withError(
        errorMessage.core.world.cannotDuplicateRunningWorld({
          container: this.container,
          name: this.name,
        })
      );
    }

    // ワールド設定ファイルの内容を読み込む
    const worldSettings = await this.loadLocalServerJson();
    if (isError(worldSettings)) return withError(worldSettings);

    // リモートの情報を削除
    worldSettings.remote = undefined;
    // 使用中フラグを削除
    worldSettings.using = false;

    // 複製先のワールドの名前を決めて登録する
    // （名前を指定された場合も、既存のワールドを上書き・削除しないよう未使用の名前であることを確認する）
    // 名前の検証から登録までの間に、並行する他の複製が同じ名前を登録した場合は登録に失敗する。
    // その場合、名前を自動で決める場合は別の名前で再試行し、指定された名前の場合は複製を中止する。
    let newHandler: Failable<WorldHandler>;
    do {
      const newName =
        name === undefined
          ? await getDuplicateWorldName(this.container, this.name)
          : await validateUnusedWorldName(this.container, name);
      if (isError(newName)) return withError(newName);
      newHandler = WorldHandler.registerNew(newName, this.container);
    } while (isError(newHandler) && name === undefined);
    if (isError(newHandler)) return withError(newHandler);

    const copied = await this.getSavePath().copyTo(newHandler.getSavePath());
    if (isError(copied)) {
      await WorldHandler.discardIncompleteWorld(newHandler);
      return withError(copied);
    }

    // 設定ファイルを上書き
    const savedJson = await newHandler.saveLocalServerJson(worldSettings);
    if (isError(savedJson)) {
      await WorldHandler.discardIncompleteWorld(newHandler);
      return withError(savedJson);
    }

    const loaded = await newHandler.load();
    if (isError(loaded.value)) {
      await WorldHandler.discardIncompleteWorld(newHandler);
    }
    return loaded;
  }

  /** ワールドをバックアップ */
  async backup(): Promise<WithError<Failable<BackupData>>> {
    const func = async () => this.backupExec();
    return this.promiseSpooler.spool(func);
  }

  /** ワールドをバックアップ */
  private async backupExec(): Promise<WithError<Failable<BackupData>>> {
    const backupPath = await getBackUpPath(this.container, this.name);

    // リモートのデータを一時的に削除
    const localJson = await this.loadLocalServerJson();
    if (isError(localJson)) return withError(localJson);
    const remote = localJson.remote;
    delete localJson.remote;
    const saveTmp4Local = await this.saveLocalServerJson(localJson);
    if (isError(saveTmp4Local)) return withError(saveTmp4Local);
    localJson.remote = remote;

    // tarファイルを生成
    const tar = await createTar(this.getSavePath(), true);
    if (isError(tar)) return withError(tar);

    // リモートのデータを復旧
    const saveRecover = await this.saveLocalServerJson(localJson);
    if (isError(saveRecover)) return withError(saveRecover);

    // tarファイルを保存
    const failableWrite = await backupPath.write(tar);
    if (isError(failableWrite)) return withError(failableWrite);

    // バックアップデータを返却
    return withError(await parseBackUpPath(backupPath));
  }

  /** ワールドにバックアップを復元 */
  async restore(backup: BackupData): Promise<WithError<Failable<World>>> {
    const func = async () => this.restoreExec(backup);
    return this.promiseSpooler.spool(func);
  }

  /** ワールドにバックアップを復元 */
  private async restoreExec(
    backup: BackupData
  ): Promise<WithError<Failable<World>>> {
    const beforeLocalJson = await this.loadLocalServerJson();
    if (isError(beforeLocalJson)) return withError(beforeLocalJson);
    const remote = beforeLocalJson.remote;

    const tarPath = new Path(backup.path);
    if (!(await tarPath.exists())) {
      return withError(
        errorMessage.data.path.notFound({
          type: 'file',
          path: backup.path,
        })
      );
    }
    const savePath = this.getSavePath();

    // 展開先の一時フォルダ
    const tempDir = await allocateTempDir();
    if (isError(tempDir)) return withError(tempDir);

    // tarファイルを展開
    const decompressResult = await decompressTar(tarPath, tempDir);

    // 展開に失敗した場合
    if (isError(decompressResult)) {
      await removeTempDir(tempDir);
      return withError(decompressResult);
    }
    const afterLocalJson = await serverJsonFile.load(tempDir);
    // Jsonの読み込みに失敗した場合
    if (isError(afterLocalJson)) {
      await removeTempDir(tempDir);
      return withError(afterLocalJson);
    }

    // 一時フォルダの中身をこのパスに移動（失敗した場合も展開した一時フォルダは削除する）
    const removedSavePath = await savePath.remove();
    if (isError(removedSavePath)) {
      await removeTempDir(tempDir);
      return withError(removedSavePath);
    }
    const moveSavePath = await tempDir.moveTo(savePath);
    await removeTempDir(tempDir);
    if (isError(moveSavePath)) return withError(moveSavePath);

    // remoteをrestore前のデータで上書き
    afterLocalJson.remote = remote;
    const saveLocal = await this.saveLocalServerJson(afterLocalJson);
    if (isError(saveLocal)) return withError(saveLocal);

    return this.loadExec();
  }

  /** すべてのサーバーが終了した場合のみシャットダウン */
  private async shutdown() {
    // TODO: この実装ひどい
    await sleep(1);

    // 他のサーバーが実行中の時何もせずに終了
    if (WorldHandler.runningWorldExists()) return;

    // autoShutDown:false の時何もせずに終了
    const sys = await getSystemSettings();
    if (!sys.user.autoShutDown) return;

    // フロントエンドにシャットダウンするかどうかを問い合わせる
    const doShutDown = await api.invoke.CheckShutdown();

    // 問い合わせに失敗した時（画面が無い・画面の処理が失敗した等）は，確認が取れていないため安全側に倒してシャットダウンしない
    if (isError(doShutDown)) {
      sourceLoggers().world.shutdown({ id: this.id }).warn(doShutDown);
      return;
    }

    // シャットダウンがキャンセルされた時何もせずに終了
    if (!doShutDown) return;

    // アプリケーションを終了
    await closeServerStarterAndShutDown();
  }

  async run(progress: GroupProgressor): Promise<WithError<Failable<World>>> {
    const result = await this.runExec(progress);

    // サーバーの実行に成功した場合のみシャットダウン(シャットダウンしないこともある)
    // （シャットダウンの確認を待たずに実行結果を返す）
    if (isValid(result)) {
      runDetached(this.shutdown(), (e) =>
        sourceLoggers().world.shutdown({ id: this.id }).error(e)
      );
    }

    return result;
  }

  private async checkPortAvailability(port: number): Promise<boolean> {
    // ポートが使用中か確認
    let portIsUsed = await portInUse(port);

    // サーバーランナーの中で同じポートを使用しているものがないか確認
    portIsUsed ||= allWorldHandlers().some((x) => x.port === port);

    return !portIsUsed;
  }

  /**
   * 使用可能なポート(1024–49151)を探す
   * 100回乱数でトライして、見つからなかった場合はエラー
   */
  private async getFreePort(): Promise<Failable<number>> {
    let port = 1024;
    for (let i = 0; i < 100; i++) {
      const candidate = randomInt(1024, 49152);
      if (isError(candidate)) return candidate;
      port = candidate;
      if (await this.checkPortAvailability(port)) return port;
    }
    return errorMessage.core.world.serverPortIsUsed({
      port,
    });
  }

  /**
   * 使用ポートを決定
   */
  private async definePortNumber(
    beforeWorld: World,
    ngrokToken: string | undefined
  ): Promise<WithError<Failable<number>>> {
    if (isNgrokEnabled(beforeWorld, ngrokToken)) {
      // Ngrokを使用する場合 開いてるポートを適当に使う
      return withError(await this.getFreePort());
    } else {
      // Ngrokを使用しない場合 ポートが空いてるかチェック
      let port = 25565;
      if (isError(beforeWorld.properties)) {
        ignoreError(
          beforeWorld.properties,
          'server.properties を読み込めない場合は既定のポート番号を使う'
        );
      } else {
        const serverPort = beforeWorld.properties['server-port'];
        if (typeof serverPort === 'number') port = serverPort;
      }

      // ポートが使用中でも起動は試みる（使用中であることを伝える）
      const portIsUsed = !(await this.checkPortAvailability(port));
      const errors = portIsUsed
        ? [errorMessage.core.world.serverPortIsUsed({ port })]
        : [];
      return withError(port, errors);
    }
  }

  /**
   * データを同期して サーバーを起動し，終了まで待機する
   *
   * 起動準備と終了後の処理は保存処理等と同じ待機列で直列に実行する
   * (並列に実行すると，起動準備中に行われた保存処理によってserver.propertiesのポート番号が上書きされることがある)
   */
  private async runExec(
    progress: GroupProgressor
  ): Promise<WithError<Failable<World>>> {
    const ready = await this.promiseSpooler.spool(async () =>
      this.readyRunExec(progress)
    );
    const context = ready.value;
    if (isError(context)) return withError(context, ready.errors);

    // サーバーの終了を待機
    // (実行処理が例外で終了した場合も，終了後の処理を行って状態を元に戻す)
    const serverResult = await safeExecAsync(async () => context.runner);

    const after = await this.promiseSpooler.spool(async () =>
      this.afterRunExec(progress, context, serverResult)
    );
    after.errors.unshift(...ready.errors);
    return after;
  }

  /**
   * データを同期してサーバーの起動を開始する
   *
   * @returns 起動したサーバーと，終了後の処理に必要な情報
   */
  private async readyRunExec(
    progress: GroupProgressor
  ): Promise<WithError<Failable<ReadyRunContext>>> {
    const beforeTitle = progress.title({
      key: 'server.run.before.title',
    });
    const errors: ErrorMessage[] = [];

    // 起動中の場合エラー
    if (this.runner !== undefined)
      return withError(
        errorMessage.core.world.worldAleradyRunning({
          container: this.container,
          name: this.name,
        })
      );

    // ワールド情報をリモートから取得
    const loadResult = await this.loadExec(progress);

    // 取得に失敗したらエラー
    if (isError(loadResult.value))
      return withError(loadResult.value, loadResult.errors);

    errors.push(...loadResult.errors);

    /** ワールド起動直前のワールド設定 */
    const beforeWorld = loadResult.value;

    // serverstarterの実行者UUID
    const sysSettings = await getSystemSettings();

    // 起動している場合エラー
    if (beforeWorld.using)
      return withError(
        errorMessage.core.world.worldAleradyRunning({
          container: this.container,
          name: this.name,
          owner: beforeWorld.last_user,
        }),
        errors
      );

    const settings = constructWorldSettings(beforeWorld);
    const savePath = this.getSavePath();

    // ポート番号を取得
    const definedPort = await this.definePortNumber(
      beforeWorld,
      sysSettings.user.ngrokToken
    );
    errors.push(...definedPort.errors);
    const port = definedPort.value;
    if (isError(port)) return withError(port, errors);

    // 実行時のサーバープロパティ(ポートだけ違う)
    const userProperties = isError(beforeWorld.properties)
      ? (ignoreError(
          beforeWorld.properties,
          'server.properties を読み込めない場合はシステム設定の既定値で起動する'
        ) ?? sysSettings.world.properties)
      : beforeWorld.properties;
    const saveProperties = await serverPropertiesFile.save(
      savePath,
      withServerPorts(userProperties, port)
    );
    if (isError(saveProperties)) return withError(saveProperties, errors);

    // ngrokが必要な場合は起動
    const ngrokListener = await readyNgrok(
      beforeWorld,
      port,
      sysSettings.user.ngrokToken
    );
    if (isError(ngrokListener)) {
      // 起動しないため，server.propertiesをユーザーの設定値に戻す
      const restored = await serverPropertiesFile.save(
        savePath,
        userProperties
      );
      if (isError(restored)) errors.push(restored);
      return withError(ngrokListener, errors);
    }

    // ポートを登録
    this.port = port;
    this.userPorts = pickServerPorts(userProperties);

    // 起動準備の途中で例外が発生した場合は，サーバー終了後と同様に
    // ポート番号・Ngrok・使用中フラグを元に戻してからエラーを返す
    const started = await safeExecAsync(async () => {
      // 使用中フラグを立てて保存（保存・同期できなくても起動は続ける）
      settings.using = true;
      settings.last_user = sysSettings.user.owner;
      settings.last_date = getCurrentTimestamp();
      settings.last_id = sysSettings.user.id;
      const sub = progress.subtitle({ key: 'server.local.savingSettingFiles' });
      const savedJson = await serverJsonFile.save(savePath, settings);
      if (isError(savedJson)) errors.push(savedJson);
      sub.delete();

      // pushを実行 TODO: 失敗時の処理
      const pushed = await this.push(progress);
      if (isError(pushed)) errors.push(pushed);

      // pluginとvanillaでファイル構造を切り替える
      const directoryFormatResult = await formatWorldDirectory(
        savePath,
        settings.version,
        progress
      );
      errors.push(...directoryFormatResult.errors);
      // ディレクトリ構造を変換できない場合は，ワールドの読み込み位置を誤るため起動しない
      if (isError(directoryFormatResult.value)) {
        return directoryFormatResult.value;
      }

      const notification: ServerStartNotification = { port };

      const ngrokURL = ngrokListener?.url();
      if (ngrokURL) notification.ngrokURL = ngrokURL.slice(6);

      beforeTitle.delete();

      // サーバーの実行を開始
      // (起動後に例外が発生すると，サーバーが起動したまま管理できなくなるため，
      //  サーバーの起動は例外が発生しうる処理をすべて終えてから行う)
      const runner = runRebootableServer(
        savePath,
        this.id,
        settings,
        progress,
        notification
      );
      this.runner = runner;
      return { runner, ngrokListener, settings };
    });
    if (isValid(started)) return withError(started, errors);

    const deleted = safeExec(() => beforeTitle.delete());
    if (isError(deleted)) errors.push(deleted);
    // 後処理（リモートへのpushなど）でも例外が発生した場合は，元のエラーを優先して返す
    const after = await safeExecAsync(async () =>
      this.afterRunExec(progress, { ngrokListener, settings }, started)
    );
    if (isError(after)) errors.push(after);
    else errors.push(...after.errors);
    return withError(started, errors);
  }

  /**
   * サーバー終了後に設定を元に戻してデータを同期する
   *
   * 起動準備の途中で失敗した場合の後処理にも利用する
   *
   * @param progress 進捗の表示先
   * @param context 起動時の情報
   * @param serverResult サーバーの実行結果
   * @returns 終了後のワールド情報
   */
  private async afterRunExec(
    progress: GroupProgressor,
    context: Pick<ReadyRunContext, 'ngrokListener' | 'settings'>,
    serverResult: Failable<undefined>
  ): Promise<WithError<Failable<World>>> {
    const { ngrokListener, settings } = context;
    const savePath = this.getSavePath();
    const userPorts = this.userPorts;
    const errors: ErrorMessage[] = [];

    // ポートを削除
    this.port = undefined;
    this.userPorts = undefined;
    this.runner = undefined;

    progress.title({
      key: 'server.run.after.title',
    });

    // server.propertiesのポート番号をユーザーの設定値に戻す
    // (サーバーが異常終了した場合も含め，リモートへのpushより前に戻しておく)
    if (userPorts !== undefined) {
      const restored = await this.restoreUserPorts(savePath, userPorts);
      if (isError(restored)) errors.push(restored);
    }

    // Ngrokを閉じる (失敗しても終了後の処理は続行する)
    if (ngrokListener) {
      const closed = await failabilify(closeNgrok)(ngrokListener);
      if (isError(closed)) errors.push(closed);
    }

    // 使用中フラグを折り，ワールドの最終プレイを現在時刻にして保存を試みる (無理なら諦める)
    settings.last_date = getCurrentTimestamp();
    settings.using = false;
    const saveSub = progress.subtitle({ key: 'server.save.localSetting' });
    const savedJson = await serverJsonFile.save(savePath, settings);
    if (isError(savedJson)) errors.push(savedJson);
    saveSub.delete();

    // pushを実行
    const pushed = await this.push(progress);
    if (isError(pushed)) errors.push(pushed);

    // サーバーの実行が失敗していたらエラー
    if (isError(serverResult)) return withError(serverResult, errors);

    // ワールド情報を再取得
    const afterWorld = await this.loadExec(progress);
    afterWorld.errors.unshift(...errors);
    return afterWorld;
  }

  /**
   * server.propertiesのポート番号をユーザーの設定値に戻す
   *
   * @param savePath ワールドの保存先
   * @param userPorts ユーザーが設定しているポート番号
   */
  private async restoreUserPorts(
    savePath: Path,
    userPorts: ServerPorts
  ): Promise<Failable<void>> {
    const properties = await serverPropertiesFile.load(savePath);
    if (isError(properties)) return properties;
    return serverPropertiesFile.save(
      savePath,
      withServerPorts(properties, userPorts)
    );
  }

  /** コマンドを実行 */
  async runCommand(command: string) {
    // コマンドが"/"で始まった場合"/"を削除
    if (command.startsWith('/')) command = command.slice(1);
    await this.runner?.runCommand(command);
  }

  /** サーバーを再起動 */
  async reboot() {
    await this.runner?.reboot();
  }
}

/** In Source Testing */
if (import.meta.vitest) {
  describe('PromiseSpooler', () => {
    /** 完了を外から指示できる処理（後続の処理を待機列に並べるために使う） */
    function blocker() {
      let release = () => {};
      const done = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { process: async () => done, release };
    }

    test('同じチャンネルの処理は最新のものだけ実行し，上書きされた処理の呼び出し元にも最新の結果を返す', async () => {
      const spooler = new PromiseSpooler();
      const ran: string[] = [];
      const running = blocker();
      const first = spooler.spool(running.process);

      // 実行中の処理の後ろに，同じチャンネルの処理を 2 つと，チャンネルの無い処理を並べる
      const a = spooler.spool(async () => {
        ran.push('A');
        return 'A';
      }, 'X');
      const b = spooler.spool(async () => {
        ran.push('B');
        return 'B';
      }, 'X');
      const c = spooler.spool(async () => {
        ran.push('C');
        return 'C';
      });
      running.release();
      await first;

      expect(await a).toBe('B');
      expect(await b).toBe('B');
      expect(await c).toBe('C');
      expect(ran).toEqual(['B', 'C']);
    });

    test('上書きした処理が失敗した場合は，上書きされた処理の呼び出し元にも失敗を返し，後続の処理は続ける', async () => {
      const spooler = new PromiseSpooler();
      const running = blocker();
      const first = spooler.spool(running.process);

      const a = spooler.spool(async () => 'A', 'X');
      const b = spooler.spool(async () => Promise.reject(new Error('B')), 'X');
      const c = spooler.spool(async () => 'C');
      running.release();
      await first;

      await expect(a).rejects.toThrow('B');
      await expect(b).rejects.toThrow('B');
      expect(await c).toBe('C');
    });
  });
}
