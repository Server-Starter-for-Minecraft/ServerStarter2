import { computed } from 'vue';
import { useQuasar } from 'quasar';
import type { SystemUserSetting } from 'app/src-electron/schema/system';
import { useSystemStore } from 'src/stores/SystemStore';
import { getThemeColors } from 'src/color';

/**
 * 色覚サポートを使うか
 *
 * 設定の読み込み前はストアにユーザー設定が無いため，使わないものとする
 */
export function useVisionSupport() {
  const sysStore = useSystemStore();
  return computed(() => {
    // 読み込み前のシステム設定は空のオブジェクト（unloadedSystemSettings）のため，型に反して user が無い
    const settings: { user?: SystemUserSetting } = sysStore.systemSettings;
    return settings.user?.visionSupport ?? false;
  });
}

/**
 * 表示中のテーマの色を返す（コンポーネントの setup の中で使う）
 *
 * ダークモード・色覚サポートの切り替えに合わせて値が変わるため，描画に使うと切り替えたときに描き直される
 * （`getCssVar` で読んだ色は，切り替えても描き直されない）
 */
export function useThemeColors() {
  const $q = useQuasar();
  const visionSupport = useVisionSupport();
  return computed(() => getThemeColors($q.dark.isActive, visionSupport.value));
}
