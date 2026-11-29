import { describe, expect, test } from 'vitest';
import { OnlinePlayersTracker, parsePlayerConnection } from './onlinePlayers';

/** 各サーバー種別・バージョンで出力されるログのヘッダー */
const headers = {
  vanilla: '[12:34:56] [Server thread/INFO]: ',
  forge:
    '[02Oct2026 12:34:56.789] [Server thread/INFO] [net.minecraft.server.MinecraftServer/]: ',
  paper: '[12:34:56 INFO]: ',
  legacy: '2013-07-10 12:34:56 [INFO] ',
  legacyForge: '2013-07-10 12:34:56 [INFO] [Minecraft-Server] ',
};

describe('parsePlayerConnection', () => {
  describe.each(Object.entries(headers))('%s形式のログ', (_, header) => {
    test('参加メッセージを参加として判定する', () => {
      expect(parsePlayerConnection(`${header}Steve joined the game`)).toEqual({
        type: 'join',
        name: 'Steve',
      });
    });

    test('退出メッセージを退出として判定する', () => {
      expect(parsePlayerConnection(`${header}Steve left the game`)).toEqual({
        type: 'leave',
        name: 'Steve',
      });
    });

    test.each([
      ['チャット', '<Alex> Steve joined the game'],
      ['/sayコマンド', '[Server] Steve joined the game'],
      ['/sayコマンド (プレイヤーによる実行)', '[Alex] Steve left the game'],
      ['入退室と無関係なログ', 'Done (3.637s)! For help, type "help"'],
      ['プレイヤー名として不正な文字列', 'Steve Jobs joined the game'],
    ])('入退室以外のログは判定しない (%s)', (_, body) => {
      expect(parsePlayerConnection(`${header}${body}`)).toBeUndefined();
    });
  });

  test('ヘッダーの無い出力は判定しない', () => {
    expect(parsePlayerConnection('Steve joined the game')).toBeUndefined();
  });

  test.each([
    // 1.7以降の形式
    '[12:34:56] [Server thread/INFO]: Steve[/127.0.0.1:52596] logged in with entity id 123 at (0.5, 64.0, 0.5)',
    // Paper等の形式
    '[12:34:56 INFO]: Steve[/127.0.0.1:52596] logged in with entity id 123 at ([world]0.5, 64.0, 0.5)',
    // 1.6以前の形式
    '2013-07-10 12:34:56 [INFO] Steve [/127.0.0.1:52596] logged in with entity id 123 at (0.5, 64.0, 0.5)',
  ])(
    '参加メッセージがプラグイン等で変更されていてもログイン時のログで参加を判定する: %s',
    (line) => {
      expect(parsePlayerConnection(line)).toEqual({
        type: 'join',
        name: 'Steve',
      });
    }
  );

  test.each([
    '[12:34:56] [Server thread/INFO]: Steve lost connection: Disconnected',
    '[12:34:56] [Server thread/INFO]: Steve lost connection: Timed out',
    '2013-07-10 12:34:56 [INFO] Steve lost connection: disconnect.quitting',
  ])('切断時のログで退出を判定する: %s', (line) => {
    expect(parsePlayerConnection(line)).toEqual({
      type: 'leave',
      name: 'Steve',
    });
  });

  // 26.3以降はシステムメッセージ (入退室メッセージ等) の先頭に`System chat: `が付与される
  describe.each(Object.entries(headers))(
    '%s形式のログ (26.3以降の形式)',
    (_, header) => {
      const systemChat = `${header}System chat: `;

      test('参加メッセージを参加として判定する', () => {
        expect(
          parsePlayerConnection(`${systemChat}Steve joined the game`)
        ).toEqual({ type: 'join', name: 'Steve' });
      });

      test('退出メッセージを退出として判定する', () => {
        expect(
          parsePlayerConnection(`${systemChat}Steve left the game`)
        ).toEqual({ type: 'leave', name: 'Steve' });
      });

      test.each([
        ['進捗の達成', 'Steve has made the advancement [Stone Age]'],
        ['死亡メッセージ', 'Steve was slain by Zombie'],
        ['プレイヤー名で始まらない本文', '[Server] Steve joined the game'],
      ])('入退室以外のシステムメッセージは判定しない (%s)', (_, body) => {
        expect(parsePlayerConnection(`${systemChat}${body}`)).toBeUndefined();
      });
    }
  );

  test.each([
    ['IPv6アドレス', '[/[0:0:0:0:0:0:0:1]:54215]'],
    ['IPアドレスを記録しない設定', '[<ip address withheld>]'],
  ])(
    '接続元の表記によらずログイン時のログで参加を判定する (%s)',
    (_, address) => {
      expect(
        parsePlayerConnection(
          `${headers.vanilla}Steve${address} logged in with entity id 9 at (98.5, 87.0, 19.5)`
        )
      ).toEqual({ type: 'join', name: 'Steve' });
    }
  );

  test('名前を変更したプレイヤーは現在の名前で判定する', () => {
    expect(
      parsePlayerConnection(
        `${headers.vanilla}NewName (formerly known as OldName) joined the game`
      )
    ).toEqual({ type: 'join', name: 'NewName' });
  });

  test('改行コードが末尾に残っていても判定できる', () => {
    expect(
      parsePlayerConnection(`${headers.vanilla}Steve joined the game\r`)
    ).toEqual({ type: 'join', name: 'Steve' });
  });
});

