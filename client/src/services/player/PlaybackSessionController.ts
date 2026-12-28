import { nextTick } from 'vue';

import type PlayerController from '@/services/player/PlayerController';
import type { RouteLocationNormalizedLoaded, RouteLocationRaw, Router } from 'vue-router';

import Message from '@/message';
import OfflineVideos from '@/services/OfflineVideos';
import Videos from '@/services/Videos';
import useChannelsStore from '@/stores/ChannelsStore';
import usePlayerStore, { type PlaybackTarget, type PlayerPresentation } from '@/stores/PlayerStore';
import useSettingsStore from '@/stores/SettingsStore';
import Utils from '@/utils';


const RECORDING_METADATA_REFRESH_INTERVAL = 30 * 1000;

export type OpenTargetOptions = {
    presentation?: Exclude<PlayerPresentation, 'hidden'>;
    force?: boolean;
    zapping?: boolean;
    force_seek?: boolean;
};

type RouteLike = Pick<RouteLocationNormalizedLoaded, 'name' | 'path' | 'fullPath' | 'params' | 'query'>;

export function isWatchRoute(route: Pick<RouteLocationNormalizedLoaded, 'name' | 'path'>): boolean {
    return route.name === 'TV Watch' || route.name === 'Videos Watch' ||
        route.path.startsWith('/tv/watch/') || route.path.startsWith('/videos/watch/');
}

function parseNonNegativeNumberQuery(value: unknown): number | null {
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw !== 'string' || raw.trim() === '') return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function parsePlaybackTargetFromRoute(route: RouteLike): {
    target: PlaybackTarget | null;
    has_explicit_seek: boolean;
} {
    if (route.name === 'TV Watch') {
        const display_channel_id = route.params.display_channel_id;
        if (typeof display_channel_id !== 'string' || display_channel_id.length === 0) {
            return { target: null, has_explicit_seek: false };
        }
        return {
            target: {
                mode: 'Live',
                display_channel_id,
            },
            has_explicit_seek: false,
        };
    }

    if (route.name === 'Videos Watch') {
        const video_id_text = route.params.video_id;
        if (typeof video_id_text !== 'string' || /^[1-9]\d*$/.test(video_id_text) === false) {
            return { target: null, has_explicit_seek: false };
        }
        const video_id = Number(video_id_text);
        const seek_t = parseNonNegativeNumberQuery(route.query?.t);
        const seek_playback_position = parseNonNegativeNumberQuery(route.query?.playback_position);
        const seek_seconds = seek_t ?? seek_playback_position;
        const is_url_playback_position = seek_t === null && seek_playback_position !== null;
        return {
            target: {
                mode: 'Video',
                video_id,
                source: route.query?.source === 'offline' ? 'offline' : undefined,
                seek_seconds,
                is_url_playback_position,
            },
            has_explicit_seek: seek_seconds !== null,
        };
    }

    return { target: null, has_explicit_seek: false };
}

export function buildWatchRouteLocation(target: PlaybackTarget): RouteLocationRaw {
    if (target.mode === 'Live') {
        return { path: `/tv/watch/${target.display_channel_id}` };
    }
    const query: Record<string, string> = {};
    if (target.source === 'offline') {
        query.source = 'offline';
    }
    return {
        path: `/videos/watch/${target.video_id}`,
        query: Object.keys(query).length > 0 ? query : undefined,
    };
}

function isSamePlaybackTarget(a: PlaybackTarget | null, b: PlaybackTarget): boolean {
    if (a === null || a.mode !== b.mode) return false;
    if (a.mode === 'Live' && b.mode === 'Live') {
        return a.display_channel_id === b.display_channel_id;
    }
    if (a.mode === 'Video' && b.mode === 'Video') {
        return a.video_id === b.video_id && (a.source ?? undefined) === (b.source ?? undefined);
    }
    return false;
}


/**
 * 視聴ルートコンポーネント (views/TV/Watch.vue, views/Videos/Watch.vue) から独立して
 * PlayerController と付随タイマーのライフサイクルを所有するシングルトンコントローラー。
 *
 * ルーティングは「この番組をフル視聴画面で開く / 別ページへ移動したらミニプレイヤーへ縮小する」
 * という意図の同期だけを担当し、再生セッションそのものはアプリ全体で1つだけ生存し続ける。
 */
export class PlaybackSessionController {

    private player_controller: PlayerController | null = null;
    private player_destruction: Promise<void> = Promise.resolve();
    private live_auto_refresh_acquired = false;
    private live_zapping_timeout_id: number | null = null;
    private recording_metadata_refresh_timer: number | null = null;
    private playback_generation = 0;
    private router: Router | null = null;
    private is_expanding_navigation = false;

