import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markRaw } from 'vue';

const mocks = vi.hoisted(() => {
    const controllerInstances: Array<{
        mode: 'Live' | 'Video';
        init: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
        hideSettingPanel: ReturnType<typeof vi.fn>;
        togglePlayPause: ReturnType<typeof vi.fn>;
        toggleMute: ReturnType<typeof vi.fn>;
        seekRelative: ReturnType<typeof vi.fn>;
        syncLive: ReturnType<typeof vi.fn>;
    }> = [];

    class MockPlayerController {
        public mode: 'Live' | 'Video';
        public init = vi.fn().mockResolvedValue(undefined);
        public dispose = vi.fn().mockResolvedValue(undefined);
        public hideSettingPanel = vi.fn();
        public togglePlayPause = vi.fn();
        public toggleMute = vi.fn();
        public seekRelative = vi.fn();
        public syncLive = vi.fn();

        constructor(mode: 'Live' | 'Video') {
            this.mode = mode;
            controllerInstances.push(this);
        }
    }

    return {
        controllerInstances,
        MockPlayerController,
        fetchVideo: vi.fn(),
        getOfflineVideo: vi.fn(),
        channelsUpdate: vi.fn(),
        messageError: vi.fn(),
    };
});

vi.mock('@/services/player/PlayerController', () => ({
    default: mocks.MockPlayerController,
}));
vi.mock('@/services/Videos', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/services/Videos')>();
    return {
        ...actual,
        default: {
            ...actual.default,
            fetchVideo: mocks.fetchVideo,
        },
    };
});
vi.mock('@/services/OfflineVideos', () => ({
    default: {
        getVideo: mocks.getOfflineVideo,
    },
}));
vi.mock('@/message', () => ({
    default: {
        error: mocks.messageError,
        warning: vi.fn(),
        success: vi.fn(),
        info: vi.fn(),
    },
}));

import {
    buildWatchRouteLocation,
    isWatchRoute,
    parsePlaybackTargetFromRoute,
    PlaybackSessionController,
} from '@/services/player/PlaybackSessionController';
import { IRecordedProgramDefault } from '@/services/Videos';
import useChannelsStore from '@/stores/ChannelsStore';
import usePlayerStore from '@/stores/PlayerStore';
import useSettingsStore from '@/stores/SettingsStore';

function createMockRouter(currentFullPath = '/tv/') {
    const beforeEachGuards: Array<(to: any, from: any) => any> = [];
    const afterEachHooks: Array<(to: any, from: any, failure?: any) => void> = [];
    const currentRoute = {
        value: {
            name: 'TV Home' as string | null,
            path: currentFullPath,
            fullPath: currentFullPath,
            matched: [{}],
            params: {} as Record<string, string>,
            query: {} as Record<string, string>,
        },
    };
    const beforeEach = vi.fn((guard: (to: any, from: any) => any) => {
        beforeEachGuards.push(guard);
    });
    const afterEach = vi.fn((hook: (to: any, from: any, failure?: any) => void) => {
        afterEachHooks.push(hook);
    });
    const push = vi.fn(async (loc: any) => {
        const path = typeof loc === 'string' ? loc : loc.path;
        currentRoute.value = {
            name: path.startsWith('/tv/watch/') ? 'TV Watch' : path.startsWith('/videos/watch/') ? 'Videos Watch' : 'Browse',
            path,
            fullPath: path,
            matched: [{}],
            params: {},
            query: {},
        };
    });
    const resolve = vi.fn((loc: any) => {
        const path = typeof loc === 'string' ? loc : loc.path;
        return { fullPath: path };
    });
    return { currentRoute, push, resolve, beforeEach, afterEach, beforeEachGuards, afterEachHooks } as any;
}

