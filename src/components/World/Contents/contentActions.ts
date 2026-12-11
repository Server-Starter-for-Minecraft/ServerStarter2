import { ref } from 'vue';
import { useQuasar } from 'quasar';
import { checkError, ignoreError, showUnexpectedError } from 'src/error/error';
import { getCacheContents } from 'src/init';
import { isError } from 'app/src-public/scripts/error';
import { keys } from 'app/src-public/scripts/obj/obj';
import { runDetached } from 'app/src-public/scripts/promise/runDetached';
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
import { findSameContents, removeContent, replaceContent } from './contentList';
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
 * ワールドのデータ（保存で導入・削除を反映する一覧）には含まれないため、別に持つ。
 * 削除は保存を待たずに直接行い（deleteFailedContent）、同名のコンテンツの導入で上書きできる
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
   * 同じ名前（と拡張子）のコンテンツがワールドにある場合（読み込みに失敗したものを含む）は，
   * 保存すると置き換わるため，確認のダイアログを表示してから導入する
   *
   * @param type 追加コンテンツの種類
   * @param content 導入する追加コンテンツ
   * @param onAdded 導入した後に行う処理（キャッシュの一覧への登録など）
   */
  function addContent(
    type: ContentType,
    content: AllFileData<Content>,
    onAdded?: () => void
  ) {
    const list = installed(type);
    if (list === undefined) return;
    const failedList = failed(type);
    const sames = findSameContents(content, list, failedList);

    function __add() {
      // 同名のものは一覧から外し，新しいものに置き換える（保存で保存先のファイルが上書きされる）
      replaceContent(list ?? [], failedList, content);
      onAdded?.();
    }

    const same = sames.installed ?? sames.failed;
    if (same === undefined) {
      __add();
      return;
    }
    $q.dialog({
      component: DangerDialog,
      componentProps: {
        dialogTitle: $T('additionalContents.overwriteDialog.title', { type }),
        dialogDesc: $T('additionalContents.overwriteDialog.desc', {
          type,
          name: same.name,
        }),
        okBtnTxt: $T('additionalContents.overwriteDialog.okbtn'),
      } satisfies dangerDialogProp,
    }).onOk(() => __add());
  }

  /**
   * 読み込みに失敗した追加コンテンツを，表示中のワールドの保存先から削除する
   *
   * 読み込みに失敗したコンテンツはワールドのデータに含まれず保存では削除されないため，
   * 確認のダイアログを表示した後，保存を待たずに削除する
   *
   * @param type 追加コンテンツの種類
   * @param content 削除する追加コンテンツ
   */
  function deleteFailedContent(type: ContentType, content: FailedFileData) {
    const world = mainStore.world;
    if (world === undefined) return;
    $q.dialog({
      component: DangerDialog,
      componentProps: {
        dialogTitle: $T('additionalContents.failedDeleteDialog.title', {
          type,
        }),
        dialogDesc: $T('additionalContents.failedDeleteDialog.desc', {
          type,
          name: content.name,
        }),
        okBtnTxt: $T('additionalContents.failedDeleteDialog.okbtn'),
      } satisfies dangerDialogProp,
    }).onOk(() => runDetached(__delete(), showUnexpectedError));

    async function __delete() {
      if (world === undefined) return;
      const res = await window.API.invokeDeleteFailedWorldContent(
        world.id,
        `${type}s`,
        { name: content.name, ext: content.ext, isFile: content.isFile }
      );
      checkError(
        res,
        () => removeFailedFromView(world.id, type, content),
        (e) => tError(e)
      );
      // 削除の前に外部で直された・削除された場合などに備え，画面を保存先の状態に合わせる
      if (isError(res)) {
        ignoreError(res, 'エラーは上で表示した');
        await reloadContents();
      }
    }
  }

  /**
   * 読み込みに失敗した追加コンテンツを，画面の一覧から外す
   *
   * 削除の処理の間に表示するワールドが切り替わった場合は，切り替え先の一覧から誤って外さないよう何もしない
   *
   * @param world 外す追加コンテンツのワールド
   * @param type 追加コンテンツの種類
   * @param content 外す追加コンテンツ
   */
  function removeFailedFromView(
    world: WorldID,
    type: ContentType,
    content: FailedFileData
  ) {
    const loaded = failedContents.value;
    if (loaded === undefined || loaded.world !== world) return;
    removeContent(loaded.failed[`${type}s`], content);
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

  return {
    addContent,
    deleteContent,
    deleteFailedContent,
    reloadContents,
    reloading,
    failed,
  };
}
