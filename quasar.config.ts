// Configuration for your app
// https://v2.quasar.dev/quasar-cli-vite/quasar-config-file
import { defineConfig } from '#q-app';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * インストーラーを作らず，展開済みのアプリだけをビルドするか（E2E テスト用のビルド。`bun run build:e2e` で指定する）
 */
const buildOnlyDir = process.env.SS_BUILD_DIR_ONLY === '1';

export default defineConfig((ctx) => {
  return {
    // app boot file (/src/boot)
    // --> boot files are part of "main.js"
    // https://v2.quasar.dev/quasar-cli-vite/boot-files
    boot: ['i18n'],

    // https://v2.quasar.dev/quasar-cli-vite/quasar-config-file#css
    css: ['app.scss'],

    // https://github.com/quasarframework/quasar/tree/dev/extras
    extras: ['roboto-font', 'material-icons'],

    // Full list of options: https://v2.quasar.dev/quasar-cli-vite/quasar-config-file#build
    build: {
      target: {
        browser: ['chrome140'],
        node: 'node24',
      },

      typescript: {
        strict: false,
        vueShim: true,
      },

      vueRouterMode: 'hash', // available values: 'hash', 'history'

      // 旧来の`app/`・`src/`・`src-electron/`エイリアスを維持する
      alias: {
        app: ctx.appPaths.appDir,
        src: ctx.appPaths.srcDir,
        'src-electron': ctx.appPaths.electronDir,
      },

      extendViteConf(viteConf) {
        // 起動時に全ページを先読みする(routes.tsのpreLoad)ため，devサーバーの起動直後から
        // 画面のソースを先行して変換しておき，ウィンドウ表示後の待ち時間を短くする
        viteConf.server ??= {};
        viteConf.server.warmup = {
          clientFiles: [
            './src/App.vue',
            './src/router/*.ts',
            './src/layouts/**/*.vue',
            './src/pages/**/*.vue',
            './src/components/**/*.vue',
          ],
        };
        // devモードではワールドやキャッシュがリポジトリ内の`userData/`に置かれるため，ファイル監視の対象から外す。
        // 監視対象に含めると，サーバー(Java)などがロックしているファイルの監視がEBUSYで失敗し，
        // devサーバーごと異常終了してしまう（ワールドの複製時などに発生）。
        // （`watch: null`は監視の無効化を意味するため，その場合は設定しない）
        if (viteConf.server.watch !== null) {
          viteConf.server.watch ??= {};
          viteConf.server.watch.ignored = [
            ...[viteConf.server.watch.ignored ?? []].flat(),
            '**/userData/**',
          ];
        }
      },

      define: {
        'import.meta.vitest': 'undefined',
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
      },

      vitePlugins: [
        [
          '@intlify/unplugin-vue-i18n/vite',
          {
            // if you want to use Vue I18n Legacy API, you need to set `compositionOnly: false`
            // compositionOnly: false,
            runtimeOnly: false,

            // you need to set i18n resource including paths !
            include: [ctx.appPaths.resolve.src('i18n/**/*.json')],
          },
        ],
      ],
    },

    // Full list of options: https://v2.quasar.dev/quasar-cli-vite/quasar-config-file#framework
    framework: {
      config: {
        // ブランドカラーはSASS変数ではなくCSS変数として実行時に適用する
        // (quasar.variables.scssを置くとQuasar本体のSASSを毎回コンパイルするため，起動が遅くなる)
        brand: {
          primary: '#7cbb00',
          secondary: '#26a69a',
          accent: '#9c27b0',
          positive: '#21ba45',
          negative: '#ff3434',
          info: '#31ccec',
          warning: '#f2c037',
        },
      },

      // Quasar plugins
      plugins: ['Dialog'],
    },

    // https://v2.quasar.dev/options/animations
    animations: [],

    // Full list of options: https://v2.quasar.dev/quasar-cli-vite/developing-electron-apps/configuring-electron
    electron: {
      inspectPort: 5858,

      bundler: 'builder', // 'packager' or 'builder'

      /** パッケージング前にvcruntime140.dllをngrokフォルダにコピーする */
      beforePackaging({ unpackagedDir }) {
        const srcPath = ctx.appPaths.resolve.app('include/vcruntime140.dll');

        const dirs = [
          'node_modules/@ngrok/ngrok-win32-x64-msvc', //windows
        ];

        for (const dir of dirs) {
          const resolved = join(unpackagedDir, dir);
          if (existsSync(resolved)) {
            copyFileSync(srcPath, join(resolved, 'vcruntime140.dll'));
          }
        }
      },

      builder: {
        // https://www.electron.build/configuration/configuration
        // E2E テスト用のビルド（`bun run build:e2e`）では，インストーラーを作らずに展開済みのアプリだけを出力して時間を短縮する
        // （起動するのは dist/electron/Packaged/<OS>-unpacked のアプリで，配布物と同じく asar に固めた状態で検証できる）
        appId: 'ServerStarter2',
        artifactName: 'ServerStarter.build.${ext}',
        // リリースへのアップロードはビルドスクリプト（.github/workflows/build.yml）で行うため、
        // CI上で electron-builder が暗黙に publish を試みて失敗しないよう無効化する
        publish: null,
        asarUnpack: [
          'node_modules/sharp/**',
          'node_modules/@img/**',
          'node_modules/@ngrok/**/*.node',
          'node_modules/@ngrok/**/*.dll',
        ],
        win: {
          target: buildOnlyDir ? 'dir' : 'msi',
        },
        mac: {
          target: buildOnlyDir ? 'dir' : 'pkg',
          // 署名用の証明書がないため ad-hoc 署名する（Apple Silicon では署名のないアプリを起動できないため）
          // アーキテクチャはビルドするマシンに合わせる（CIではアーキテクチャごとのランナーでビルドする）
          identity: '-',
        },
        linux: {
          target: buildOnlyDir ? 'dir' : ['deb', 'rpm'],
          icon: ctx.appPaths.resolve.electron('electron-assets/icons'),
          category: 'Utility',
        },
      },
    },
  };
});
