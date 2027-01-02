import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';

import type DPlayer from 'dplayer';

import LiveCommentManager, { ICommentData } from '@/services/player/managers/LiveCommentManager';


const mocks = vi.hoisted(() => ({
    channel: {
        type: 'IPTV',
        id: 'net-channel',
        program_present: null as { id: string; title: string; start_time: string } | null,
    },
    fetchUser: vi.fn(),
    fetchWebSocketInfo: vi.fn(),
    emit: vi.fn(),
    state: {
        live_comment_init_failed_message: null as string | null,
        event_emitter: {
            emit: (...args: unknown[]) => mocks.emit(...args),
        },
    },
}));

const reactive_channel = reactive(mocks.channel);

vi.mock('@/stores/ChannelsStore', () => ({default: () => ({channel: {current: reactive_channel}})}));
vi.mock('@/stores/PlayerStore', () => ({default: () => mocks.state}));
vi.mock('@/stores/UserStore', () => ({default: () => ({fetchUser: mocks.fetchUser, user: null})}));
vi.mock('@/stores/SettingsStore', () => ({default: () => ({settings: {prefer_posting_to_nicolive: false}})}));
vi.mock('@/services/Channels', () => ({default: {fetchWebSocketInfo: mocks.fetchWebSocketInfo}}));
vi.mock('@/utils', () => ({
    default: {
        isSafari: () => false,
        sleep: () => Promise.resolve(),
        apply28HourClock: (value: string) => value,
        time: () => 1700000000,
    },
    dayjs: (input?: number | string) => ({
        valueOf: () => (typeof input === 'number' ? input : 1700000000000),
        format: () => '00:10:00',
    }),
    CommentUtils: {
        parseCommentCommand: () => ({ color: '#FFEAEA', position: 'right', size: 'medium' }),
        isMutedComment: () => false,
    },
}));


class FakeWebSocket extends EventTarget {
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    static instances: FakeWebSocket[] = [];

    public readonly url: string;
    public readyState = FakeWebSocket.OPEN;
    public sent: string[] = [];
    public closed = false;

    constructor(url: string) {
        super();
        this.url = url;
        FakeWebSocket.instances.push(this);
    }

    public send(data: string): void {
        this.sent.push(data);
    }

    public close(): void {
        this.closed = true;
        this.readyState = FakeWebSocket.CLOSED;
    }

    public emitOpen(): void {
        this.dispatchEvent(new Event('open'));
    }

    public emitMessage(payload: unknown): void {
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) }));
    }
}

function createFakePlayer() {
    const draw = vi.fn();
    const notice = vi.fn();
    const player = {
        video: {
            currentTime: 10,
            paused: false,
            buffered: { length: 0, end: () => 0 },
        },
        danmaku: { draw },
        template: { notice: { textContent: '' } },
        notice,
    } as unknown as DPlayer;
    return { player, draw, notice };
}


