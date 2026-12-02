/**
 * PR の画面差分のコメントを作る（`.github/workflows/e2e.yml` から 2 段階で実行する）
 *
 * E2E テスト（smoke）で撮影したスクリーンショット（`e2e/fixtures/screenshot.ts`）を，
 * main ブランチで撮影した画像と比べ，見た目が変わった画面を PR にコメントする。
 * 仕組みはホームページのリポジトリの OGP Preview（`util/ogp/src/preview.ts`）に揃えている
 *
 * 1. `bun e2e/tools/screenshotPreview.ts prepare`
 *    `BASE_DIR`（main の画像）と `HEAD_DIR`（PR の画像）を比べ，変わった画面の
 *    「変更前」「変更後」「差分」の画像を `PREVIEW_DIR` の `before/`・`after/`・`diff/` に置く。
 *    ワークフローはこれをプレビュー用のブランチに push する
 * 2. `bun e2e/tools/screenshotPreview.ts comment`
 *    push したコミットを指す URL（`PREVIEW_URL`）で画像を参照するコメントの本文を `COMMENT_PATH` に書き出す
 *
 * 環境変数
 * - BASE_DIR      … （prepare）main で撮影した画像の置き場所（無ければすべて追加として扱う）
 * - HEAD_DIR      … （prepare）PR で撮影した画像の置き場所
 * - PREVIEW_DIR   … （prepare）コメントに載せる画像の置き場所
 * - STATE_PATH    … 2 つの段階の間で変更の一覧を受け渡すファイル
 * - COMMENT_PATH  … （comment）コメントの本文の出力先
 * - PREVIEW_URL   … （comment）`PREVIEW_DIR` の中身を push した場所の URL（末尾スラッシュ付き）
 */
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

/** コメントを識別する印（同じ PR のコメントを更新するために使う） */
export const COMMENT_MARKER = '<!-- e2e-screenshots -->';

/**
 * 画素の色の違いを「変わった」とみなす閾値（pixelmatch の threshold。0〜1）
 *
 * 文字のアンチエイリアスなど，実行ごとの微小な揺れを無視する
 */
const PIXEL_THRESHOLD = 0.1;

/** 画面全体に対して，変わった画素の割合がこれを超えたら「変わった画面」とする */
const CHANGED_RATIO = 0.001;

/** 画面の変化の種類（`resized` は画像の大きさが変わったもので，画素の比較ができないため差分の画像を作らない） */
type ChangeKind = 'added' | 'removed' | 'changed' | 'resized';

/** 変化した画面 */
export interface ScreenChange {
  /** 画面の名前（画像のファイル名から拡張子を除いたもの） */
  name: string;
  kind: ChangeKind;
  /** 変わった画素の割合（0〜1。追加・削除・大きさの変化の場合は 1） */
  ratio: number;
}

/** `PREVIEW_DIR` 内の，変更前・変更後・差分の画像の置き場所 */
const DIRS = { before: 'before', after: 'after', diff: 'diff' } as const;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`環境変数 ${name} がありません`);
  return value;
}

/** フォルダの中の画面の名前の一覧 */
function screenNames(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.png'))
    .map((file) => file.slice(0, -'.png'.length));
}

/**
 * 2 つの画像を比べ，差分の画像と変わった画素の割合を返す
 *
 * 大きさが違う場合は，画面全体が変わったものとして扱い，差分の画像は返さない
 */
function compare(beforePath: string, afterPath: string) {
  const before = PNG.sync.read(readFileSync(beforePath));
  const after = PNG.sync.read(readFileSync(afterPath));
  if (before.width !== after.width || before.height !== after.height) {
    return { ratio: 1, diff: undefined };
  }
  const diff = new PNG({ width: after.width, height: after.height });
  const pixels = pixelmatch(
    before.data,
    after.data,
    diff.data,
    after.width,
    after.height,
    { threshold: PIXEL_THRESHOLD }
  );
  return { ratio: pixels / (after.width * after.height), diff };
}

