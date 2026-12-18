/**
 * テーマごとの色
 *
 * アプリの色はここでだけ定義する。すべての色を Quasar の CSS の変数（`--q-<キー名>`）に設定する（`setColor`）ため，
 * CSS では `var(--q-<キー名>)` で，コンポーネントの `color` の指定では `primary` などの名前で参照する
 */
export type ColorSetting = {
  primary: string;
  secondary: string;
  accent: string;
  positive: string;
  negative: string;
  info: string;
  warning: string;
  /**
   * 画面の背景色
   *
   * 画面の上に重ねる小さな要素（起動中のワールドの印など）の背景にも使うため，
   * その上に描く primary・warning のアイコンと見分けられる色にする（`colors.test.ts`）
   */
  background: string;
  /**
   * ダークモードでの部品（ダイアログ・ツールチップなど）の背景色
   *
   * Quasar の部品がダークモードで使う色（`--q-dark`）。ライトモードでは使われない
   */
  dark: string;
};

export type ColorThemes =
  'light' | 'dark' | 'light-diversity' | 'dark-diversity';

type ColorSettings = {
  [key in ColorThemes]: ColorSetting;
};

/** テーマによらない色 */
const common = {
  secondary: '#26A69A',
  accent: '#9C27B0',
  positive: '#21BA45',
  negative: '#FF3434',
  info: '#31CCEC',
  dark: '#1D1D1D',
};

/** ライトモードの色（色覚サポートの有無によらないもの） */
const light = {
  ...common,
  // ダークモードの黄色（#F2C037）は明るい背景では見えにくいため，色合いを保って暗くした色
  // （背景とのコントラスト比が 3 を超える範囲で最も明るいもの）
  warning: '#B98A0C',
  background: '#FAFAFA',
};

/** ダークモードの色（色覚サポートの有無によらないもの） */
const dark = {
  ...common,
  warning: '#F2C037',
  background: '#262626',
};

export const colors: ColorSettings = {
  light: {
    ...light,
    // ロゴの緑（#1EB000）は明るい背景では見えにくいため，色合いを保って暗くした色
    // （背景とのコントラスト比が 3 を超える範囲で最も明るいもの）
    primary: '#1DA800',
  },
  dark: {
    ...dark,
    primary: '#7FFF00',
  },
  'light-diversity': {
    ...light,
    primary: '#0032D4',
  },
  'dark-diversity': {
    ...dark,
    primary: '#1E8FFF',
  },
};
