import { CustomMapData } from 'app/src-electron/schema/filedata';
import { ServerProperties } from 'app/src-electron/schema/serverproperty';
import {
  AllVanillaVersion,
  VanillaVersion,
} from 'app/src-electron/schema/version';
import { ZipFile } from 'app/src-electron/util/binary/archive/zipFile';
import { BytesData } from 'app/src-electron/util/binary/bytesData';
import { Path } from 'app/src-electron/util/binary/path';
import { errorMessage } from 'app/src-electron/util/error/construct';
import { isError, isValid } from 'app/src-electron/util/error/error';
import { Failable } from 'app/src-electron/util/error/failable';
import { ignoreError } from 'app/src-electron/util/error/ignore';
import { asyncMap } from 'app/src-electron/util/obj/objmap';
import { ServerAdditionalFiles } from '../additionalContents/base';
import { datapackFiles } from '../additionalContents/datapack/datapack';
import { modFiles } from '../additionalContents/mod/mod';
import { pluginFiles } from '../additionalContents/plugin/plugin';
import { LEVEL_NAME, unzipPath } from '../const';
import { versionContainer } from '../containers';
import { sourceLoggers } from '../sourceLogger';
import { WorldSettings } from './files/json';
import {
  SERVER_PROPERTIES_PATH,
  serverPropertiesFile,
} from './files/properties';
import { LevelDat } from './misc/levelDat';

const LEVEL_DAT = 'level.dat';

