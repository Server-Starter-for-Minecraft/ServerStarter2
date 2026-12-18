import { computed } from 'vue';
import { useQuasar } from 'quasar';
import { useSystemStore } from 'src/stores/SystemStore';
import { getThemeColors } from 'src/color';

/**
 * 表示中のテーマの色を返す（コンポーネントの setup の中で使う）
 *
 * ダークモード・色覚サポートの切り替えに合わせて値が変わるため，描画に使うと切り替えたときに描き直される
 * （`getCssVar` で読んだ色は，切り替えても描き直されない）
 */
export function useThemeColors() {
  const $q = useQuasar();
  const sysStore = useSystemStore();
  return computed(() =>
    getThemeColors($q.dark.isActive, sysStore.systemSettings.user.visionSupport)
  );
}
