import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';

import MiniPlayerControls from '@/components/Watch/MiniPlayerControls.vue';

const mocks = vi.hoisted(() => ({
    isTouchDevice: true,
    expand: vi.fn(),
    stop: vi.fn(),
    togglePlayPause: vi.fn(),
    toggleMute: vi.fn(),
    seekRelative: vi.fn(),
    syncLive: vi.fn(),
    switchLiveChannel: vi.fn(),
    playerStore: null as any,
    channelsStore: null as any,
    settingsStore: null as any,
}));

vi.mock('@/services/player/PlaybackSessionController', () => ({
    default: {
        expand: mocks.expand,
        stop: mocks.stop,
        togglePlayPause: mocks.togglePlayPause,
        toggleMute: mocks.toggleMute,
        seekRelative: mocks.seekRelative,
        syncLive: mocks.syncLive,
        switchLiveChannel: mocks.switchLiveChannel,
    },
}));

vi.mock('@/services/RemoteControlUI', () => ({
    requestRemoteDeviceMenuOpen: vi.fn(),
    selectedRemoteDeviceName: { value: null },
}));

vi.mock('@/services/RemoteHandoff', () => ({
    handoffCurrentPlaybackToDevice: vi.fn(),
}));

vi.mock('@/stores/ChannelsStore', () => ({ default: () => mocks.channelsStore }));
vi.mock('@/stores/PlayerStore', () => ({ default: () => mocks.playerStore }));
vi.mock('@/stores/SettingsStore', () => ({ default: () => mocks.settingsStore }));
vi.mock('vue-router', () => ({
    useRoute: () => ({ path: '/tv/' }),
    useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/utils', () => ({
    default: {
        isTouchDevice: () => mocks.isTouchDevice,
    },
    ProgramUtils: {
        getProgramProgress: () => 50,
    },
}));

const mountControls = (playback_mode: 'Live' | 'Video' = 'Live') => mount(MiniPlayerControls, {
    props: { playback_mode },
    global: {
        directives: {
            ripple: {},
            ftooltip: {},
        },
        stubs: {
            Icon: { template: '<span class="icon-stub" />' },
        },
    },
});

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.isTouchDevice = true;
    mocks.playerStore = reactive({
        is_video_paused: false,
        is_video_muted: false,
        video_duration: 1800,
        video_playback_position: 600,
        recorded_program: {
            recorded_video: { duration: 1800 },
        },
    });
    mocks.channelsStore = reactive({
        channel: {
            current: { display_channel_id: 'gr011', is_datachannel: false, program_present: null },
            previous: { display_channel_id: 'gr010' },
            next: { display_channel_id: 'gr012' },
        },
    });
    mocks.settingsStore = reactive({
        settings: {
            selected_remote_device_id: null,
            tv_channel_up_down_buttons_reverse: false,
        },
    });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('MiniPlayerControls', () => {
    it('タッチデバイスでは背景を2回タップしても拡大せず、操作オーバーレイの表示/非表示を切り替える', async () => {
        const wrapper = mountControls('Live');
        const backdrop = wrapper.get('.mini-player-controls');

        expect(backdrop.classes()).not.toContain('mini-player-controls--visible');

        // 1回目のタップで操作オーバーレイを表示
        await backdrop.trigger('click');
        expect(backdrop.classes()).toContain('mini-player-controls--visible');
        expect(mocks.expand).not.toHaveBeenCalled();

        // 2回目のタップでは拡大せず、操作オーバーレイを非表示に戻す
        await backdrop.trigger('click');
        expect(backdrop.classes()).not.toContain('mini-player-controls--visible');
        expect(mocks.expand).not.toHaveBeenCalled();

        // 一時停止中でも背景タップでは拡大しない
        mocks.playerStore.is_video_paused = true;
        await backdrop.trigger('click');
        expect(mocks.expand).not.toHaveBeenCalled();

        // 明示的な拡大ボタンからは拡大できる
        await wrapper.get('button[aria-label="プレイヤーを拡大"]').trigger('click');
        expect(mocks.expand).toHaveBeenCalledOnce();

        wrapper.unmount();
    });

    it('タッチデバイスで操作ボタンを押すと自動非表示タイマーが延長される', async () => {
        const wrapper = mountControls('Video');
        const backdrop = wrapper.get('.mini-player-controls');

        await backdrop.trigger('click');
        expect(backdrop.classes()).toContain('mini-player-controls--visible');

        vi.advanceTimersByTime(2500);
        await wrapper.get('button[aria-label="10秒戻す"]').trigger('click');
        expect(mocks.seekRelative).toHaveBeenCalledWith(-10);

        // 元の 3000ms を過ぎても表示が維持される
        vi.advanceTimersByTime(1000);
        await nextTick();
        expect(backdrop.classes()).toContain('mini-player-controls--visible');

        // 延長後の 3000ms 経過で自動非表示になる
        vi.advanceTimersByTime(2100);
        await nextTick();
        expect(backdrop.classes()).not.toContain('mini-player-controls--visible');

        wrapper.unmount();
    });

    it('非タッチデバイスでは背景クリックでそのまま拡大する', async () => {
        mocks.isTouchDevice = false;
        const wrapper = mountControls('Live');

        await wrapper.get('.mini-player-controls').trigger('click');
        expect(mocks.expand).toHaveBeenCalledOnce();

        wrapper.unmount();
    });
});