    /**
     * ルーターを登録する (テストや直接呼び出し用)
     */
    public setRouter(router: Router): void {
        this.router = router;
    }

    /**
     * ルーターを接続し、視聴ルートへの遷移・離脱を再生セッションへ同期する
     * main.ts から app.use(router) の前に1回だけ呼び出す
     */
    public attachRouter(router: Router): void {
        this.router = router;

        // ミニプレイヤー表示中に別番組リンクをクリックした際、設定がオンなら遷移せずミニプレイヤー内で切り替える
        router.beforeEach((to, from) => {
            if (this.is_expanding_navigation === true) {
                return true;
            }
            if (!isWatchRoute(to) || isWatchRoute(from)) {
                return true;
            }
            const settings_store = useSettingsStore();
            // Komorebi テレビが選択されている間は既存のリモート再生転送 (beforeResolve) を優先する
            if (settings_store.settings.selected_remote_device_id !== null) {
                return true;
            }
            if (settings_store.settings.mini_player_keep_minimized_on_switch !== true) {
                return true;
            }
            const player_store = usePlayerStore();
            if (player_store.is_mini !== true) {
                return true;
            }

            const { target, has_explicit_seek } = parsePlaybackTargetFromRoute(to);
            if (target === null) {
                return true;
            }
            // 現在ミニプレイヤーで再生中の同じ番組を (シーク指定なしで) もう一度選んだときは、そのまま通常視聴へ展開する
            if (isSamePlaybackTarget(player_store.playback_target, target) && has_explicit_seek === false) {
                return true;
            }

            void this.openTarget(target, {
                presentation: 'mini',
                force_seek: has_explicit_seek,
            });
            return false;
        });

        router.afterEach((to, from, failure) => {
            if (failure) {
                return;
            }

            if (isWatchRoute(to)) {
                if (!isWatchRoute(from) && from.matched.length > 0) {
                    this.recordBrowsePath(from.fullPath);
                }
                void this.openFromRoute(to, { presentation: 'expanded' });
                return;
            }

            if (isWatchRoute(from)) {
                this.minimize();
            }
        });
    }

    /**
     * 視聴ルート以外の遷移元を記録し、ミニプレイヤー縮小時の戻り先として保持する
     */
    public recordBrowsePath(full_path: string): void {
        if (full_path.startsWith('/tv/watch/') || full_path.startsWith('/videos/watch/')) {
            return;
        }
        const player_store = usePlayerStore();
        player_store.last_browse_path = full_path;
    }

    /**
     * ルート遷移の完了に合わせて視聴セッションを開く
     */
    public async openFromRoute(route: RouteLike, options: OpenTargetOptions = {}): Promise<void> {
        const { target, has_explicit_seek } = parsePlaybackTargetFromRoute(route);
        if (target === null) {
            await this.stop();
            await this.router?.push({ path: '/not-found/' });
            return;
        }
        await this.openTarget(target, {
            presentation: options.presentation ?? 'expanded',
            force: options.force,
            zapping: options.zapping,
            force_seek: options.force_seek ?? has_explicit_seek,
        });
    }

