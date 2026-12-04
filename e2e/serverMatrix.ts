/**
 * full の E2E テストで実際に起動する，サーバーの種類とバージョンの組み合わせ
 *
 * 最新版から概ね 1〜2 年おきのバージョンを選び，必要な Java（8 / 17 / 21 以降）がすべて含まれるようにする。
 * 同じ時期のバージョンを 1 つの「波」として，全種類のサーバーを 1 つのアプリの中で並行して起動する。
 * サーバーの種類やバージョンを追加する場合は，このファイルに追記する（その種類が提供していない組み合わせは書かない）
 */
import type { VersionType } from '../src-electron/schema/version';

/**
 * サーバーの種類と，画面での表示名
 *
 * アプリに種類を追加すると，ここに追加するまで型チェックが失敗する（E2E への追加漏れを防ぐ）
 */
export const SERVER_TYPES = {
  vanilla: 'バニラ (公式)',
  spigot: 'Spigot',
  papermc: 'PaperMC',
  forge: 'Forge',
  neoforge: 'NeoForge',
  mohistmc: 'MohistMC',
  fabric: 'Fabric',
} as const satisfies Record<Exclude<VersionType, 'unknown'>, string>;

/** サーバーの種類 */
export type ServerType = keyof typeof SERVER_TYPES;

/** すべての種類が，いずれかの組で起動されることを型で確かめるための一覧 */
type WavesCoverAllTypes<T extends readonly ServerWave[]> =
  Exclude<ServerType, T[number]['types'][number]> extends never ? T : never;

/** 最新のバージョン（各種類の選択欄で最新のリリースとして表示されるもの）を表す値 */
export const LATEST = 'latest';

/** 一緒に起動する，同じ時期のバージョンのサーバーの組 */
export interface ServerWave {
  /** バージョン（`LATEST` は各種類の最新のリリース） */
  version: string;
  /** 起動するサーバーの種類 */
  types: readonly ServerType[];
}

/** 起動する組み合わせ（古いバージョンほど後に並べる。どの組にも無い種類があると型チェックが失敗する） */
export const SERVER_WAVES = checkCoverage([
  {
    version: LATEST,
    types: [
      'vanilla',
      'spigot',
      'papermc',
      'forge',
      'neoforge',
      'mohistmc',
      'fabric',
    ],
  },
  {
    version: '1.21.1',
    types: ['vanilla', 'spigot', 'papermc', 'forge', 'neoforge', 'fabric'],
  },
  {
    version: '1.20.1',
    types: ['vanilla', 'spigot', 'papermc', 'forge', 'mohistmc', 'fabric'],
  },
  {
    version: '1.18.2',
    types: ['vanilla', 'spigot', 'papermc', 'forge', 'mohistmc', 'fabric'],
  },
  {
    version: '1.16.5',
    types: ['vanilla', 'spigot', 'papermc', 'forge', 'mohistmc', 'fabric'],
  },
  {
    version: '1.12.2',
    types: ['vanilla', 'spigot', 'papermc', 'forge', 'mohistmc'],
  },
] as const);

/** 既知の不具合で起動できない組み合わせ */
export interface KnownIssue {
  /** バージョン（`SERVER_WAVES` の `version`） */
  version: string;
  /** サーバーの種類 */
  type: ServerType;
  /** 不具合を管理する Issue の番号 */
  issue: number;
}

/**
 * 既知の不具合で起動できない組み合わせ（`SERVER_WAVES` から起動の対象を外す）
 *
 * 起動の完了を待ち続けてしまう不具合もあり，失敗を確かめるだけでも時間がかかるため，起動自体を行わない。
 * 不具合を修正したら，環境変数 `E2E_INCLUDE_KNOWN_ISSUES=1` で外した組み合わせも起動して直ったことを確かめ，ここから外す
 */
