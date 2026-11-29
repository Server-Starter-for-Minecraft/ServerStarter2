import { ESLint } from 'eslint';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createConfig } from '../eslint.config.js';

/** リポジトリのルート */
const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * バックエンドの循環 import の検査（import-x/no-cycle）が，実際の lint の設定で機能していることを確かめる
 *
 * no-cycle は依存先のファイルを解析できない設定（import-x の extensions・parsers の不足など）でも，
 * エラーを出さずに何も報告しなくなるため，設定の変更で検査が黙って外れないようテストで固定する。
 * 依存先は実在するファイルである必要があるため，バックエンドの中に一時的なフォルダを作って検査する
 * （並行して動く層の定義のテスト（config.test.js）が，どの層にも属さないファイルとして検出しないよう，util の層の中に置く）
 */
describe('バックエンドの循環 import の検査', () => {
  /** 一時的なフォルダ（リポジトリのルートからのパス） */
  let dir = '';

  beforeAll(async () => {
    // 前回のテストが中断して残ったフォルダを消す（残ると循環したファイルで lint が失敗するため）
    const utilDir = join(ROOT, 'src-electron', 'util');
    for (const name of await readdir(utilDir)) {
      if (name.startsWith('lintCycleTest-')) {
        await rm(join(utilDir, name), { recursive: true, force: true });
      }
    }
    const abs = await mkdtemp(
      join(ROOT, 'src-electron', 'util', 'lintCycleTest-')
    );
    dir = relative(ROOT, abs).replaceAll('\\', '/');
    const files = {
      // 値を互いに import する（実行時の循環）
      'valueA.ts': "import { b } from './valueB';\nexport const a = () => b;\n",
      'valueB.ts': "import { a } from './valueA';\nexport const b = () => a;\n",
      // 関数の中で動的に import する（読み込みを遅らせても，実行時にはモジュールが相互に依存する）
      'dynamicA.ts':
        "export const a = async () => (await import('./dynamicB')).b;\n",
      'dynamicB.ts': "import { a } from './dynamicA';\nexport const b = a;\n",
      // 片方が型のみを import する（実行時には循環しない）
      'typeA.ts':
        "import type { B } from './typeB';\nexport const a = (value: B) => value;\n",
      'typeB.ts':
        "import { a } from './typeA';\nexport type B = string;\nexport const b = a;\n",
    };
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(abs, name), content);
    }
  });
  afterAll(async () => {
    if (dir !== '') await rm(join(ROOT, dir), { recursive: true, force: true });
  });

  /**
   * ファイルを実際の設定で lint し，循環 import として報告された件数を返す
   *
   * @param {string} name 一時的なフォルダの中のファイル名
   * @returns {Promise<number>} import-x/no-cycle の報告の件数
   */
  async function countCycles(name) {
    const eslint = new ESLint({
      cwd: ROOT,
      overrideConfigFile: true,
      overrideConfig: createConfig(),
    });
    const [result] = await eslint.lintFiles([`${dir}/${name}`]);
    return result.messages.filter((m) => m.ruleId === 'import-x/no-cycle')
      .length;
  }

  test(
    '値を互いに import すると報告される',
    async () => {
      await expect(countCycles('valueA.ts')).resolves.toBeGreaterThan(0);
    },
    60 * 1000
  );

  test(
    '関数の中の動的な import を含む循環も報告される',
    async () => {
      await expect(countCycles('dynamicB.ts')).resolves.toBeGreaterThan(0);
    },
    60 * 1000
  );

  test(
    '型のみの import を含む循環は報告されない',
    async () => {
      await expect(countCycles('typeA.ts')).resolves.toBe(0);
      await expect(countCycles('typeB.ts')).resolves.toBe(0);
    },
    60 * 1000
  );
});