    /**
     * 指定されたターゲットで再生セッションを開始・切り替え・再展開する
     */
    public async openTarget(target: PlaybackTarget, options: OpenTargetOptions = {}): Promise<void> {
        const player_store = usePlayerStore();
        const channels_store = useChannelsStore();
        const presentation: Exclude<PlayerPresentation, 'hidden'> = options.presentation ?? 'expanded';

        // すでに同じターゲットを再生中の場合は PlayerController を作り直さず、表示形態だけを切り替える
        if (
            options.force !== true &&
            player_store.is_watching === true &&
            this.player_controller !== null &&
            isSamePlaybackTarget(player_store.playback_target, target)
        ) {
            player_store.presentation = presentation;
            if (
                target.mode === 'Video' &&
                options.force_seek === true &&
                target.seek_seconds !== null &&
                target.seek_seconds !== undefined
            ) {
                const max_duration = player_store.recorded_program.recorded_video.duration;
                const clamped = max_duration > 0 ? Math.min(target.seek_seconds, max_duration) : target.seek_seconds;
                player_store.event_emitter.emit('SeekRequest', { playback_position: clamped });
            }
            return;
        }

        const was_watching = player_store.is_watching;
        const previous_mode = player_store.playback_target?.mode ?? null;
        const is_zapping = options.zapping === true || player_store.is_zapping === true;

        // 既存の再生セッションとタイマーを破棄する
        const destroy_promise = this.destroyCurrentPlayer();
        const generation = this.playback_generation;

        if (was_watching === false) {
            player_store.startWatching(target, presentation);
        } else if (previous_mode !== target.mode) {
            if (previous_mode === 'Live') {
                channels_store.display_channel_id = 'gr000';
            }
            player_store.resetForModeSwitch(target, presentation);
        } else {
            player_store.playback_target = target;
            player_store.presentation = presentation;
        }

        if (target.mode === 'Live') {
            channels_store.display_channel_id = target.display_channel_id;
            const startLive = () => {
                if (generation !== this.playback_generation) return;
                void this.initializeLive(target, generation, options.force === true);
            };

            // ザッピング（「前/次のチャンネル」ボタン or 上下キーショートカット）によるチャンネル移動時のみ、
            // 0.5 秒だけ待ってから新しい再生セッションを初期化する
            if (was_watching === true && previous_mode === 'Live' && is_zapping === true) {
                player_store.is_zapping = false;
                if (this.live_zapping_timeout_id !== null) {
                    window.clearTimeout(this.live_zapping_timeout_id);
                }
                this.live_zapping_timeout_id = window.setTimeout(() => {
                    this.live_zapping_timeout_id = null;
                    void destroy_promise.then(startLive);
                }, 0.5 * 1000);
            } else {
                await destroy_promise;
                if (generation !== this.playback_generation) return;
                await this.initializeLive(target, generation, options.force === true);
            }
            return;
        }

        await destroy_promise;
        if (generation !== this.playback_generation) return;
        await this.initializeVideo(target, generation);
    }

    /**
     * フル視聴画面からミニプレイヤー表示へ縮小する (再生セッションは維持する)
     */
    public minimize(): void {
        const player_store = usePlayerStore();
        if (player_store.is_watching === false) return;

        // フルスクリーン中なら解除してから縮小する (document.body のフルスクリーンが一覧ページへ残るのを防ぐ)
        if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
            void document.exitFullscreen().catch(() => undefined);
        }