export const KNOWN_ISSUES: readonly KnownIssue[] = checkKnownIssues([
  // Log4Shell 対策の設定で，起動の途中からコンソールに出力されなくなる
  { version: '1.16.5', type: 'spigot', issue: 346 },
  // Log4Shell 対策の設定で，起動の途中で止まる
  { version: '1.12.2', type: 'mohistmc', issue: 346 },
  // Java 8 で起動され，起動しない（Java 17 が必要）
  { version: '1.16.5', type: 'mohistmc', issue: 348 },
  // `--nogui` を認識せず，起動直後に停止する
  { version: '1.12.2', type: 'spigot', issue: 347 },
  { version: '1.12.2', type: 'papermc', issue: 347 },
]);

/** 既知の不具合の組み合わせも起動するか（不具合の修正を確かめるときに使う） */
const includeKnownIssues = process.env.E2E_INCLUDE_KNOWN_ISSUES === '1';

/**
 * 既知の不具合の一覧が，`SERVER_WAVES` に実在する組み合わせだけを指していることを確かめる
 *
 * 書き間違えた登録は何も外さず，不具合のある組み合わせが起動されて full の制限時間まで止まるため，読み込み時に失敗させる。
 * また，波のすべての種類を外すと何も起動せずに成功してしまうため，それも禁止する
 *
 * @param issues 既知の不具合の一覧
 * @returns そのままの一覧
 * @throws 実在しない組み合わせ，または波のすべての種類を外す登録がある場合
 */
function checkKnownIssues(issues: readonly KnownIssue[]) {
  for (const issue of issues) {
    const wave = SERVER_WAVES.find((w) => w.version === issue.version);
    if (wave === undefined || !wave.types.includes(issue.type)) {
      throw new Error(
        `KNOWN_ISSUES に SERVER_WAVES に無い組み合わせがあります（${issue.type} ${issue.version}）`
      );
    }
  }
  for (const wave of SERVER_WAVES) {
    const excluded = issues.filter((i) => i.version === wave.version);
    if (excluded.length >= wave.types.length) {
      throw new Error(
        `KNOWN_ISSUES が ${wave.version} のすべての種類を外しています。波ごと SERVER_WAVES から外してください`
      );
    }
  }
  return issues;
}

/**
 * 組み合わせのうち，既知の不具合が無く起動を確かめる種類と，既知の不具合で外す組み合わせに分ける
 *
 * `E2E_INCLUDE_KNOWN_ISSUES=1` の場合は何も外さない
 *
 * @param wave 組み合わせ
 * @returns 起動する種類と，外した不具合の一覧
 */
export function splitKnownIssues(wave: ServerWave) {
  if (includeKnownIssues) return { types: wave.types, issues: [] };
  const issues = KNOWN_ISSUES.filter(
    (issue) => issue.version === wave.version && wave.types.includes(issue.type)
  );
  return {
    types: wave.types.filter(
      (type) => !issues.some((issue) => issue.type === type)
    ),
    issues,
  };
}

/**
 * 組み合わせの一覧が，すべての種類を含むことを型で確かめる
 *
 * @param waves 組み合わせの一覧
 * @returns そのままの一覧
 */
function checkCoverage<const T extends readonly ServerWave[]>(
  waves: WavesCoverAllTypes<T>
): readonly ServerWave[] {
  return waves;
}

/**
 * 同時に起動するサーバーの数の上限
 *
 * 環境変数 `E2E_MAX_PARALLEL` で変更できる。既定はすべて同時（1 つの波の種類の数）
 */
export const MAX_PARALLEL = parseMaxParallel(process.env.E2E_MAX_PARALLEL);

/**
 * 同時に起動するサーバーの数の上限を読み取る
 *
 * @param value 環境変数の値
 * @returns 1 以上の整数（未指定なら上限なし）
 * @throws 1 以上の整数でない場合（0 や数値でない値では，サーバーを 1 つも起動せずに成功してしまうため）
 */
function parseMaxParallel(value: string | undefined) {
  if (value === undefined || value === '') return Infinity;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(
      `E2E_MAX_PARALLEL は 1 以上の整数で指定してください（${value}）`
    );
  }
  return parsed;
}
