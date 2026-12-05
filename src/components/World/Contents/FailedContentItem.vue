<script setup lang="ts">
import { computed } from 'vue';
import { FailedFileData } from 'app/src-electron/schema/filedata';
import { $T, tError } from 'src/i18n/utils/tFunc';
import { useConsoleStore } from 'src/stores/ConsoleStore';
import { useMainStore } from 'src/stores/MainStore';
import { ContentType, useContentActions } from './contentActions';
import { toDisplayText } from './contentFilter';

interface Prop {
  /** 追加コンテンツの種類 */
  contentType: ContentType;
  /** 読み込みに失敗した追加コンテンツ */
  content: FailedFileData;
}
const prop = defineProps<Prop>();

const mainStore = useMainStore();
const consoleStore = useConsoleStore();
const { deleteFailedContent, reloading } = useContentActions();
/** 起動中のサーバーが使っているファイルは削除できないため，停止中のみ削除できる */
const canDelete = computed(
  () =>
    !reloading.value &&
    consoleStore.status(mainStore.selectedWorldID) === 'Stop'
);

const name = computed(() => toDisplayText(prop.content.name));
/** 拡張子（フォルダの場合はフォルダであることを示す） */
const fileLabel = computed(() =>
  prop.content.isFile ? prop.content.ext : $T('additionalContents.folder')
);
/** 読み込みに失敗した理由（エラーの通知は出さず、一覧の中に表示する） */
const reason = computed(() => tError(prop.content.error));
</script>

<template>
  <!-- 読み込めなかったコンテンツも一覧に並べ、どのコンテンツで何が起きたかを表示する（#325） -->
  <q-item dense class="q-px-sm q-py-sm">
    <q-item-section avatar>
      <q-icon name="warning" color="negative" />
    </q-item-section>
    <q-item-section>
      <q-item-label class="content-name">
        {{ name }}
        <span class="text-caption q-ml-xs" style="opacity: 0.5">
          {{ fileLabel }}
        </span>
      </q-item-label>
      <q-item-label caption class="text-negative">
        {{ $t('additionalContents.failedLoading') }}
        <template v-if="reason">: {{ reason.title }}</template>
      </q-item-label>
      <q-item-label v-if="reason?.desc" caption class="content-desc">
        {{ reason.desc }}
      </q-item-label>
    </q-item-section>

    <!-- 読み込めないコンテンツは保存では削除されないため，保存先から直接削除する -->
    <q-item-section side>
      <q-btn
        dense
        flat
        no-caps
        color="negative"
        icon="close"
        :disable="!canDelete"
        :label="$t('general.delete')"
        @click="deleteFailedContent(contentType, content)"
      />
    </q-item-section>
  </q-item>
</template>

<style scoped lang="scss">
.content-name {
  font-size: 1rem;
  word-break: break-all;
}

.content-desc {
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
