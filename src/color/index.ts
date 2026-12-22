import { setCssVar } from 'quasar';
import { keys } from 'app/src-public/scripts/obj/obj';
import { colors, ColorSetting, ColorThemes } from './colors';

/**
 * 表示の設定に対応するテーマを返す
 *
 * @param isDark ダークモードか
 * @param isDiversity 色覚サポートを使うか
 */
function getTheme(isDark: boolean, isDiversity: boolean): ColorThemes {
  const lightMode = isDark ? 'dark' : 'light';
  const diversityMode = isDiversity ? '-diversity' : '';
  return `${lightMode}${diversityMode}`;
}

/**
 * 表示の設定に対応するテーマの色を返す
 *
 * 画面の色を CSS の変数（`getCssVar`）から読むと，テーマを変えても描き直されないため，
 * テーマの変化に合わせて描き直す箇所では，表示の設定からこの関数で色を求める
 *
 * @param isDark ダークモードか
 * @param isDiversity 色覚サポートを使うか
 */
export function getThemeColors(
  isDark: boolean,
  isDiversity: boolean
): ColorSetting {
  return colors[getTheme(isDark, isDiversity)];
}

/**
 * テーマの色を Quasar の CSS の変数（`--q-primary` など）に設定する
 *
 * @param isDark ダークモードか
 * @param isDiversity 色覚サポートを使うか
 */
export function setColor(isDark: boolean, isDiversity: boolean) {
  setCss(getTheme(isDark, isDiversity));
}

function setCss(theme: ColorThemes) {
  keys(colors[theme]).forEach((k) => setCssVar(k, colors[theme][k]));
  // Quasar はダークモードの画面の背景に --q-dark-page を使うため，画面の背景色に揃える
  setCssVar('dark-page', colors[theme].background);
}
