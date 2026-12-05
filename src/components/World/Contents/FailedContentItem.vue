<script setup lang="ts">
import { computed } from 'vue';
import { FailedFileData } from 'app/src-electron/schema/filedata';
import { $T, tError } from 'src/i18n/utils/tFunc';
import { toDisplayText } from './contentFilter';

interface Prop {
  /** 読み込みに失敗した追加コンテンツ */
  content: FailedFileData;
}
const prop = defineProps<Prop>();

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