async function findLevelDatInZip(
  zip: ZipFile
): Promise<Failable<[string, BytesData]>> {
  // ZIP内に ( level.dat | */level.dat ) があった場合OK
  const levelDats = await zip.match(/^([^<>:;,?"*|/\\]+\/)?level\.dat$/);
  if (isError(levelDats)) return levelDats;
  const keys = Object.keys(levelDats);
  if (keys.length > 1) {
    return errorMessage.data.path.invalidContent.customMapZipWithMultipleLevelDat(
      {
        path: zip.path.path,
        innderPath: keys,
      }
    );
  }
  if (keys.length === 0) {
    return errorMessage.data.path.invalidContent.invalidCustomMap({
      type: 'file',
      path: zip.path.path,
    });
  }
  const [path, filedata] = Object.entries(levelDats)[0];
  if (isError(filedata)) return filedata;
  return [path, filedata];
}

async function findIconPngInZip(zip: ZipFile): Promise<Failable<BytesData>> {
  // ZIP内に ( icon.png | */icon.png ) があった場合OK
  const pngs = await zip.match(/^([^<>:;,?"*|/\\]+\/)?icon\.png$/);
  if (isError(pngs)) return pngs;
  return Object.values(pngs)[0];
}

/** ワールドとして読み込めなかったことを示すエラーを生成する */
function invalidCustomMapError(path: Path, isDirectory: boolean) {
  return errorMessage.data.path.invalidContent.invalidCustomMap({
    type: isDirectory ? 'directory' : 'file',
    path: path.path,
  });
}

/** パスを受け適切なマップ形式だった場合CustomMapを返す */
export async function loadCustomMap(
  path: Path
): Promise<Failable<CustomMapData>> {
  const isDirectory = await path.isDirectory();
  if (isError(isDirectory)) return isDirectory;

  /** level.dat の内容 */
  let dat: Failable<BytesData>;

  /** icon.png の内容 */
  let icon: BytesData | undefined;

  if (isDirectory) {
    // ディレクトリの場合

    // level.dat の読み込み
    const datPath = path.child(LEVEL_DAT);
    if (!(await datPath.exists())) {
      // /level.dat がない場合エラー
      return invalidCustomMapError(path, true);
    }
    dat = await BytesData.fromPath(datPath);

    // /icon.pngを読み込み
    const iconPath = path.child('icon.png');
    const iconData = await BytesData.fromPath(iconPath);
    icon = isValid(iconData)
      ? iconData
      : ignoreError(iconData, 'アイコンが無いワールドはアイコンなしで取り込む');
  } else {
    // zipの場合
    if (path.extname() !== '.zip') {
      // zipでないファイル場合エラー
      return invalidCustomMapError(path, false);
    }
    // zipの場合
    const zip = new ZipFile(path);

    // /level.dat が取得できない場合エラー
    const datFile = await findLevelDatInZip(zip);
    if (isError(datFile)) return datFile;

    dat = datFile[1];

    // /icon.pngを読み込み
    const iconFile = await findIconPngInZip(zip);
    icon = isValid(iconFile)
      ? iconFile
      : ignoreError(iconFile, 'アイコンが無いワールドはアイコンなしで取り込む');
  }

  if (isError(dat)) return dat;
  const rawDatContent = await dat.nbt();
  if (isError(rawDatContent)) return rawDatContent;

  // 必要な値が欠けているlevel.dat(古い形式など)は例外にせず，読み込めないワールドとして扱う
  const parsedDat = LevelDat.safeParse(rawDatContent);
  if (!parsedDat.success) return invalidCustomMapError(path, isDirectory);
  const datContent = parsedDat.data;

  const iconURI = await icon?.encodeURI('image/png');

  const gamemodeMap = [
    'survival',
    'creative',
    'adventure',
    'spectator',
  ] as const;

  const difficultyMap = ['peaceful', 'easy', 'normal', 'hard'] as const;

  return {
    kind: 'map',
    path: path.path,
    levelName: datContent.Data.LevelName,
    versionName: datContent.Data.Version.Name,
    icon: iconURI,
    isFile: !isDirectory,
    lastPlayed: datContent.Data.LastPlayed,
    gamemode: gamemodeMap[datContent.Data.GameType],
    hardcore: datContent.Data.hardcore,
    difficulty: difficultyMap[datContent.Data.Difficulty],
  };
}

/**
 * CustomMapのデータでワールドを上書きする
 * cwdPath: サーバーの実行パス e.g. servers/MyServer
 */
export async function importCustomMap(
  mapData: CustomMapData,
  cwdPath: Path,
  settings: WorldSettings
): Promise<
  Failable<{
    settings: WorldSettings;
    properties?: ServerProperties;
  }>
> {
  const importer = mapData.isFile ? importCustomMapZip : importCustomMapDir;
  const properties = await importer(
    new Path(mapData.path),
    cwdPath.child(LEVEL_NAME)
  );

  if (isError(properties)) return properties;

  // ワールドのディレクトリ構造をvanillaとして扱う
  settings.directoryType = 'vanilla';

  // サーバーのバージョンを導入したワールドが最後に遊ばれたバージョンに合わせる
  // (一致するバージョンが見つからない場合は元の設定のまま)
  const version = await resolveCustomMapVersion(mapData.versionName);
  if (version) settings.version = version;

  return {
    settings,
    properties,
  };
}

/**
 * level.dat に記録されたバージョン名から，サーバーとして起動するバニラのバージョンを取得する
 *
 * キャッシュしたバージョン一覧に見つからない場合は，最新のバージョン一覧を取得して再度探す
 * @param versionName level.dat の Data.Version.Name の値 (e.g. 1.21.4)
 * @returns 一致するバージョン(見つからない場合は undefined)
 */
async function resolveCustomMapVersion(
  versionName: string
): Promise<VanillaVersion | undefined> {
  for (const useCache of [true, false]) {
    const versions = await versionContainer.listVersions('vanilla', useCache);
    if (isError(versions)) {
      ignoreError(
        versions,
        'バージョン一覧を取得できない場合は，次の取得方法で探す'
      );
      continue;
    }
    const found = findVanillaVersion(versionName, versions);
    if (found) return found;
  }
  return undefined;
}

/**
 * バージョン一覧から，バージョン名に一致するバニラのバージョンを探す
 * @param versionName level.dat の Data.Version.Name の値 (e.g. 1.21.4)
 * @param versions バニラのバージョン一覧
 * @returns 一致するバージョン(見つからない場合は undefined)
 */
function findVanillaVersion(
  versionName: string,
  versions: AllVanillaVersion
): VanillaVersion | undefined {
  const found = versions.find((v) => v.id === versionName);
  return found
    ? { type: 'vanilla', id: found.id, release: found.release }
    : undefined;
}

/** CustomMapのデータでワールドを上書きする */
async function importCustomMapDir(
  sourcePath: Path,
  worldPath: Path
): Promise<Failable<ServerProperties | undefined>> {
  const [copied] = await Promise.all([
    // ディレクトリをコピー
    sourcePath.copyTo(worldPath),
    // シングルプレイで使用していたmod/plugin/datapackをキャッシュに追加
    cacheLocalContents(modFiles, sourcePath.parent(2).child('mods')),
    cacheLocalContents(pluginFiles, sourcePath.parent(2).child('plugins')),
    cacheLocalContents(datapackFiles, sourcePath.child('datapacks')),
  ]);
  if (isError(copied)) return copied;

  if (!(await sourcePath.child(SERVER_PROPERTIES_PATH).exists())) return;

  // ワールドデータ内部にserver.propertiesが存在する場合
  const props = await serverPropertiesFile.load(sourcePath);
  return isError(props)
    ? ignoreError(
        props,
        '読めない server.properties は使わずにワールドを取り込む'
      )
    : props;
}

/**
 * ローカルで使われていたであろうMOD・Plugin・Datapackの一覧をキャッシュにコピーする
 *
 * キャッシュへの追加は取り込みを補助するもののため，失敗してもワールドの取り込みは続ける（失敗はログに残す）
 *
 * @param files 追加するコンテンツの種類
 * @param dir コンテンツが置かれているディレクトリ
 */
async function cacheLocalContents<T extends Record<string, unknown>>(
  files: ServerAdditionalFiles<T>,
  dir: Path
): Promise<void> {
  const paths = await dir.iter();
  if (isError(paths)) {
    ignoreError(
      paths,
      'シングルプレイで使っていない種類のコンテンツはフォルダが無い'
    );
    return;
  }

  const loaded = await asyncMap(paths, async (path) => files.loadNew(path));
  const cached = await asyncMap(loaded.filter(isValid), async (data) =>
    files.appendCache(data)
  );
  for (const error of [...loaded, ...cached].filter(isError)) {
    sourceLoggers().world.customMap({ dir: dir.path }).warn(error);
  }
}

/** CustomMapのデータでワールドを上書きする */
async function importCustomMapZip(
  zipPath: Path,
  worldPath: Path
): Promise<Failable<ServerProperties | undefined>> {
  const zip = new ZipFile(zipPath);

  // zip内のlevel.datを探し、なかった/複数あった場合はエラー
  const datFile = await findLevelDatInZip(zip);
  if (isError(datFile)) return datFile;
  const innerPath = datFile[0];

  // 前回の一時ディレクトリが残っていれば削除する
  const cleaned = await unzipPath.remove();
  if (isError(cleaned)) {
    ignoreError(cleaned, '一時ディレクトリの削除の失敗はユーザーに影響しない');
  }

  // zipを一時パスに展開
  const extracted = await zip.extract(unzipPath);

  // zipの展開失敗したらエラー
  if (isError(extracted)) return extracted;

  // 展開したパス直下にserver.propertiesがあった場合読み込んでおく
  let props: ServerProperties | undefined = undefined;
  const serverPropertiesPath = unzipPath.child(SERVER_PROPERTIES_PATH);

  if (await serverPropertiesPath.exists()) {
    const newProps = await serverPropertiesFile.load(unzipPath);
    props = isValid(newProps)
      ? newProps
      : ignoreError(
          newProps,
          '読めない server.properties は使わずにワールドを取り込む'
        );
  }
  // ワールドデータ内部にserver.propertiesが存在する場合

  // ワールドデータを移動
  const moveWorld = await unzipPath.child(innerPath).parent().moveTo(worldPath);
  if (isError(moveWorld)) return moveWorld;

  // ワールド以外のデータ(readmeとか?)も可能であれば移動
  if (await unzipPath.exists()) {
    const targetPath = worldPath.parent().child(zipPath.stemname());
    if (!(await targetPath.exists())) {
      const moved = await unzipPath.moveTo(targetPath);
      if (isError(moved)) {
        ignoreError(
          moved,
          'ワールド以外のデータは，移動できなくても取り込みに影響しない'
        );
      }
    }
  }

  // 一時ディレクトリを削除
  const removed = await unzipPath.remove();
  if (isError(removed)) {
    ignoreError(
      removed,
      '一時ディレクトリの削除の失敗はユーザーに影響しない（次回の取り込み時にも削除する）'
    );
  }

  return props;
}
