import { afterEach, describe, expect, it, vi } from 'vitest';

import type DPlayer from 'dplayer';

import router from '@/router';
import MediaSessionManager from '@/services/player/managers/MediaSessionManager';
import Videos, { type IRecordedProgram } from '@/services/Videos';


const playerStoreMock = {
    is_offline_playback: false,
    recorded_program: {
        id: 1,
        title: '録画',
        series_title: null,
        recorded_video: {thumbnail_info: null},
    } as unknown as IRecordedProgram,
};

vi.mock('@/router', () => ({default: {push: vi.fn()}}));
vi.mock('@/stores/ChannelsStore', () => ({default: () => ({})}));
vi.mock('@/stores/PlayerStore', () => ({default: () => playerStoreMock}));
vi.mock('@/utils', () => ({default: {api_base_url: '/api', isSafari: () => true}}));

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    playerStoreMock.is_offline_playback = false;
    playerStoreMock.recorded_program = {
        id: 1,
        title: '録画',
        series_title: null,
        recorded_video: {thumbnail_info: null},
    } as unknown as IRecordedProgram;
});

describe('MediaSession metadata readiness', () => {
    it('ignores unknown duration, updates after metadata, and ignores teardown events', async () => {
        const setPositionState = vi.fn();
        vi.stubGlobal('navigator', {mediaSession: {setPositionState, setActionHandler: vi.fn()}});
        vi.stubGlobal('MediaMetadata', class {});
        const handlers = new Map<string, () => void>();
        const video = {duration: NaN, currentTime: 12, playbackRate: 1};
        const player = {video, on: (event: string, callback: () => void) => handlers.set(event, callback), off: vi.fn()} as unknown as DPlayer;
        const manager = new MediaSessionManager(player, 'Video');
        await manager.init();
        handlers.get('ratechange')?.();
        video.duration = Infinity;
        handlers.get('seeking')?.();
        expect(setPositionState).not.toHaveBeenCalled();
        video.duration = 120;
        handlers.get('seeked')?.();
        expect(setPositionState).toHaveBeenCalledWith({duration: 120, playbackRate: 1, position: 12});
        await manager.destroy();
        handlers.get('seeked')?.();
        expect(setPositionState).toHaveBeenCalledTimes(1);
    });
});

describe('MediaSession video episode skip', () => {
    it('navigates to previous and next series episodes when previoustrack/nexttrack are triggered', async () => {
        const actionHandlers = new Map<string, () => Promise<void> | void>();
        const mediaSessionMock = {
            metadata: null as unknown,
            setPositionState: vi.fn(),
            setActionHandler: vi.fn((action: string, handler: (() => Promise<void> | void) | null) => {
                if (handler !== null) {
                    actionHandlers.set(action, handler);
                }
            }),
        };
        vi.stubGlobal('navigator', {mediaSession: mediaSessionMock});
        vi.stubGlobal('MediaMetadata', class {
            constructor(public initData: unknown) {}
        });

        playerStoreMock.recorded_program = {
            id: 20,
            title: '第2話',
            series_title: 'テストシリーズ',
            recorded_video: {thumbnail_info: null},
        } as unknown as IRecordedProgram;
        const fetchRelatedSpy = vi.spyOn(Videos, 'fetchRelatedVideos').mockResolvedValue({
            total: 3,
            recorded_programs: [
                {id: 10, title: '第1話', series_title: 'テストシリーズ', recorded_video: {thumbnail_info: null}} as unknown as IRecordedProgram,
                {id: 20, title: '第2話', series_title: 'テストシリーズ', recorded_video: {thumbnail_info: null}} as unknown as IRecordedProgram,
                {id: 30, title: '第3話', series_title: 'テストシリーズ', recorded_video: {thumbnail_info: null}} as unknown as IRecordedProgram,
            ],
        });
        const routerPushMock = vi.mocked(router.push).mockResolvedValue(undefined);

        const player = {video: {duration: 120, currentTime: 0, playbackRate: 1}, on: vi.fn(), off: vi.fn()} as unknown as DPlayer;
        const manager = new MediaSessionManager(player, 'Video');
        await manager.init();

        await actionHandlers.get('previoustrack')?.();
        expect(routerPushMock).toHaveBeenCalledWith({path: '/videos/watch/10'});

        await actionHandlers.get('nexttrack')?.();
        expect(routerPushMock).toHaveBeenCalledWith({path: '/videos/watch/30'});
        expect(fetchRelatedSpy).toHaveBeenCalledTimes(1);

        await manager.destroy();
    });
});
