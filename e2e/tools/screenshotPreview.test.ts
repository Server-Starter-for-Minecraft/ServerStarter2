import { renderComment } from './screenshotPreview';

const url = (dir: string, file: string) => `https://example.com/${dir}/${file}`;

describe('画面差分のコメント', () => {
  test('変化が無い場合は，その旨だけを書く', () => {
    const body = renderComment([], url);
    expect(body).toContain('<!-- e2e-screenshots -->');
    expect(body).toContain('見た目が変わった画面はありません');
    expect(body).not.toContain('<img');
  });

  test('変わった画面は変更前・変更後・差分を，追加・削除された画面はある方だけを並べる', () => {
    const body = renderComment(
      [
        { name: 'changed', kind: 'changed', ratio: 0.5 },
        { name: 'added', kind: 'added', ratio: 1 },
        { name: 'removed', kind: 'removed', ratio: 1 },
      ],
      url
    );
    expect(body).toContain('https://example.com/before/changed.png');
    expect(body).toContain('https://example.com/after/changed.png');
    expect(body).toContain('https://example.com/diff/changed.png');
    expect(body).toContain('https://example.com/after/added.png');
    expect(body).not.toContain('https://example.com/before/added.png');
    expect(body).toContain('https://example.com/before/removed.png');
    expect(body).not.toContain('https://example.com/after/removed.png');
    expect(body).toContain('50.00%');
  });

  test('大きさが変わった画面は，差分の画像を作れないため変更前・変更後だけを並べる', () => {
    const body = renderComment(
      [{ name: 'resized', kind: 'resized', ratio: 1 }],
      url
    );
    expect(body).toContain('https://example.com/before/resized.png');
    expect(body).toContain('https://example.com/after/resized.png');
    expect(body).not.toContain('https://example.com/diff/resized.png');
  });
});
