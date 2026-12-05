import { ref } from 'vue';
import { useQuasar } from 'quasar';
import { checkError } from 'src/error/error';
import { getCacheContents } from 'src/init';
import { keys } from 'app/src-public/scripts/obj/obj';
import {
  AllFileData,
  DatapackData,
  FailedFileData,
  ModData,
  PluginData,
} from 'app/src-electron/schema/filedata';
import { WorldFailedAdditional, WorldID } from 'app/src-electron/schema/world';
import { $T, tError } from 'src/i18n/utils/tFunc';
import { useConsoleStore } from 'src/stores/ConsoleStore';
import { useMainStore } from 'src/stores/MainStore';
import { useContentsStore } from 'src/stores/WorldTabs/ContentsStore';
import { dangerDialogProp } from 'src/components/util/danger/iDangerDialog';
import DangerDialog from 'src/components/util/danger/DangerDialog.vue';
import { removeContent } from './contentList';
import { mergeReloadedContents } from './contentReload';

type Content = DatapackData | ModData | PluginData;
export type ContentType = 'datapack' | 'plugin' | 'mod';

/**
 * 追加コンテンツを保存先から読み込み直している最中か
 *
 * 読み込み中に導入・削除すると、読み込み結果で操作が上書きされるおそれがあるため、
 * 読み込み中は各画面で導入・削除の操作を受け付けない
 */
const reloading = ref(false);
/** 読み込み中に表示するワールドが切り替わり、読み込みが終わった後に再度読み込む必要があるか */
let reloadRequested = false;
/**
 * 最後に読み込んだワールドの、読み込みに失敗した追加コンテンツ
 *
 * 導入・削除の対象にはならず、保存もしないため、ワールドのデータとは別に持つ
 */
const failedContents = ref<{ world: WorldID; failed: WorldFailedAdditional }>();

/**
 * 追加コンテンツの導入・削除・再読み込みの操作
 *
 * カード表示とリスト表示のどちらからも同じ操作を行えるよう、操作をまとめて提供する
 */
export function useContentActions() {
  const $q = useQuasar();
  const mainStore = useMainStore();
  const contentsStore = useContentsStore();
  const consoleStore = useConsoleStore();

  /** 表示中のワールドに導入されている追加コンテンツの一覧 */
  const installed = (type: ContentType): AllFileData<Content>[] | undefined =>
    mainStore.world?.additional[`${type}s`];

  /**
   * 追加コンテンツを表示中のワールドに導入する
   *
   * @param type 追加コンテンツの種類
   * @param content 導入する追加コンテンツ
   */
  function addContent(type: ContentType, content: AllFileData<Content>) {
    installed(type)?.push(content);
  }

  /**
   * 追加コンテンツを表示中のワールドから削除する
   *
   * 起動履歴のあるワールドから削除するとワールドデータが破損する恐れがあるため、
   * ワールドの起動前に登録された追加コンテンツの場合は確認のダイアログを表示する
   *
   * @param type 追加コンテンツの種類
   * @param content 削除する追加コンテンツ
   */
  function deleteContent(type: ContentType, content: AllFileData<Content>) {
    function __delete() {
      const list = installed(type);
      if (list !== undefined) removeContent(list, content);
    }

    // 起動前に登録された追加コンテンツに対して警告を出さない
    if (contentsStore.isNewContents(content)) {
      __delete();
      return;
    }
    $q.dialog({
      component: DangerDialog,
      componentProps: {
        dialogTitle: $T('additionalContents.deleteDialog.title', { type }),
        dialogDesc: $T('additionalContents.deleteDialog.desc', { type }),
        okBtnTxt: $T('additionalContents.deleteDialog.okbtn'),
      } satisfies dangerDialogProp,
    }).onOk(() => __delete());
  }

  /**
   * 表示中のワールドの追加コンテンツと、導入履歴のある追加コンテンツを保存先から読み込み直す
   *
   * ServerStarter2を介さずに保存先のフォルダへ直接追加・削除した追加コンテンツを画面に反映する。
   * 変化があった場合のみワールドのデータを更新し、不要なワールドの保存処理を発生させない。
   */
  async function reloadContents() {
    const world = mainStore.world;
    if (world === undefined) return;
    // 読み込み中の場合は、読み込みが終わった後に表示中のワールドを読み込み直す
    if (reloading.value) {
      reloadRequested = true;
      return;
    }

    reloading.value = true;
    try {
      const res = await window.API.invokeGetWorldContents(world.id);
      checkError(
        res.value,
        (loaded) => {
          // 読み込み中に別のワールドへ切り替えた場合は反映しない
          const current = mainStore.world;
          if (current?.id !== world.id) return;

          failedContents.value = { world: world.id, failed: loaded.failed };

          for (const key of keys(loaded.additional)) {
            // 種類ごとの一覧は，同じ種類のコンテンツの一覧のまま中身を置き換える
            const currentContents: AllFileData<Content>[] =
              current.additional[key];
            const loadedContents: AllFileData<Content>[] =
              loaded.additional[key];
            const merged = mergeReloadedContents<AllFileData<Content>>(
              currentContents,
              loadedContents
            );
            if (!merged.changed) continue;
            currentContents.splice(
              0,
              currentContents.length,
              ...merged.contents
            );

            // 停止中は「ワールド起動前のデータ」にも反映し、保存先にあるコンテンツを導入済みとして扱う
            // （起動履歴があり得るコンテンツの削除時に警告を表示するため）
            // なお、この変更でもワールドの保存が要求されるが、上記の変更による保存とまとめて処理される
            const back = mainStore.worldBack;
            if (back && consoleStore.status(world.id) === 'Stop') {
              const backContents: AllFileData<Content>[] = back.additional[key];
              backContents.splice(0, backContents.length, ...loadedContents);
            }
          }
        },
        (e) => tError(e)
      );
      await getCacheContents();
    } finally {
      reloading.value = false;
    }
    if (reloadRequested) {
      reloadRequested = false;
      await reloadContents();
    }
  }

  /**
   * 表示中のワールドで読み込みに失敗した追加コンテンツの一覧
   *
   * @param type 追加コンテンツの種類
   */
  function failed(type: ContentType): FailedFileData[] {
    const loaded = failedContents.value;
    if (loaded === undefined || loaded.world !== mainStore.world?.id) return [];
    return loaded.failed[`${type}s`];
  }

  return { addContent, deleteContent, reloadContents, reloading, failed };
}
