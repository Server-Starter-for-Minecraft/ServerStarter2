import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, test } from 'vitest';
import { useVisionSupport } from './themeColors';

beforeEach(() => {
  setActivePinia(createPinia());
});

test('システム設定の読み込み前は，例外にならず色覚サポートなしとして扱う', () => {
  const visionSupport = useVisionSupport();

  expect(() => visionSupport.value).not.toThrow();
  expect(visionSupport.value).toBe(false);
});
