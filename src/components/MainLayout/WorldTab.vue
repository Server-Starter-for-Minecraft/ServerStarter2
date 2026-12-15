<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { showUnexpectedError } from 'src/error/error';
import { runDetached } from 'app/src-public/scripts/promise/runDetached';
import { Version } from 'app/src-electron/schema/version';
import { assets } from 'src/assets/assets';
import { $T } from 'src/i18n/utils/tFunc';
import { runServer, useConsoleStore } from 'src/stores/ConsoleStore';
import { useMainStore } from 'src/stores/MainStore';
import { useSystemStore } from 'src/stores/SystemStore';
import { useWorldRequestStore } from 'src/stores/WorldRequestStore';
import { WorldItem } from 'src/stores/WorldStore';
import { waitingRequestLabel } from 'src/components/Progress/worldRequestPrompt';
import { useThemeColors } from 'src/components/util/themeColors';
import SsTooltip from 'src/components/util/base/ssTooltip.vue';

interface Props {
  world_item: WorldItem;
}
const prop = defineProps<Props>();

const sysStore = useSystemStore();
const mainStore = useMainStore();
const consoleStore = useConsoleStore();
const worldRequestStore = useWorldRequestStore();

/** このワールドに対する、ユーザーの回答待ちの要求（EULAへの同意など） */
const pendingRequest = computed(() =>
  worldRequestStore.pending(prop.world_item.world.id)
);

const router = useRouter();

/** 表示中のテーマの色（テーマや色覚サポートを切り替えたときに描き直す） */
const themeColors = useThemeColors();

/**
 * ワールド一覧に表示するバージョン名
 *
 * バニラ以外はサーバー種別を併記する（例: `1.20.4 (Spigot)`）。バージョンが不明な場合は空文字
 */
function versionLabel(version: Version) {
  switch (version.type) {
    case 'unknown':
      return '';
    case 'vanilla':
      return version.id;
    default:
      return `${version.id} (${$T(`home.serverType.${version.type}`)})`;
  }
}
async function startServer(
  mStore: typeof mainStore,
  cStore: typeof consoleStore
) {
  // エラーを含むワールドの場合は実行しない
  if (mStore.errorWorlds.has(prop.world_item.world.id)) {
    return;
  }

  // Abbrは実行できない
  if (prop.world_item.type === 'abbr') {
    return;
  }

  // 選択されているワールドを更新
  selectWorldIdx();

  // Stop状態でない時にはサーバーを起動できないようにする
  if (cStore.status(prop.world_item.world.id) !== 'Stop') {
    return;
  }

  // サーバーの起動を開始
  await router.push('/console');
  runDetached(runServer(), showUnexpectedError);
}

const clicked = ref(false);
const itemHovered = ref(false);
const runBtnHovered = ref(false);

/**
 * ワールドを選択した際に行うワールド関連の初期化
 */
function selectWorldIdx() {
  mainStore.showWorld(prop.world_item.world);
  consoleStore.initTab(prop.world_item.world.id);
}

const tooltipText = () => {
  if (pendingRequest.value) {
    return `${prop.world_item.world.name}
${waitingRequestLabel(pendingRequest.value)}`;
  }
  switch (prop.world_item.type) {
    case 'abbr':
      return prop.world_item.world.name;
    case 'edited':
      return `${prop.world_item.world.name}
              ${versionLabel(prop.world_item.world.version)}`;
  }
};
</script>