        this.player_controller?.hideSettingPanel();
        player_store.is_player_setting_panel_open = false;
        player_store.shortcut_key_modal = false;
        player_store.lshaped_screen_crop_settings_modal = false;
        player_store.twitter_zoom_capture_modal = false;
        player_store.presentation = 'mini';
    }

    /**
     * ミニプレイヤーへ縮小し、直前の通常ページ (なければ一覧ページ) へ戻る
     */
    public async minimizeAndNavigate(): Promise<void> {
        const player_store = usePlayerStore();
        if (player_store.is_watching === false) return;

        const fallback_path = player_store.playback_target?.mode === 'Video' ? '/videos/' : '/tv/';
        const destination = player_store.last_browse_path &&
            !player_store.last_browse_path.startsWith('/tv/watch/') &&
            !player_store.last_browse_path.startsWith('/videos/watch/')
            ? player_store.last_browse_path
            : fallback_path;

        this.minimize();
        if (this.router !== null && isWatchRoute(this.router.currentRoute.value)) {
            await this.router.push(destination);
        }
    }

    /**
     * ミニプレイヤーからフル視聴画面へ展開する (URL も現在の再生対象に同期する)
     */
    public async expand(): Promise<void> {
        const player_store = usePlayerStore();
        const target = player_store.playback_target;
        if (player_store.is_watching === false || target === null) return;

        player_store.presentation = 'expanded';
        if (this.router === null) return;

        const target_location = buildWatchRouteLocation(target);
        const resolved = this.router.resolve(target_location);
        if (this.router.currentRoute.value.fullPath !== resolved.fullPath) {
            this.is_expanding_navigation = true;
            try {
                await this.router.push(target_location);
            } finally {
                this.is_expanding_navigation = false;
            }
        }
    }

    /**
     * ライブチャンネルを切り替える。
     * 通常視聴中は URL も更新し、ミニプレイヤー表示中は閲覧中のページを維持したまま中身だけ切り替える。
     */
    public async switchLiveChannel(display_channel_id: string, options: { zapping?: boolean } = {}): Promise<void> {
        const player_store = usePlayerStore();
        if (options.zapping === true) {
            player_store.is_zapping = true;
        }
        if (player_store.presentation === 'mini') {
            await this.openTarget(
                { mode: 'Live', display_channel_id },
                { presentation: 'mini', zapping: options.zapping },
            );
            return;
        }
        if (this.router !== null) {
            await this.router.push({ path: `/tv/watch/${display_channel_id}` });
        } else {
            await this.openTarget(
                { mode: 'Live', display_channel_id },
                { presentation: 'expanded', zapping: options.zapping },
            );
        }
    }

    /**
     * 録画番組を切り替える。
     * 通常視聴中は URL も更新し、ミニプレイヤー表示中は閲覧中のページを維持したまま中身だけ切り替える。
     */
    public async switchVideo(video_id: number): Promise<void> {
        const player_store = usePlayerStore();
        if (player_store.presentation === 'mini') {
            await this.openTarget(
                { mode: 'Video', video_id },
                { presentation: 'mini' },
            );
            return;
        }
        if (this.router !== null) {
            await this.router.push({ path: `/videos/watch/${video_id}` });
        } else {
            await this.openTarget(
                { mode: 'Video', video_id },
                { presentation: 'expanded' },
            );
        }
    }

    /**
     * 再生セッションを完全に停止し、PlayerController・ストリーム・ストアをすべて解放する
     */
    public async stop(): Promise<void> {
        const player_store = usePlayerStore();
        const channels_store = useChannelsStore();

        if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
            void document.exitFullscreen().catch(() => undefined);
        }

        const has_active_controller = this.player_controller !== null;
        await this.destroyCurrentPlayer();

        if (channels_store && typeof channels_store.display_channel_id === 'string') {
            channels_store.display_channel_id = 'gr000';
        }
        if (has_active_controller || player_store.is_watching === true) {
            player_store.stopWatching?.();
        }
    }

    public togglePlayPause(): void {
        this.player_controller?.togglePlayPause();
    }

    public toggleMute(): void {
        this.player_controller?.toggleMute();
    }

    public seekRelative(delta_seconds: number): void {
        this.player_controller?.seekRelative(delta_seconds);
    }

    public syncLive(): void {
        this.player_controller?.syncLive();
    }

    public async retryCurrentTarget(): Promise<void> {
        const player_store = usePlayerStore();
        const target = player_store.playback_target;
        if (target === null) {
            return;
        }
        await this.openTarget(target, {
            presentation: player_store.presentation === 'mini' ? 'mini' : 'expanded',
            force: true,
        });
    }

    private isGenerationActive(generation: number): boolean {
        return generation === this.playback_generation && usePlayerStore().is_watching === true;
    }

    private async initializeLive(
        target: Extract<PlaybackTarget, { mode: 'Live' }>,
        generation: number,
        force: boolean,
    ): Promise<void> {
        const channels_store = useChannelsStore();
        const player_store = usePlayerStore();
        const channel_id = target.display_channel_id;

        await this.player_destruction;
        await nextTick();
        if (!this.isGenerationActive(generation)) return;

        player_store.is_loading = true;
        player_store.is_video_buffering = true;

        // ChannelsStore の共有 30 秒ポーラーを購読して TV ホーム画面との二重ポーリングを防ぐ
        if (this.live_auto_refresh_acquired === false) {
            channels_store.acquireAutoRefresh();
            this.live_auto_refresh_acquired = true;
        }

        await channels_store.update(force, channel_id.startsWith('jellyfin-') ? 'Jellyfin' : 'Broadcast');
        if (!this.isGenerationActive(generation) || channels_store.display_channel_id !== channel_id) {
            return;
        }

        if (channels_store.channel.current.name === 'チャンネル情報取得エラー') {
            if (channel_id.startsWith('jellyfin-')) {
                const reason = channels_store.source_errors.IPTV ?? '接続を確認してください。';
                Message.error(`チャンネル情報を取得できませんでした。${reason} 再試行してください。 [LIVE_CHANNEL_UNAVAILABLE]`);
                player_store.is_loading = false;
                player_store.is_video_buffering = false;
                return;
            }
            await Utils.sleep(3);
            if (!this.isGenerationActive(generation)) return;
            const was_expanded = player_store.presentation === 'expanded';
            await this.stop();
            if (was_expanded) {
                await this.router?.push({ path: '/not-found/' });
            }
            return;
        }

        if (channels_store.channel.current.id === 'NID0-SID0') {
            return;
        }

        // PlayerController (DPlayer / hls.js / mpegts.js / web-bml 等) は実際に視聴開始する時点で遅延ロードする
        const { default: PlayerControllerClass } = await import('@/services/player/PlayerController');
        // WatchShell / Watch の DOM が確実にマウントされた状態で DPlayer を初期化する
        await nextTick();
        if (!this.isGenerationActive(generation)) return;

        const controller = new PlayerControllerClass('Live');
        this.player_controller = controller;
        await controller.init();
    }

    private async initializeVideo(
        target: Extract<PlaybackTarget, { mode: 'Video' }>,
        generation: number,
    ): Promise<void> {
        const player_store = usePlayerStore();
        const video_id = target.video_id;

        await this.player_destruction;
        await nextTick();
        if (!this.isGenerationActive(generation)) return;

        player_store.video_load_error = null;
        let offline_video = target.source === 'offline' ? await OfflineVideos.getVideo(video_id) : null;
        let recorded_program = offline_video?.program ?? null;
        if (recorded_program === null) {
            try {
                recorded_program = await Videos.fetchVideo(video_id);
            } catch (error) {
                offline_video = await OfflineVideos.getVideo(video_id);
                recorded_program = offline_video?.program ?? null;
                if (recorded_program === null) {
                    console.warn('[PlaybackSessionController] Failed to fetch recorded program. Keep current route.', error);
                    player_store.is_loading = false;
                    player_store.is_video_buffering = false;
                    player_store.video_load_error = '録画番組の情報を取得できませんでした。通信状況やサーバーの状態を確認してから、もう一度お試しください。 [VIDEO_FETCH_FAILED]';
                    return;
                }
            }
        }
        if (recorded_program === null && offline_video === null) {
            offline_video = await OfflineVideos.getVideo(video_id);
            recorded_program = offline_video?.program ?? null;
        }
        if (recorded_program === null) {
            const was_expanded = player_store.presentation === 'expanded';
            await this.stop();
            if (was_expanded) {
                await this.router?.push({ path: '/not-found/' });
            }
            return;
        }

        if (!this.isGenerationActive(generation)) return;

        player_store.recorded_program = recorded_program;
        player_store.is_offline_playback = offline_video !== null;
        player_store.offline_video = offline_video;
        player_store.video_duration = recorded_program.recorded_video.duration;

        const seek_seconds = target.seek_seconds !== null && target.seek_seconds !== undefined
            ? Math.min(target.seek_seconds, recorded_program.recorded_video.duration)
            : null;

        const { default: PlayerControllerClass } = await import('@/services/player/PlayerController');
        await nextTick();
        if (!this.isGenerationActive(generation)) return;

        const controller = new PlayerControllerClass('Video');
        this.player_controller = controller;
        await controller.init({
            default_quality: null,
            playback_rate: null,
            seek_seconds,
            is_url_playback_position: target.is_url_playback_position === true,
        });

        if (!this.isGenerationActive(generation)) return;

        // HLS の再生位置は維持したまま、録画中だけ詳細 API の実メディア時長をストアへ反映する
        if (recorded_program.recorded_video.status === 'Recording' && offline_video === null) {
            let is_metadata_refresh_in_flight = false;
            this.recording_metadata_refresh_timer = window.setInterval(async () => {
                if (is_metadata_refresh_in_flight === true) return;
                is_metadata_refresh_in_flight = true;
                try {
                    const refreshed_program = await Videos.fetchVideo(video_id);
                    if (
                        refreshed_program === null ||
                        generation !== this.playback_generation ||
                        player_store.recorded_program.id !== video_id
                    ) {
                        return;
                    }
                    player_store.recorded_program = refreshed_program;
                    player_store.video_duration = refreshed_program.recorded_video.duration;
                    if (refreshed_program.recorded_video.status !== 'Recording' && this.recording_metadata_refresh_timer !== null) {
                        window.clearInterval(this.recording_metadata_refresh_timer);
                        this.recording_metadata_refresh_timer = null;
                    }
                } catch (error) {
                    console.warn('[PlaybackSessionController] Failed to refresh recording metadata.', error);
                } finally {
                    is_metadata_refresh_in_flight = false;
                }
            }, RECORDING_METADATA_REFRESH_INTERVAL);
        }
    }

    private clearTimers(): void {
        if (this.live_zapping_timeout_id !== null) {
            window.clearTimeout(this.live_zapping_timeout_id);
            this.live_zapping_timeout_id = null;
        }
        if (this.live_auto_refresh_acquired === true) {
            useChannelsStore().releaseAutoRefresh();
            this.live_auto_refresh_acquired = false;
        }
        if (this.recording_metadata_refresh_timer !== null) {
            window.clearInterval(this.recording_metadata_refresh_timer);
            this.recording_metadata_refresh_timer = null;
        }
    }

    private async destroyCurrentPlayer(): Promise<void> {
        ++this.playback_generation;
        this.clearTimers();

        if (this.player_controller !== null) {
            const controller = this.player_controller;
            this.player_controller = null;
            this.player_destruction = this.player_destruction.then(() => controller.dispose());
        }
        await this.player_destruction;
    }
}

const playbackSession = new PlaybackSessionController();
export default playbackSession;