describe('ネット分類の実況接続', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        FakeWebSocket.instances = [];
        vi.stubGlobal('WebSocket', FakeWebSocket);
        reactive_channel.type = 'IPTV';
        reactive_channel.id = 'net-channel';
        reactive_channel.program_present = null;
        mocks.state.live_comment_init_failed_message = null;
        mocks.fetchWebSocketInfo.mockResolvedValue({watch_session_url: null, additional_comment_session_urls: []});
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('供給元によらずネットではユーザー取得も実況 API も呼ばない', async () => {
        const manager = new LiveCommentManager({} as DPlayer);
        await manager.init();
        expect(mocks.fetchUser).not.toHaveBeenCalled();
        expect(mocks.fetchWebSocketInfo).not.toHaveBeenCalled();
        expect(mocks.state.live_comment_init_failed_message).toBeNull();
    });

    it('放送チャンネルでは既存の実況取得を維持する', async () => {
        reactive_channel.type = 'GR';
        const manager = new LiveCommentManager({} as DPlayer);
        await manager.init();
        expect(mocks.fetchUser).toHaveBeenCalledOnce();
        expect(mocks.fetchWebSocketInfo).toHaveBeenCalledWith('net-channel');
        expect(mocks.state.live_comment_init_failed_message).toContain('対応していません');
        await manager.destroy();
    });

    it('3路同時放送では主セッションと2つの追加セッションの初期・ライブコメントを重複IDなしで結合する', async () => {
        reactive_channel.type = 'BS';
        reactive_channel.id = 'NID4-SID211';
        reactive_channel.program_present = { id: 'p1', title: 'アニメ #1', start_time: '2027-01-03T00:00:00+09:00' };

        mocks.fetchWebSocketInfo.mockResolvedValue({
            watch_session_url: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk211/ws/watch',
            nicolive_watch_session_url: null,
            nicolive_watch_session_error: null,
            comment_session_url: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk211/ws/comment',
            additional_comment_session_urls: [
                'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/comment',
                'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk13/ws/comment',
            ],
            is_nxjikkyo_exclusive: false,
        });

        const { player, draw } = createFakePlayer();
        const manager = new LiveCommentManager(player);
        const init_promise = manager.init();

        // watch_session が開くのを待ち、room メッセージを返す
        await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
        const watch_ws = FakeWebSocket.instances[0];
        watch_ws.emitOpen();
        watch_ws.emitMessage({
            type: 'room',
            data: {
                vposBaseTime: '2027-01-03T00:00:00+09:00',
                messageServer: { uri: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk211/ws/comment' },
                threadId: 'thread-211',
                yourPostKey: null,
            },
        });
        await init_promise;

        // 1 watch + 3 comment (jk211, jk9, jk13)
        expect(FakeWebSocket.instances.map((ws) => ws.url)).toEqual([
            'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk211/ws/watch',
            'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk211/ws/comment',
            'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/comment',
            'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk13/ws/comment',
        ]);

        const [, ws_bs11, ws_mx, ws_sun] = FakeWebSocket.instances;
        ws_bs11.emitOpen();
        ws_mx.emitOpen();
        ws_sun.emitOpen();

        // 各局で同じコメ番 (no: 1) が来ても衝突せず、時刻順で 1 回だけ初期コメントが発火する
        ws_bs11.emitMessage({ chat: { no: 1, date: 1700000020, date_usec: 0, user_id: 'bs-u', content: 'BS初期' } });
        ws_mx.emitMessage({ chat: { no: 1, date: 1700000010, date_usec: 0, user_id: 'mx-u', content: 'MX初期' } });
        ws_sun.emitMessage({ chat: { no: 1, date: 1700000015, date_usec: 0, user_id: 'sun-u', content: 'SUN初期' } });

        ws_bs11.emitMessage({ ping: { content: 'rf:0' } });
        expect(mocks.emit).not.toHaveBeenCalled();
        ws_mx.emitMessage({ ping: { content: 'rf:0' } });
        expect(mocks.emit).not.toHaveBeenCalled();
        ws_sun.emitMessage({ ping: { content: 'rf:0' } });

        expect(mocks.emit).toHaveBeenCalledTimes(1);
        const [event_name, initial_payload] = mocks.emit.mock.calls[0] as [string, { is_initial_comments: boolean; comments: ICommentData[] }];
        expect(event_name).toBe('CommentReceived');
        expect(initial_payload.is_initial_comments).toBe(true);
        expect(initial_payload.comments.map((c) => c.text)).toEqual(['MX初期', 'SUN初期', 'BS初期']);
        expect(new Set(initial_payload.comments.map((c) => c.id)).size).toBe(3);

        // ライブコメントは 3 局すべてから描画される
        ws_bs11.emitMessage({ chat: { no: 2, date: 1700000030, user_id: 'bs-u', content: 'BSライブ' } });
        ws_mx.emitMessage({ chat: { no: 2, date: 1700000031, user_id: 'mx-u', content: 'MXライブ' } });
        ws_sun.emitMessage({ chat: { no: 2, date: 1700000032, user_id: 'sun-u', content: 'SUNライブ' } });

        await vi.waitFor(() => expect(draw).toHaveBeenCalledTimes(3));
        expect(draw.mock.calls.map((call) => call[0].text)).toEqual(['BSライブ', 'MXライブ', 'SUNライブ']);

        await manager.destroy();
        expect(ws_bs11.closed).toBe(true);
        expect(ws_mx.closed).toBe(true);
        expect(ws_sun.closed).toBe(true);
    });

    it('番組切り替わりで主セッションを維持したまま追加コメントセッションを開閉できる', async () => {
        reactive_channel.type = 'GR';
        reactive_channel.id = 'NID32391-SID23608';
        reactive_channel.program_present = { id: 'p-before', title: 'ニュース', start_time: '2027-01-02T23:30:00+09:00' };

        mocks.fetchWebSocketInfo
            .mockResolvedValueOnce({
                watch_session_url: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/watch',
                nicolive_watch_session_url: null,
                nicolive_watch_session_error: null,
                comment_session_url: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/comment',
                additional_comment_session_urls: [],
                is_nxjikkyo_exclusive: false,
            })
            .mockResolvedValueOnce({
                watch_session_url: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/watch',
                nicolive_watch_session_url: null,
                nicolive_watch_session_error: null,
                comment_session_url: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/comment',
                additional_comment_session_urls: ['wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk211/ws/comment'],
                is_nxjikkyo_exclusive: false,
            })
            .mockResolvedValueOnce({
                watch_session_url: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/watch',
                nicolive_watch_session_url: null,
                nicolive_watch_session_error: null,
                comment_session_url: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/comment',
                additional_comment_session_urls: [],
                is_nxjikkyo_exclusive: false,
            });

        const { player } = createFakePlayer();
        const manager = new LiveCommentManager(player);
        const init_promise = manager.init();

        await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
        const [watch_ws] = FakeWebSocket.instances;
        watch_ws.emitOpen();
        watch_ws.emitMessage({
            type: 'room',
            data: {
                vposBaseTime: '2027-01-02T23:30:00+09:00',
                messageServer: { uri: 'wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk9/ws/comment' },
                threadId: 'thread-9',
                yourPostKey: null,
            },
        });
        await init_promise;
        const primary_comment_ws = FakeWebSocket.instances[1];

        // 同時放送アニメ開始 -> BS11 の追加セッションだけが開き、res_from: 0 で過去番組コメントを流さない
        reactive_channel.program_present = { id: 'p-anime', title: 'アニメ #1', start_time: '2027-01-03T00:00:00+09:00' };
        await nextTick();
        await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(3));

        const added_bs11_ws = FakeWebSocket.instances[2];
        expect(added_bs11_ws.url).toBe('wss://nx-jikkyo.tsukumijima.net/api/v1/channels/jk211/ws/comment');
        added_bs11_ws.emitOpen();
        expect(JSON.parse(added_bs11_ws.sent[0])[2].thread.res_from).toBe(0);
        expect(watch_ws.closed).toBe(false);
        expect(primary_comment_ws.closed).toBe(false);

        // 同時放送終了 -> BS11 だけ閉じられ、MX 主セッションは維持される
        reactive_channel.program_present = { id: 'p-after', title: '通販', start_time: '2027-01-03T00:30:00+09:00' };
        await nextTick();
        await vi.waitFor(() => expect(added_bs11_ws.closed).toBe(true));
        expect(watch_ws.closed).toBe(false);
        expect(primary_comment_ws.closed).toBe(false);

        await manager.destroy();
    });
});