/** 変更前・変更後の画像を比べ，変わった画面の画像を用意して一覧を保存する */
function prepare() {
  const baseDir = requireEnv('BASE_DIR');
  const headDir = requireEnv('HEAD_DIR');
  const previewDir = requireEnv('PREVIEW_DIR');
  const statePath = requireEnv('STATE_PATH');
  for (const dir of Object.values(DIRS)) {
    mkdirSync(join(previewDir, dir), { recursive: true });
  }

  const base = new Set(screenNames(baseDir));
  const head = new Set(screenNames(headDir));
  const changes: ScreenChange[] = [];
  for (const name of [...new Set([...base, ...head])].sort()) {
    const file = `${name}.png`;
    if (!base.has(name)) {
      changes.push({ name, kind: 'added', ratio: 1 });
      copyFileSync(join(headDir, file), join(previewDir, DIRS.after, file));
      continue;
    }
    if (!head.has(name)) {
      changes.push({ name, kind: 'removed', ratio: 1 });
      copyFileSync(join(baseDir, file), join(previewDir, DIRS.before, file));
      continue;
    }
    const { ratio, diff } = compare(join(baseDir, file), join(headDir, file));
    if (ratio <= CHANGED_RATIO) continue;
    changes.push({
      name,
      kind: diff === undefined ? 'resized' : 'changed',
      ratio,
    });
    copyFileSync(join(baseDir, file), join(previewDir, DIRS.before, file));
    copyFileSync(join(headDir, file), join(previewDir, DIRS.after, file));
    if (diff !== undefined) {
      writeFileSync(join(previewDir, DIRS.diff, file), PNG.sync.write(diff));
    }
  }

  writeFileSync(statePath, JSON.stringify(changes));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `has_changes=${changes.length > 0}\n`
    );
  }
  console.log(`画面の変化：${changes.length} 件`);
}

/**
 * コメントの本文を作る
 *
 * @param changes 変化した画面
 * @param url 画像の種類とファイル名から，画像の URL を作る関数
 */
export function renderComment(
  changes: ScreenChange[],
  url: (dir: keyof typeof DIRS, file: string) => string
) {
  const lines = [
    COMMENT_MARKER,
    '## 画面の変化（E2E テストのスクリーンショット）',
    '',
  ];
  if (changes.length === 0) {
    lines.push('main ブランチと比べて，見た目が変わった画面はありません。');
    return lines.join('\n');
  }
  lines.push(
    'main ブランチと比べて見た目が変わった画面です。意図した変更かどうかを確認してください。',
    ''
  );
  const label: Record<ChangeKind, string> = {
    added: '追加',
    removed: '削除',
    changed: '変更',
    resized: '大きさの変更',
  };
  for (const change of changes) {
    const file = `${change.name}.png`;
    const percent =
      change.kind === 'changed'
        ? `（${(change.ratio * 100).toFixed(2)}%）`
        : '';
    lines.push(
      `<details${change.kind === 'changed' || change.kind === 'resized' ? ' open' : ''}>`,
      `<summary><b>${change.name}</b>：${label[change.kind]}${percent}</summary>`,
      ''
    );
    const cells: [string, string][] = [];
    if (change.kind !== 'added') cells.push(['変更前', url('before', file)]);
    if (change.kind !== 'removed') cells.push(['変更後', url('after', file)]);
    if (change.kind === 'changed') cells.push(['差分', url('diff', file)]);
    lines.push(
      `| ${cells.map(([title]) => title).join(' | ')} |`,
      `| ${cells.map(() => '---').join(' | ')} |`,
      `| ${cells.map(([title, src]) => `<img src="${src}" alt="${title}" width="400">`).join(' | ')} |`,
      '',
      '</details>',
      ''
    );
  }
  return lines.join('\n');
}

/** `prepare` が保存した変更の一覧か */
function isScreenChanges(value: unknown): value is ScreenChange[] {
  return (
    Array.isArray(value) &&
    value.every(
      (v: unknown) =>
        typeof v === 'object' &&
        v !== null &&
        'name' in v &&
        typeof v.name === 'string' &&
        'kind' in v &&
        (v.kind === 'added' ||
          v.kind === 'removed' ||
          v.kind === 'changed' ||
          v.kind === 'resized') &&
        'ratio' in v &&
        typeof v.ratio === 'number'
    )
  );
}

/** push した画像を参照するコメントの本文を書き出す */
function comment() {
  const statePath = requireEnv('STATE_PATH');
  const commentPath = requireEnv('COMMENT_PATH');
  const changes: unknown = JSON.parse(readFileSync(statePath, 'utf8'));
  if (!isScreenChanges(changes)) {
    throw new Error(`${statePath} の形式が正しくありません`);
  }
  // 変更が無い場合は画像を push しないため，URL は不要
  const previewUrl = changes.length > 0 ? requireEnv('PREVIEW_URL') : '';
  writeFileSync(
    commentPath,
    renderComment(changes, (dir, file) => `${previewUrl}${dir}/${file}`)
  );
}

// CLI として実行された場合のみ処理する（テストから import した場合は実行しない）
if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const command = process.argv[2];
  if (command === 'prepare') prepare();
  else if (command === 'comment') comment();
  else {
    console.error(
      '使い方: bun e2e/tools/screenshotPreview.ts <prepare|comment>'
    );
    process.exit(1);
  }
}
