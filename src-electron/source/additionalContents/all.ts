import {
  ErrorMessage,
  Failable,
  WithError,
} from 'app/src-electron/schema/error';
import { AllFileData, ContentFile } from 'app/src-electron/schema/filedata';
import {
  WorldAdditional,
  WorldAdditionalEdited,
  WorldContents,
  WorldID,
} from 'app/src-electron/schema/world';
import { Path } from 'app/src-electron/util/binary/path';
import { isError } from 'app/src-electron/util/error/error';
import { withError } from 'app/src-electron/util/error/witherror';
import { ServerAdditionalFiles } from './base';
import { datapackFiles } from './datapack/datapack';
import { modFiles } from './mod/mod';
import { pluginFiles } from './plugin/plugin';

/** コンテンツの種類ごとの処理 */
const FILES_OF_TYPE = {
  datapacks: datapackFiles,
  plugins: pluginFiles,
  mods: modFiles,
} as const satisfies Record<keyof WorldAdditional, unknown>;

export const serverAllAdditionalFiles = {
  async load(cwdPath: Path, id: WorldID): Promise<WithError<WorldContents>> {
    const [_datapacks, _plugins, _mods] = await Promise.all([
      datapackFiles.load(cwdPath, id),
      pluginFiles.load(cwdPath, id),
      modFiles.load(cwdPath, id),
    ]);
    const errors = _datapacks.errors.concat(_plugins.errors, _mods.errors);

    return withError(
      {
        additional: {
          datapacks: _datapacks.value.contents,
          plugins: _plugins.value.contents,
          mods: _mods.value.contents,
        },
        failed: {
          datapacks: _datapacks.value.failed,
          plugins: _plugins.value.failed,
          mods: _mods.value.failed,
        },
      },
      errors
    );
  },

  /**
   * 読み込みに失敗したコンテンツを，ワールドの保存先から削除する
   *
   * @param cwdPath ワールド（サーバー）のフォルダ
   * @param type コンテンツの種類
   * @param file 削除するコンテンツ
   */
  async removeFailed(
    cwdPath: Path,
    type: keyof WorldAdditional,
    file: ContentFile
  ): Promise<Failable<void>> {
    return FILES_OF_TYPE[type].removeFailed(cwdPath, file);
  },

  async save(
    cwdPath: Path,
    value: WorldAdditionalEdited
  ): Promise<WithError<void>> {
    const errors: ErrorMessage[] = [];

    async function saveEach<T extends Record<string, unknown>>(
      files: ServerAdditionalFiles<T>,
      values: AllFileData<T>[] | ErrorMessage
    ): Promise<void> {
      // 読み込めなかった種類のファイルは保存しない（読み込みのエラーは呼び出し元へ返す）
      if (isError(values)) {
        errors.push(values);
        return;
      }
      const result = await files.save(cwdPath, values);
      errors.push(...result.errors);
      if (isError(result.value)) errors.push(result.value);
    }
    await Promise.all([
      saveEach(datapackFiles, value.datapacks),
      saveEach(pluginFiles, value.plugins),
      saveEach(modFiles, value.mods),
    ]);

    return withError(undefined, errors);
  },
};
