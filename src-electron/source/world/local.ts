import { GroupProgressor } from 'app/src-electron/common/progress';
import {
  PlayerUUID,
  WorldContainer,
  WorldName,
} from 'app/src-electron/schema/brands';
import {
  ErrorMessage,
  Failable,
  WithError,
} from 'app/src-electron/schema/error';
import { PlayerSetting } from 'app/src-electron/schema/player';
import { Version } from 'app/src-electron/schema/version';
import { World, WorldEdited, WorldID } from 'app/src-electron/schema/world';
import { Path } from 'app/src-electron/util/binary/path';
import { isError, isValid } from 'app/src-electron/util/error/error';
import { ignoreError } from 'app/src-electron/util/error/ignore';
import { withError } from 'app/src-electron/util/error/witherror';
import { asyncMap } from 'app/src-electron/util/obj/objmap';
import {
  LEVEL_NAME,
  PLUGIN_NETHER_LEVEL_NAME,
  PLUGIN_THE_END_LEVEL_NAME,
} from '../../source/const';
import { errorMessage } from '../../util/error/construct';
import { serverAllAdditionalFiles } from '../additionalContents/all';
import { pullRemoteWorld } from '../remote/remote';
import { importCustomMap } from './customMap';
import { serverIconFile } from './files/icon';
import {
  serverJsonFile,
  WorldDirectoryTypes,
  WorldSettings,
} from './files/json';
import { Ops, serverOpsFile } from './files/ops';
import { serverPropertiesFile } from './files/properties';
import { serverWhitelistFile, Whitelist } from './files/whitelist';

function toPlayers(ops: Ops, whitelist: Whitelist): PlayerSetting[] {
  const map: Record<PlayerUUID, PlayerSetting> = {};

  whitelist.forEach(({ uuid, name }) => (map[uuid] = { uuid, name }));

  ops.forEach(
    ({ uuid, name, level, bypassesPlayerLimit }) =>
      (map[uuid] = {
        uuid,
        name,
        op: {
          level,
          bypassesPlayerLimit,
        },
      })
  );

  return Object.values(map);
}

function fromPlayers(players: PlayerSetting[]): [Ops, Whitelist] {
  const whitelist: Whitelist = [];
  const ops: Ops = [];

  players.forEach(({ uuid, name, op }) => {
    whitelist.push({ uuid, name });
    if (op !== undefined) {
      ops.push({ uuid, name, ...op });
    }
  });

  return [ops, whitelist];
}
// ローカルのサーバーディレクトリからWorld情報を取得
export async function loadLocalFiles(
  savePath: Path,
  id: WorldID,
  name: WorldName,
  container: WorldContainer
): Promise<WithError<Failable<World>>> {
  // server_settings.json
  // server.properties
  // world/icon.png
  // を並列読み込み
  const [
    worldSettings,
    properties,
    _avater_path,
    _ops,
    _whitelist,
    additional,
  ] = await Promise.all([
    serverJsonFile.load(savePath),
    serverPropertiesFile.load(savePath),
    serverIconFile.load(savePath),
    serverOpsFile.load(savePath),
    serverWhitelistFile.load(savePath),
    serverAllAdditionalFiles.load(savePath, id),
  ]);
  const errors: ErrorMessage[] = [];

  errors.push(...additional.errors);

  // worldSettingsJsonが読み込めなかった場合はエラー
  if (isError(worldSettings)) return withError(worldSettings, errors);

  let players: World['players'];

  // opsとwhitelistが両方読み込めた場合のみplayersを有効化
  if (isValid(_ops) && isValid(_whitelist)) {
    players = toPlayers(_ops, _whitelist);
  } else {
    if (isError(_ops)) {
      players = errorMessage.data.path.invalidContent.invalidOpsJson({
        type: 'file',
        path: serverOpsFile.path(savePath).path,
      });
    } else {
      players = errorMessage.data.path.invalidContent.invalidWhitelistJson({
        type: 'file',
        path: serverWhitelistFile.path(savePath).path,
      });
    }
  }

  // avater_pathが読み込めなかった場合は未設定にする
  const avater_path = isValid(_avater_path)
    ? _avater_path
    : ignoreError(
        _avater_path,
        'アイコンが無いワールドはアイコンなしで表示する'
      );

  // worldオブジェクトを生成
  const world: World = {
    id,
    name,
    container,
    avater_path,
    version: worldSettings.version,
    using: worldSettings.using,
    remote: worldSettings.remote,
    last_date: worldSettings.last_date,
    last_user: worldSettings.last_user,
    last_id: worldSettings.last_id,
    memory: worldSettings.memory,
    javaArguments: worldSettings.javaArguments,
    additional: additional.value.additional,
    properties,
    players,
    ngrok_setting: worldSettings.ngrok_setting,
  };

  return withError(world, errors);
}

