<script setup lang="ts">
import { watchEffect } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useQuasar } from 'quasar';
import { showUnexpectedError } from 'src/error/error';
import { checkError, setOpenDialogFunc } from 'src/error/error';
import { deepcopy } from 'app/src-public/scripts/deepcopy';
import { runDetached } from 'app/src-public/scripts/promise/runDetached';
import { $T, setI18nFunc, tError } from './i18n/utils/tFunc';
import { useConsoleStore } from './stores/ConsoleStore';
import {
  initSystemSettings,
  setSysSettingsSubscriber,
  useSystemStore,
} from './stores/SystemStore';
import {
  registerJoinedPlayersToWorld,
  setWorldSubscriber,
} from './stores/WorldStore';
import { useMainStore } from 'src/stores/MainStore';
import { useProgressStore } from 'src/stores/ProgressStore';
import { useWorldRequestStore } from 'src/stores/WorldRequestStore';
import { setColor } from './color';
import { UpdateNotifyProp } from './components/App/UpdateNotify/iUpdateNotifyDialog';
import { setShutdownHandler } from './components/SystemSettings/General/AutoShutdown/AutoShutdown';
import { useVisionSupport } from './components/util/themeColors';
import UpdateNotifyDialog from './components/App/UpdateNotify/UpdateNotifyDialog.vue';
import ErrorDialogView from './components/Error/ErrorDialogView.vue';

const sysStore = useSystemStore();
const mainStore = useMainStore();
const consoleStore = useConsoleStore();
const progressStore = useProgressStore();
const worldRequestStore = useWorldRequestStore();

// routerを定義
const router = useRouter();
// 言語設定を定義
const $t = useI18n();
const { t, te } = useI18n();
setI18nFunc(t, te);

// 仮のテーマを適用する
const $q = useQuasar();
$q.dark.set('auto');

// テーマの色を設定し，ダークモード・色覚サポートの切り替えに合わせて設定し直す
// （設定の読み込み前は，色覚サポートなしとして設定する）
const visionSupport = useVisionSupport();
watchEffect(() => {
  setColor($q.dark.isActive, visionSupport.value);
});

// サーバー起動時に画面遷移
window.API.onStartServer((_event, worldID, notification) => {
  consoleStore.setConsole(worldID, '', false);
  mainStore.setWorldIP(worldID, notification.ngrokURL);
});
// サーバー終了時に画面遷移
window.API.onFinishServer((_event, worldID) => {
  consoleStore.initProgress(worldID, $T('console.shutdownServer'));
});
// サーバーに送信されたコンソールの処理
window.API.onAddConsole((_event, worldID, chunk, isError) => {
  consoleStore.setConsole(worldID, chunk, isError);
});
// サーバーに参加中のプレイヤーが変化した際の処理
window.API.onUpdateOnlinePlayers((_event, worldID, players) => {
  const joined = consoleStore.setOnlinePlayers(worldID, players);
  // 参加したプレイヤーが未登録の場合はプレイヤー一覧(ホワイトリスト)に登録する
  runDetached(
    registerJoinedPlayersToWorld(worldID, joined),
    showUnexpectedError
  );
});
// 外部リソースが配布元の最新の内容に更新された際に，表示中の内容を差し替える
window.API.onUpdateOuterResources((_event, resources) => {
  sysStore.outerResources = resources;
});
// アップデートを実行するときに確認のダイアログを表示する
window.API.onNotifySystemUpdate((_event, os, newVer) => {
  $q.dialog({
    component: UpdateNotifyDialog,
    componentProps: {
      os: os,
      newVer: newVer,
    } satisfies UpdateNotifyProp,
  }).onOk(() => {
    window.API.sendOpenBrowser(
      'https://server-starter-for-minecraft.github.io'
    );
  });
});

// Eulaの同意処理
// （同意を求める画面は、該当するワールドを表示している間だけ表示する）
window.API.handleAgreeEula(async (_: Electron.IpcRendererEvent, worldID, url) =>
  worldRequestStore.request(worldID, 'eula', { url })
);
// バックエンドで発生したエラー（API の戻り値以外で伝えられるもの）を表示
// （info レベルのもの（追加コンテンツのキャッシュの失敗など）は動作に影響しないため表示しない）
window.API.onError((_event, error) => {
  if (error.level === 'info') return;
  checkError(error, undefined, (e) => tError(e));
});
// Progressがバックエンドからやってきたときの処理
window.API.onProgress((_event, worldID, progress) => {
  progressStore.setProgress(worldID, progress);
});
// エラーが発生した際にDialogを表示
setOpenDialogFunc((args) => {
  $q.dialog({
    component: ErrorDialogView,
    componentProps: args,
  });
});

// Windowの起動時処理
runDetached(firstProcess(), showUnexpectedError);
setSubscribe();
setShutdownHandler();

/**
 * ユーザー設定を反映する
 */
async function setUserSettings() {
  // 言語設定
  $t.locale.value = sysStore.systemSettings.user.language;

  // ダークモード
  const isAuto = sysStore.systemSettings.user.theme === 'auto';
  const isDark = sysStore.systemSettings.user.theme === 'dark';
  $q.dark.set(isAuto ? 'auto' : isDark);
}

/**
 * システム設定を読み込んだ後、起動時処理を行う
 */
async function firstProcess() {
  // systemSettingsの読み込み
  initSystemSettings(deepcopy(await window.API.invokeGetSystemSettings()));

  // UserSettingsの読み込み
  await setUserSettings();

  // 起動時処理の開始
  runDetached(router.replace('/init'), showUnexpectedError);
}

/**
 * 変数の変更に合わせて処理を入れるためのSubscriberを定義する
 */
function setSubscribe() {
  setWorldSubscriber();

  setSysSettingsSubscriber();
}

// App.vueでの初期化処理がすべて終わったことを通知
window.API.sendReadyWindow();
</script>

<template>
  <router-view />
</template>
