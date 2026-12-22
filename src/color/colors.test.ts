import { describe, expect, test } from 'vitest';
import { keys } from 'app/src-public/scripts/obj/obj';
import { colors } from './colors';

/**
 * 色の相対輝度（WCAG 2）
 *
 * @param hex `#RRGGBB` 形式の色
 */
function relativeLuminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 2 つの色のコントラスト比（WCAG 2） */
function contrastRatio(a: string, b: string) {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort(
    (x, y) => y - x
  );
  return (light + 0.05) / (dark + 0.05);
}

describe('colors', () => {
  // 起動中のワールドの印は，画面の背景色の上に primary（起動中）や warning（回答待ち）の色でアイコンを描く。
  // 色覚サポート＋ライトモードでは見分けにくかった（#164）
  test.each(
    keys(colors).flatMap((theme) =>
      (['primary', 'warning'] as const).map((key) => [theme, key] as const)
    )
  )('%s のテーマでは，%s のアイコンが背景と見分けられる', (theme, key) => {
    const color = colors[theme];
    // WCAG で図形（アイコン）に求められるコントラスト比
    expect(contrastRatio(color[key], color.background)).toBeGreaterThan(3);
  });
});
