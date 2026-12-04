<script setup lang="ts">
import { ref } from 'vue';
import { showUnexpectedError } from 'src/error/error';
import { runDetached } from 'app/src-public/scripts/promise/runDetached';
import { useConsoleStore } from 'src/stores/ConsoleStore';
import { useMainStore } from 'src/stores/MainStore';
import SsTooltip from '../util/base/ssTooltip.vue';

const mainStore = useMainStore();
const consoleStore = useConsoleStore();

const copied = ref(false);

const statusColor = {
  Stop: 'negative',
  Ready: 'grey',
  Running: 'primary',
  CheckLog: 'grey',
};

function copyIP() {
  runDetached(
    navigator.clipboard.writeText(mainStore.worldIP).then(() => {
      copied.value = true;
      setTimeout(() => {
        copied.value = false;
      }, 10000);
    }),
    showUnexpectedError
  );
}
</script>

<template>
  <div class="flex items-center full-width q-py-sm q-px-md">
    <template v-if="$router.currentRoute.value.path.slice(0, 7) !== '/system'">
      <div class="title text-omit q-pr-md" role="heading" aria-level="1">
        {{
          mainStore.allWorlds.readonlyWorlds[mainStore.selectedWorldID]?.world
            .name
        }}
        <SsTooltip
          :name="
            mainStore.allWorlds.readonlyWorlds[mainStore.selectedWorldID]?.world
              .name ?? ''
          "
          anchor="bottom start"
          self="center start"
        />
      </div>
      <div
        :class="`text-${
          statusColor[consoleStore.status(mainStore.selectedWorldID)]
        }`"
        class="q-mr-md"
      >
        {{
          $t(
            `console.status.${
              consoleStore.status(mainStore.selectedWorldID) ?? 'Stop'
            }`
          )
        }}
      </div>
    </template>
    <span v-else class="title q-pr-md">{{ $t('systemsetting.title') }}</span>
    <q-space />
    <div class="row q-gutter-sm items-center">
      <div class="force-oneline">
        <span class="user-select">IP : {{ mainStore.worldIP }}</span>
      </div>
      <q-btn
        dense
        flat
        size=".6rem"
        :icon="copied ? 'done' : 'content_copy'"
        :color="copied ? 'primary' : ''"
        @click="copyIP"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.title {
  font-size: 1.5rem;
}

.force-oneline {
  white-space: nowrap;
}

.user-select {
  user-select: text;
}
</style>
