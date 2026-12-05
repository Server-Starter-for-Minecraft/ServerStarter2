/**
 * テーマごとの色
 *
 * すべての色を Quasar の CSS の変数（`--q-<キー名>`）にも設定する（`setColor`）
 */
export type ColorSetting = {
  primary: string;
  /**
   * 起動中のワールドの印（ワールド一覧のアイコンの右上）の背景色
   *
   * 印には primary の色でアイコンを描くため，primary と見分けやすい色にする
   */
  runningBadgeBackground: string;
};

export type ColorThemes =
  'light' | 'dark' | 'light-diversity' | 'dark-diversity';

type ColorSettings = {
  [key in ColorThemes]: ColorSetting;
};

export const colors: ColorSettings = {
  light: {
    primary: '#1EB000',
    runningBadgeBackground: '#262626',
  },
  dark: {
    primary: '#7FFF00',
    runningBadgeBackground: '#262626',
  },
  'light-diversity': {
    primary: '#0032D4',
    // 濃い青の primary は暗い背景では見えにくいため，明るい背景にする（#164）
    runningBadgeBackground: '#FFFFFF',
  },
  'dark-diversity': {
    primary: '#1E8FFF',
    runningBadgeBackground: '#262626',
  },
};