describe('OnlinePlayersTracker', () => {
  /** トラッカーと，通知された参加中プレイヤー一覧の履歴を生成する */
  function setup() {
    const notified: string[][] = [];
    const tracker = new OnlinePlayersTracker((players) =>
      notified.push(players)
    );
    return { tracker, notified };
  }

  test('入退室に合わせて参加中のプレイヤー一覧を通知する', () => {
    const { tracker, notified } = setup();

    tracker.push(`${headers.vanilla}Steve joined the game\n`);
    tracker.push(`${headers.vanilla}Alex joined the game\n`);
    tracker.push(`${headers.vanilla}Steve left the game\n`);

    expect(notified).toEqual([['Steve'], ['Steve', 'Alex'], ['Alex']]);
    expect(tracker.onlinePlayers).toEqual(['Alex']);
  });

  test('続けて届いた出力は，出力された順に反映する（後の出力の退出が先の出力の参加より前に反映されない）', () => {
    const { tracker, notified } = setup();

    tracker.push(
      `${headers.vanilla}Alex joined the game\n${headers.vanilla}Steve joined the game\n`
    );
    tracker.push(`${headers.vanilla}Steve left the game\n`);

    expect(notified.at(-1)).toEqual(['Alex']);
    expect(tracker.onlinePlayers).toEqual(['Alex']);
  });

  test('1回の出力に複数行が含まれていても全て反映する', () => {
    const { tracker } = setup();

    tracker.push(
      [
        `${headers.vanilla}Steve joined the game`,
        `${headers.vanilla}Alex joined the game`,
        '',
      ].join('\r\n')
    );

    expect(tracker.onlinePlayers).toEqual(['Steve', 'Alex']);
  });

  test('行の途中で分割された出力は改行が届いてから反映する', () => {
    const { tracker, notified } = setup();

    tracker.push(`${headers.vanilla}Steve joi`);
    expect(tracker.onlinePlayers).toEqual([]);

    tracker.push('ned the game\n');
    expect(tracker.onlinePlayers).toEqual(['Steve']);
    expect(notified).toEqual([['Steve']]);
  });

  test('標準エラー出力の断片は標準出力の断片と混ざらない', () => {
    const { tracker } = setup();

    tracker.push(`${headers.legacy}Steve joi`, true);
    tracker.push(`${headers.vanilla}some log\n`);
    tracker.push('ned the game\n', true);

    expect(tracker.onlinePlayers).toEqual(['Steve']);
  });

  test('色付きの出力でエスケープシーケンスが出力の区切りをまたいでも判定できる', () => {
    const { tracker } = setup();

    tracker.push('\u001b[3');
    tracker.push(`2m${headers.paper}Steve joined the game\u001b[0m\n`);

    expect(tracker.onlinePlayers).toEqual(['Steve']);
  });

  test('同じ入退室に対して複数のログが出力されても通知は1回にまとめる', () => {
    const { tracker, notified } = setup();

    tracker.push(
      `${headers.vanilla}Steve[/127.0.0.1:52596] logged in with entity id 1 at (0.0, 64.0, 0.0)\n` +
        `${headers.vanilla}Steve joined the game\n`
    );
    tracker.push(
      `${headers.vanilla}Steve lost connection: Disconnected\n` +
        `${headers.vanilla}Steve left the game\n`
    );

    expect(notified).toEqual([['Steve'], []]);
  });

  test('26.3のサーバーにIPv6で接続したプレイヤーの入退室を反映する', () => {
    const { tracker, notified } = setup();

    // 26.3のVanillaサーバーに`localhost`で接続した際に実際に出力されたログ
    tracker.push(
      [
        '[01:34:41] [Server thread/INFO]: Steve[/[0:0:0:0:0:0:0:1]:54215] logged in with entity id 9 at (98.5, 87.0, 19.5)',
        '[01:34:41] [Server thread/INFO]: System chat: Steve joined the game',
        '',
      ].join('\r\n')
    );
    tracker.push(
      [
        '[01:35:09] [Server thread/INFO]: Steve lost connection: Disconnected',
        '[01:35:09] [Server thread/INFO]: System chat: Steve left the game',
        '',
      ].join('\r\n')
    );

    expect(notified).toEqual([['Steve'], []]);
  });

  test('プレイヤー名の大文字小文字が異なっていても同一プレイヤーとして扱う', () => {
    const { tracker } = setup();

    tracker.push(`${headers.vanilla}Steve joined the game\n`);
    tracker.push(`${headers.vanilla}steve left the game\n`);

    expect(tracker.onlinePlayers).toEqual([]);
  });

  test('参加していないプレイヤーの退出では通知しない', () => {
    const { tracker, notified } = setup();

    tracker.push(`${headers.vanilla}Steve left the game\n`);

    expect(notified).toEqual([]);
  });

  test('リセットすると参加中のプレイヤーがいなくなったことを通知する', () => {
    const { tracker, notified } = setup();

    tracker.push(`${headers.vanilla}Steve joined the game\n`);
    tracker.reset();

    expect(tracker.onlinePlayers).toEqual([]);
    expect(notified).toEqual([['Steve'], []]);
  });

  test('参加中のプレイヤーがいない状態でリセットしても通知しない', () => {
    const { tracker, notified } = setup();

    tracker.reset();

    expect(notified).toEqual([]);
  });
});