/** ローカルのサーバーディレクトリにWorld情報を保存
 * 戻り値は保存結果(保存の成否によって引数の値と異なる可能性あり) */
export async function saveLocalFiles(
  savePath: Path,
  world: WorldEdited
): Promise<WithError<Failable<World>>> {
  let worldSettings = constructWorldSettings(world);

  const errors: ErrorMessage[] = [];

  async function constructResult() {
    // ローカルのデータを再読み込み
    const result = await loadLocalFiles(
      savePath,
      world.id,
      world.name,
      world.container
    );
    result.errors.push(...errors);
    return result;
  }

  // カスタムマップの導入処理
  // TODO: メソッドを分割すべき
  if (world.custom_map) {
    // ファイル削除待機
    const removeRes = await asyncMap(
      [PLUGIN_NETHER_LEVEL_NAME, PLUGIN_THE_END_LEVEL_NAME],
      async (path) => savePath.child(path).remove()
    );
    errors.push(...removeRes.filter(isError));

    // 導入待機
    const importResult = await importCustomMap(
      world.custom_map,
      savePath,
      worldSettings
    );

    // 導入に失敗した場合
    if (isError(importResult)) errors.push(importResult);
    else {
      world.avater_path = world.custom_map.icon ?? world.avater_path;

      worldSettings = importResult.settings;
      if (importResult.properties === undefined) {
        // 配布マップにserver.propertiesの情報が含まれていない場合
        // gamemode/difficulty/hardcoreをローカスのデータで上書き
        if (isValid(world.properties)) {
          world.properties.gamemode = world.custom_map.gamemode;
          world.properties.difficulty = world.custom_map.difficulty;
          world.properties.hardcore = world.custom_map.hardcore;
        }
      } else {
        // 配布マップにserver.propertiesの情報が含まれていた場合
        if (isValid(world.properties)) {
          // 元のserver.propertiesとマージ
          world.properties = {
            ...world.properties,
            ...importResult.properties,
          };
        } else {
          // server.propertiesを上書き
          world.properties = importResult.properties;
        }
      }
    }
  }

  // リモートワールドの導入処理
  if (world.remote_source) {
    const pull = await pullRemoteWorld(savePath, world.remote_source);
    if (isError(pull)) errors.push(pull);
  }

  const promisses: Promise<Failable<unknown>>[] = [
    serverJsonFile.save(savePath, worldSettings),
    serverIconFile.save(savePath, world.avater_path),
  ];

  // custom_mapがある場合はAdditionalを保存しない
  if (!world.custom_map) {
    promisses.push(
      serverAllAdditionalFiles
        .save(savePath, world.additional)
        .then((v) => errors.push(...v.errors))
    );
  }

  // world.playersが正常値の場合ファイル(ops.json,whitelist.json)に保存
  // （読み込みに失敗していた場合は，ファイルを上書きしないよう保存しない）
  if (isError(world.players)) {
    ignoreError(world.players, '読み込めなかったプレイヤーの設定は保存しない');
  } else {
    const [ops, whitelist] = fromPlayers(world.players);
    promisses.push(
      serverOpsFile.save(savePath, ops),
      serverWhitelistFile.save(savePath, whitelist)
    );
  }

  // world.propertiesが正常値の場合ファイル(server.properties)に保存
  // （読み込みに失敗していた場合は，ファイルを上書きしないよう保存しない）
  if (isError(world.properties)) {
    ignoreError(world.properties, '読み込めなかったサーバーの設定は保存しない');
  } else {
    promisses.push(serverPropertiesFile.save(savePath, world.properties));
  }

  const promissesRes = await Promise.all(promisses);
  errors.push(...promissesRes.filter(isError));

  // ローカルのデータを再読み込みして返却
  return constructResult();
}