describe('PlaybackSessionController', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        mocks.controllerInstances.length = 0;
        mocks.getOfflineVideo.mockResolvedValue(null);
        mocks.fetchVideo.mockResolvedValue({
            ...structuredClone(IRecordedProgramDefault),
            id: 42,
            title: 'テスト録画番組',
            recorded_video: {
                ...structuredClone(IRecordedProgramDefault.recorded_video),
                status: 'Recorded',
                duration: 1800,
            },
        });

        const channelsStore = useChannelsStore();
        channelsStore.is_channels_list_initial_updated = true;
        channelsStore.channels_list.GR = [
            markRaw({
                id: 'NID32736-SID1024',
                display_channel_id: 'gr011',
                network_id: 32736,
                service_id: 1024,
                transport_stream_id: null,
                remocon_id: 1,
                channel_number: '011',
                type: 'GR',
                name: 'NHK総合1・東京',
                terrestrial_regions: null,
                source: 'Broadcast',
                jikkyo_force: 10,
                is_subchannel: false,
                is_radiochannel: false,
                is_datachannel: false,
                is_watchable: true,
                is_display: true,
                capabilities: {
                    live_stream: true,
                    live_stream_session: false,
                    data_broadcasting: true,
                    recording: true,
                    remote_playback: true,
                },
                has_paid_program: false,
                viewer_count: 1,
                program_present: null,
                program_following: null,
            }),
            markRaw({
                id: 'NID32737-SID1032',
                display_channel_id: 'gr021',
                network_id: 32737,
                service_id: 1032,
                transport_stream_id: null,
                remocon_id: 2,
                channel_number: '021',
                type: 'GR',
                name: 'NHKEテレ1東京',
                terrestrial_regions: null,
                source: 'Broadcast',
                jikkyo_force: 5,
                is_subchannel: false,
                is_radiochannel: false,
                is_datachannel: false,
                is_watchable: true,
                is_display: true,
                capabilities: {
                    live_stream: true,
                    live_stream_session: false,
                    data_broadcasting: true,
                    recording: true,
                    remote_playback: true,
                },
                has_paid_program: false,
                viewer_count: 1,
                program_present: null,
                program_following: null,
            }),
        ];
        vi.spyOn(channelsStore, 'update').mockImplementation(async () => {
            mocks.channelsUpdate();
        });
    });

    it('parses watch routes and builds target locations accurately', () => {
        expect(isWatchRoute({ name: 'TV Watch', path: '/tv/watch/gr011' })).toBe(true);
        expect(isWatchRoute({ name: 'Videos Watch', path: '/videos/watch/42' })).toBe(true);
        expect(isWatchRoute({ name: 'TimeTable', path: '/timetable/' })).toBe(false);

        expect(parsePlaybackTargetFromRoute({
            name: 'TV Watch',
            path: '/tv/watch/gr011',
            fullPath: '/tv/watch/gr011',
            params: { display_channel_id: 'gr011' },
            query: {},
        })).toEqual({
            target: { mode: 'Live', display_channel_id: 'gr011' },
            has_explicit_seek: false,
        });

        expect(parsePlaybackTargetFromRoute({
            name: 'Videos Watch',
            path: '/videos/watch/42',
            fullPath: '/videos/watch/42?playback_position=125&source=offline',
            params: { video_id: '42' },
            query: { playback_position: '125', source: 'offline' },
        })).toEqual({
            target: {
                mode: 'Video',
                video_id: 42,
                source: 'offline',
                seek_seconds: 125,
                is_url_playback_position: true,
            },
            has_explicit_seek: true,
        });

        expect(buildWatchRouteLocation({ mode: 'Live', display_channel_id: 'gr011' })).toEqual({ path: '/tv/watch/gr011' });
        expect(buildWatchRouteLocation({ mode: 'Video', video_id: 42, source: 'offline' })).toEqual({
            path: '/videos/watch/42',
            query: { source: 'offline' },
        });
    });

    it('minimizes without destroying PlayerController and expands the same channel seamlessly', async () => {
        const session = new PlaybackSessionController();
        const router = createMockRouter('/tv/watch/gr011');
        session.setRouter(router);
        session.recordBrowsePath('/timetable/');

        const playerStore = usePlayerStore();
        const channelsStore = useChannelsStore();

        await session.openTarget({ mode: 'Live', display_channel_id: 'gr011' }, { presentation: 'expanded' });
        expect(mocks.controllerInstances).toHaveLength(1);
        expect(playerStore.is_expanded).toBe(true);
        expect(channelsStore.display_channel_id).toBe('gr011');

        await session.minimizeAndNavigate();
        expect(playerStore.is_mini).toBe(true);
        expect(mocks.controllerInstances[0].dispose).not.toHaveBeenCalled();
        expect(mocks.controllerInstances[0].hideSettingPanel).toHaveBeenCalledTimes(1);
        expect(router.push).toHaveBeenCalledWith('/timetable/');

        // Re-opening the exact same channel expands without tearing down PlayerController
        await session.openTarget({ mode: 'Live', display_channel_id: 'gr011' }, { presentation: 'expanded' });
        expect(playerStore.is_expanded).toBe(true);
        expect(mocks.controllerInstances).toHaveLength(1);
        expect(mocks.controllerInstances[0].dispose).not.toHaveBeenCalled();

        await session.stop();
        expect(mocks.controllerInstances[0].dispose).toHaveBeenCalledTimes(1);
        expect(playerStore.is_watching).toBe(false);
        expect(playerStore.presentation).toBe('hidden');
        expect(channelsStore.display_channel_id).toBe('gr000');
    });

    it('switches channels in mini mode without navigating the router away from the browse page', async () => {
        const session = new PlaybackSessionController();
        const router = createMockRouter('/timetable/');
        session.setRouter(router);

        const playerStore = usePlayerStore();
        await session.openTarget({ mode: 'Live', display_channel_id: 'gr011' }, { presentation: 'mini' });
        expect(mocks.controllerInstances).toHaveLength(1);

        await session.switchLiveChannel('gr021');
        expect(router.push).not.toHaveBeenCalled();
        expect(playerStore.is_mini).toBe(true);
        expect(playerStore.playback_target).toEqual({ mode: 'Live', display_channel_id: 'gr021' });
        expect(mocks.controllerInstances[0].dispose).toHaveBeenCalledTimes(1);
        expect(mocks.controllerInstances).toHaveLength(2);

        await session.stop();
    });

    it('seeks in place when re-opening the same video with an explicit seek timestamp', async () => {
        const session = new PlaybackSessionController();
        const playerStore = usePlayerStore();
        const seekEvents: number[] = [];
        playerStore.event_emitter.on('SeekRequest', (event) => seekEvents.push(event.playback_position));

        await session.openTarget({ mode: 'Video', video_id: 42 }, { presentation: 'expanded' });
        expect(mocks.controllerInstances).toHaveLength(1);

        session.minimize();
        expect(playerStore.is_mini).toBe(true);

        await session.openTarget(
            { mode: 'Video', video_id: 42, seek_seconds: 320, is_url_playback_position: true },
            { presentation: 'expanded', force_seek: true },
        );
        expect(playerStore.is_expanded).toBe(true);
        expect(mocks.controllerInstances).toHaveLength(1);
        expect(seekEvents).toEqual([320]);

        await session.stop();
    });

    it('switches cleanly from Live to Video and resets display_channel_id', async () => {
        const session = new PlaybackSessionController();
        const playerStore = usePlayerStore();
        const channelsStore = useChannelsStore();

        await session.openTarget({ mode: 'Live', display_channel_id: 'gr011' }, { presentation: 'mini' });
        expect(channelsStore.display_channel_id).toBe('gr011');

        await session.openTarget({ mode: 'Video', video_id: 42 }, { presentation: 'expanded' });
        expect(channelsStore.display_channel_id).toBe('gr000');
        expect(playerStore.playback_mode).toBe('Video');
        expect(playerStore.is_expanded).toBe(true);
        expect(mocks.controllerInstances).toHaveLength(2);
        expect(mocks.controllerInstances[0].dispose).toHaveBeenCalledTimes(1);
        expect(mocks.controllerInstances[1].mode).toBe('Video');

        await session.stop();
    });

    it('keeps miniplayer when navigating to another program only if mini_player_keep_minimized_on_switch is enabled', async () => {
        const session = new PlaybackSessionController();
        const router = createMockRouter('/tv/');
        session.attachRouter(router);

        const playerStore = usePlayerStore();
        const settingsStore = useSettingsStore();
        const guard = router.beforeEachGuards[0];

        await session.openTarget({ mode: 'Live', display_channel_id: 'gr011' }, { presentation: 'mini' });
        const fromBrowse = { name: 'TV Home', path: '/tv/', fullPath: '/tv/', params: {}, query: {} };
        const toOtherChannel = {
            name: 'TV Watch',
            path: '/tv/watch/gr021',
            fullPath: '/tv/watch/gr021',
            params: { display_channel_id: 'gr021' },
            query: {},
        };
        const toSameChannel = {
            name: 'TV Watch',
            path: '/tv/watch/gr011',
            fullPath: '/tv/watch/gr011',
            params: { display_channel_id: 'gr011' },
            query: {},
        };

        // Default (false): allow navigation so clicking another channel expands to full watch screen
        expect(settingsStore.settings.mini_player_keep_minimized_on_switch).toBe(false);
        expect(guard(toOtherChannel, fromBrowse)).toBe(true);

        // Enabled (true): clicking another channel cancels route navigation and switches in-place in miniplayer
        settingsStore.settings.mini_player_keep_minimized_on_switch = true;
        expect(guard(toOtherChannel, fromBrowse)).toBe(false);
        await vi.waitFor(() => {
            expect(playerStore.playback_target).toEqual({ mode: 'Live', display_channel_id: 'gr021' });
        });
        expect(playerStore.is_mini).toBe(true);

        // Clicking the currently playing channel (gr021) still allows navigation to expand
        expect(guard(toOtherChannel, fromBrowse)).toBe(true);
        // Clicking gr011 again stays in miniplayer
        expect(guard(toSameChannel, fromBrowse)).toBe(false);

        // Remote playback selected: always defer to beforeResolve remote forwarding
        settingsStore.settings.selected_remote_device_id = 'tv-1';
        expect(guard(toOtherChannel, fromBrowse)).toBe(true);

        await session.stop();
    });
});