<template>
  <q-item
    clickable
    :active="
      clicked =
        mainStore.selectedWorldID === world_item.world.id &&
        $route.path.slice(0, 7) !== '/system'
    "
    :focused="
      clicked =
        mainStore.selectedWorldID === world_item.world.id &&
        $route.path.slice(0, 7) !== '/system'
    "
    @click="selectWorldIdx"
    v-on:dblclick="() => startServer(mainStore, consoleStore)"
    :to="$route.path.slice(0, 7) === '/system' ? '/' : $route"
    @mouseover="itemHovered = true"
    @mouseleave="itemHovered = false"
    class="worldBlock"
    :style="{
      'border-left':
        mainStore.selectedWorldID === world_item.world.id &&
        $route.path.slice(0, 7) !== '/system'
          ? `.3rem solid ${themeColors.primary}`
          : '.3rem solid transparent',
      'max-width': `${sysStore.systemSettings.user.drawerWidth}px`,
    }"
  >
    <q-item-section
      avatar
      @mouseover="runBtnHovered = true"
      @mouseleave="runBtnHovered = false"
    >
      <q-avatar square size="4.5rem">
        <!-- 正常に読み込めた場合はワールドアイコンを表示 -->
        <q-img
          v-if="world_item.type === 'edited'"
          :src="world_item.world.avater_path ?? assets.png.unset"
          :alt="world_item.world.name"
          :ratio="1"
          style="image-rendering: pixelated"
        />
        <!-- 読込中 -->
        <q-spinner
          v-else-if="!mainStore.errorWorlds.has(world_item.world.id)"
          color="primary"
        />
        <!-- 読込失敗 -->
        <q-icon
          v-else
          name="warning"
          color="negative"
          size="3rem"
          style="border: 3px solid; padding: 10px"
        />

        <!-- 正常に読み込めた && 停止中 && ホバー中 の時にのみ実行ボタンを表示 -->
        <q-btn
          v-show="
            !mainStore.errorWorlds.has(world_item.world.id) &&
            consoleStore.status(world_item.world.id) === 'Stop' &&
            world_item.type === 'edited' &&
            runBtnHovered &&
            sysStore.systemSettings.user.drawerWidth > 200
          "
          @click="() => startServer(mainStore, consoleStore)"
          flat
          dense
          size="2rem"
          icon="play_arrow"
          text-color="white"
          class="absolute-center q-mini-drawer-hide bg-primary"
          style="opacity: 0.7"
        />
        <div
          v-show="consoleStore.status(world_item.world.id) !== 'Stop'"
          class="absolute-top-right badge"
        >
          <q-badge
            outline
            rounded
            :style="{
              'color': 'inherit',
              'background-color': themeColors.runningBadgeBackground,
              'aspect-ratio': 1,
            }"
          >
            <!-- EULAへの同意待ちなどの場合は、アイコンに印を表示して回答が必要なことを示す -->
            <q-icon
              v-if="pendingRequest"
              name="priority_high"
              color="warning"
              size="1.3rem"
            />
            <q-icon
              v-else-if="
                consoleStore.status(world_item.world.id) === 'CheckLog'
              "
              name="notes"
              size="1.3rem"
            />
            <q-icon
              v-else
              :name="
                assets.svg.systemLogo_filled(
                  themeColors.primary.replace('#', '%23')
                )
              "
              size="1.3rem"
            />
          </q-badge>
        </div>
      </q-avatar>
    </q-item-section>
    <q-item-section>
      <q-item-label class="worldName text-omit">{{
        world_item.world.name
      }}</q-item-label>
      <q-item-label v-if="world_item.type === 'edited'" class="versionName">
        {{ versionLabel(world_item.world.version) }}
      </q-item-label>
      <q-item-label
        v-if="world_item.type === 'edited' && world_item.world.last_date"
        class="date text-omit"
      >
        {{
          $t('mainLayout.customMapImporter.lastPlayed', {
            datetime: $d(world_item.world.last_date, 'dateTime'),
          })
        }}
      </q-item-label>
    </q-item-section>
    <SsTooltip :name="tooltipText()" anchor="center end" self="center start" />
  </q-item>
</template>

<style scoped lang="scss">
.worldBlock {
  height: 6.5rem;
}

.worldName {
  font-size: 2rem;
  font-weight: bold;
  margin: 0;
}

.versionName {
  font-size: 1rem;
  margin-bottom: 4px;
}

.date {
  font-size: 0.75rem;
  opacity: 0.6;
}

.badge {
  margin: -10px;
}
</style>