export function constructWorldSettings(world: World | WorldEdited) {
  const worldSettings: WorldSettings = {
    memory: world.memory,
    javaArguments: world.javaArguments,
    version: world.version,
    remote: world.remote,
    last_date: world.last_date,
    last_user: world.last_user,
    last_id: world.last_id,
    using: world.using,
    ngrok_setting: world.ngrok_setting,
  };
  return worldSettings;
}

const VANILLA_NETHER_DIM = `${LEVEL_NAME}/DIM-1`;
const VANILLA_THE_END_DIM = `${LEVEL_NAME}/DIM1`;

const PLUGIN_NETHER_DIM = `${LEVEL_NAME}_nether/DIM-1`;
const PLUGIN_THE_END_DIM = `${LEVEL_NAME}_the_end/DIM1`;

/** ワールドのディレクトリが vanilla | plugin のどちらかを推定する
 * world_nether/DIM-1, world_the_end/DIM-1 のどちらかが存在する場合は plugin
 * それ以外はvanilla */
async function estimateWorldDirectoryType(
  savePath: Path
): Promise<WorldDirectoryTypes> {
  const nether = savePath.child('world_nether/DIM-1');
  if (await nether.exists()) return 'plugin';
  const the_end = savePath.child('world_the_end/DIM1');
  if (await the_end.exists()) return 'plugin';
  return 'vanilla';
}

/** 起動するVersion(type)に合わせてワールドのセーブデータの構成を変更する */
export async function formatWorldDirectory(
  savePath: Path,
  version: Version,
  progress?: GroupProgressor
): Promise<WithError<Failable<undefined>>> {
  const directoryTypeMap: Record<Version['type'], WorldDirectoryTypes> = {
    unknown: 'vanilla',
    vanilla: 'vanilla',
    spigot: 'plugin',
    papermc: 'plugin',
    forge: 'vanilla',
    neoforge: 'vanilla',
    mohistmc: 'plugin',
    fabric: 'vanilla',
  };
  const next = directoryTypeMap[version.type];

  const current = await estimateWorldDirectoryType(savePath);
  if (current === next) return withError(undefined);

  const vanillaNether = savePath.child(VANILLA_NETHER_DIM);
  const vanillaEnd = savePath.child(VANILLA_THE_END_DIM);
  const pluginNether = savePath.child(PLUGIN_NETHER_DIM);
  const pluginEnd = savePath.child(PLUGIN_THE_END_DIM);

  progress?.title({ key: 'server.run.before.convertDirectory' });
  switch (true) {
    case current === 'vanilla' && next === 'plugin':
      const moveV2P = await asyncMap(
        [
          { from: vanillaNether, to: pluginNether },
          { from: vanillaEnd, to: pluginEnd },
        ],
        async ({ from, to }) => from.moveTo(to)
      );
      return withError(undefined, moveV2P.filter(isError));
    case current === 'plugin' && next === 'vanilla':
      const moveP2V = await asyncMap(
        [
          { from: pluginNether, to: vanillaNether },
          { from: pluginEnd, to: vanillaEnd },
        ],
        async ({ from, to }) => from.moveTo(to)
      );
      return withError(undefined, moveP2V.filter(isError));
    default:
      // 新しいディレクトリ構造を追加した場合に，変換を実装し忘れていないかを示す
      // （変換しないまま起動すると，ワールドの読み込み位置を誤り新しいワールドが生成されるため，失敗として返す）
      return withError(
        errorMessage.system.assertion({
          message: `not implemanted worldDirectoryType conversion: ${current} to ${next}`,
        })
      );
  }
}
