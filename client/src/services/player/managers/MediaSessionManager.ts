

import DPlayer from 'dplayer';

import playbackSession from '@/services/player/PlaybackSessionController';
import PlayerManager from '@/services/player/PlayerManager';
import Videos, { type IRecordedProgram } from '@/services/Videos';
import useChannelsStore from '@/stores/ChannelsStore';
import usePlayerStore from '@/stores/PlayerStore';
import Utils from '@/utils';


/**
 * MediaSession API を使いメディア通知を管理する PlayerManager
 */
class MediaSessionManager implements PlayerManager {

    // ユーザー操作により DPlayer 側で画質が切り替わった際、この PlayerManager の再起動が必要かどうかを PlayerController に示す値
    public readonly restart_required_when_quality_switched = false;

    // DPlayer のインスタンス
    // 設計上コンストラクタ以降で変更すべきでないため readonly にしている
    private readonly player: DPlayer;

    // 再生モード (Live: ライブ視聴, Video: ビデオ視聴)
    private readonly playback_mode: 'Live' | 'Video';

    // 破棄済みかどうか
    private destroyed = false;

    // 再生中の録画番組に対する前後のシリーズ番組キャッシュ
    private adjacent_episodes_cache: {
        video_id: number;
        previous: IRecordedProgram | null;
        next: IRecordedProgram | null;
    } | null = null;
    private adjacent_episodes_promise: Promise<{
        previous: IRecordedProgram | null;
        next: IRecordedProgram | null;
    }> | null = null;

    /**
     * コンストラクタ
     * @param player DPlayer のインスタンス
     * @param playback_mode 再生モード (Live: ライブ視聴, Video: ビデオ視聴)
     */
    constructor(player: DPlayer, playback_mode: 'Live' | 'Video') {
        this.player = player;
        this.playback_mode = playback_mode;
    }


    /**
     * MediaSession 情報をブラウザに登録する
     * 再生中のチャンネル情報・番組情報・録画番組情報が変更された場合は、一度破棄してから再度実行する必要がある
     */
    public async init(): Promise<void> {
        const channels_store = useChannelsStore();
        const player_store = usePlayerStore();

        // MediaSession API がサポートされていない場合は何もしない
        if (('mediaSession' in navigator) === false) {
            console.log('[MediaSessionManager] Initialized. (MediaSession API is not supported.)');
            return;
        }

        // 破棄済みかどうかのフラグを下ろす
        this.destroyed = false;

        // MediaSession API を使い、メディア通知の表示をカスタマイズ

        // アートワークとして表示するアイコン
        // ライブ視聴では KonomiTV のアイコンを、録画再生ではサムネイルを設定する
        const artwork = (this.playback_mode === 'Live') ? [
            {src: '/assets/images/icons/icon-maskable-192px.png', sizes: '192x192', type: 'image/png'},
            {src: '/assets/images/icons/icon-maskable-512px.png', sizes: '512x512', type: 'image/png'},
        ] : [
            {src: Videos.getThumbnailURL(player_store.recorded_program), sizes: '480x270', type: 'image/webp'},
        ];

        // メディア通知の表示をカスタマイズ
        // ライブ視聴: 番組タイトル・チャンネル名・アイコンを表示
        if (this.playback_mode === 'Live') {
            navigator.mediaSession.metadata = new MediaMetadata({
                title: channels_store.channel.current.program_present?.title ?? '放送休止',
                artist: channels_store.channel.current.name,
                artwork: artwork,
            });
        // ビデオ視聴: 番組タイトル・シリーズタイトル・サムネイルを表示
        // シリーズタイトルが取得できていない場合は番組タイトルが代わりに設定される
        } else {
            navigator.mediaSession.metadata = new MediaMetadata({
                title: player_store.recorded_program.title,
                artist: player_store.recorded_program.series_title ?? player_store.recorded_program.title,
                artwork: artwork,
            });
        }

        // 再生速度や再生位置が変更された際に MediaSession の情報を更新する
        // ライブ視聴時は再生位置自体が無限なので何も起こらない
        this.player.on('ratechange', this.updateMediaSessionPositionState.bind(this));
        this.player.on('seeking', this.updateMediaSessionPositionState.bind(this));
        this.player.on('seeked', this.updateMediaSessionPositionState.bind(this));

        // メディア通知上のボタンが押されたときのイベント
        // 再生
        navigator.mediaSession.setActionHandler('play', () => this.player?.play());
        // 停止
        navigator.mediaSession.setActionHandler('pause', () => this.player?.pause());
        // 前/次の再生位置にシーク (ビデオ視聴時のみ)
        if (this.playback_mode === 'Video') {
            // 前の再生位置にシーク
            navigator.mediaSession.setActionHandler('seekbackward', (details) => {
                const seek_offset = details.seekOffset ?? 10;  // デフォルト: 10 秒早戻し
                this.player.seek(this.player.video.currentTime - seek_offset);
            });
            // 次の再生位置にシーク
            navigator.mediaSession.setActionHandler('seekforward', (details) => {
                const seek_offset = details.seekOffset ?? 10;  // デフォルト: 10 秒早送り
                this.player.seek(this.player.video.currentTime + seek_offset);
            });
            // イベントで渡された再生位置にシーク
            navigator.mediaSession.setActionHandler('seekto', (details) => {
                this.player.seek(details.seekTime!);
            });
        }
        // 前のトラックに移動
        navigator.mediaSession.setActionHandler('previoustrack', async () => {
            // ライブ視聴: 前のチャンネルに切り替え
            if (this.playback_mode === 'Live') {
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: channels_store.channel.previous.program_present?.title ?? '放送休止',
                    artist: channels_store.channel.previous.name,
                    artwork: artwork,
                });
                // 前のチャンネルに切り替え (ミニプレイヤー中は閲覧ページを維持したまま切り替え)
                await playbackSession.switchLiveChannel(channels_store.channel.previous.display_channel_id);
            // ビデオ視聴: シリーズ番組の前の話数に切り替え
            } else {
                const previous_program = await this.getAdjacentEpisode('previous');
                if (this.destroyed === true || previous_program === null) {
                    return;
                }
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: previous_program.title,
                    artist: previous_program.series_title ?? previous_program.title,
                    artwork: [{src: Videos.getThumbnailURL(previous_program), sizes: '480x270', type: 'image/webp'}],
                });
                await playbackSession.switchVideo(previous_program.id);
            }
        });
        // 次のトラックに移動
        navigator.mediaSession.setActionHandler('nexttrack', async () => {  // 次のチャンネルに切り替え
            // ライブ視聴: 次のチャンネルに切り替え
            if (this.playback_mode === 'Live') {
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: channels_store.channel.next.program_present?.title ?? '放送休止',
                    artist: channels_store.channel.next.name,
                    artwork: artwork,
                });
                // 次のチャンネルに切り替え (ミニプレイヤー中は閲覧ページを維持したまま切り替え)
                await playbackSession.switchLiveChannel(channels_store.channel.next.display_channel_id);
            // ビデオ視聴: シリーズ番組の次の話数に切り替え
            } else {
                const next_program = await this.getAdjacentEpisode('next');
                if (this.destroyed === true || next_program === null) {
                    return;
                }
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: next_program.title,
                    artist: next_program.series_title ?? next_program.title,
                    artwork: [{src: Videos.getThumbnailURL(next_program), sizes: '480x270', type: 'image/webp'}],
                });
                await playbackSession.switchVideo(next_program.id);
            }
        });
        // Picture-in-Picture モードに切り替える (Chrome 120 以降のみ対応)
        // これによりブラウザのメディアコントロールから Document Picture-in-Picture を開始できるようになる
        // ref: https://developer.chrome.com/blog/automatic-picture-in-picture
        try {
            (navigator.mediaSession as any).setActionHandler('enterpictureinpicture', async () => {
                // DocumentPiPManager が正常に初期化されていれば HTMLVideoElement.requestPictureInPicture() に注入したフックにより
                // 映像のみの Picture-in-Picture の代わりに Document Picture-in-Picture が開始される
                // Document Picture-in-Picture API がサポートされていない場合は通常の Picture-in-Picture が開始される
                this.player.video.requestPictureInPicture();
            });
        } catch (error) {
            console.log('[MediaSessionManager] The enterpictureinpicture action is not yet supported.');
        }

        console.log('[MediaSessionManager] Initialized.');
    }


    /**
     * 再生中の録画番組に対する前後のシリーズ番組を取得する
     * @param direction 取得方向 ('previous': 前の話数, 'next': 次の話数)
     * @returns 前後の録画番組 (見つからない場合は null)
     */
    private async getAdjacentEpisode(direction: 'previous' | 'next'): Promise<IRecordedProgram | null> {
        const player_store = usePlayerStore();
        const current_program = player_store.recorded_program;
        if (!current_program || current_program.id < 0 || player_store.is_offline_playback === true) {
            return null;
        }

        if (this.adjacent_episodes_cache !== null && this.adjacent_episodes_cache.video_id === current_program.id) {
            return direction === 'previous' ? this.adjacent_episodes_cache.previous : this.adjacent_episodes_cache.next;
        }

        if (this.adjacent_episodes_promise === null) {
            const target_video_id = current_program.id;
            this.adjacent_episodes_promise = (async () => {
                const episodes: IRecordedProgram[] = [];
                const seen_ids = new Set<number>();
                let page = 1;
                let total = Infinity;
                let current_index = -1;

                while (episodes.length < total) {
                    const result = await Videos.fetchRelatedVideos(target_video_id, 'strict', false, 'asc', page);
                    if (result === null || result.recorded_programs.length === 0) {
                        break;
                    }
                    total = result.total;
                    for (const program of result.recorded_programs) {
                        if (seen_ids.has(program.id)) {
                            continue;
                        }
                        seen_ids.add(program.id);
                        episodes.push(program);
                    }
                    current_index = episodes.findIndex((program) => program.id === target_video_id);
                    // 現在再生中の話数が見つかり、かつ次の話数も取得済みであれば以降のページ取得は不要
                    if (current_index !== -1 && (current_index < episodes.length - 1 || episodes.length >= total)) {
                        break;
                    }
                    page += 1;
                }

                const adjacent = current_index === -1 ? {
                    previous: null,
                    next: null,
                } : {
                    previous: current_index > 0 ? episodes[current_index - 1] : null,
                    next: current_index < episodes.length - 1 ? episodes[current_index + 1] : null,
                };
                if (this.destroyed === false) {
                    this.adjacent_episodes_cache = {
                        video_id: target_video_id,
                        ...adjacent,
                    };
                }
                return adjacent;
            })().finally(() => {
                this.adjacent_episodes_promise = null;
            });
        }

        const adjacent = await this.adjacent_episodes_promise;
        return direction === 'previous' ? adjacent.previous : adjacent.next;
    }


    /**
     * メディア通知上の再生位置を更新する
     */
    private updateMediaSessionPositionState(): void {

        // 破棄済みなら何もしない
        // DPlayer に登録したイベントから破棄後のタイミングでこのメソッドが呼ばれる可能性がなくもないので、念のため
        if (this.destroyed === true) {
            return;
        }

        if ('setPositionState' in navigator.mediaSession) {
            // ビデオ視聴のみ
            if (this.playback_mode === 'Video') {
                // 画質切り替え直後の ratechange は、メタデータ取得前で動画長が NaN のまま発火することがある
                // MediaSession は NaN を受け付けないため、動画長が確定した後のイベントで再生位置を更新する
                if (Number.isFinite(this.player.video.duration) === false) {
                    return;
                }
                navigator.mediaSession.setPositionState({
                    // 現在の動画の長さ
                    duration: this.player.video.duration,
                    // 現在の動画の再生速度
                    playbackRate: this.player.video.playbackRate,
                    // 現在の動画の再生位置
                    position: this.player.video.currentTime,
                });
            }
        }
    }


    /**
     * MediaSession 情報をブラウザから削除する
     */
    public async destroy(): Promise<void> {

        // MediaSession API がサポートされていない場合は何もしない
        if (('mediaSession' in navigator) === false) {
            console.log('[MediaSessionManager] Destroyed. (MediaSession API is not supported.)');
            return;
        }

        // DPlayer からイベントを削除
        this.player.off('ratechange', this.updateMediaSessionPositionState.bind(this));
        this.player.off('seeking', this.updateMediaSessionPositionState.bind(this));
        this.player.off('seeked', this.updateMediaSessionPositionState.bind(this));

        // MediaSession API を使い、メディア通知の表示をリセット
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.setActionHandler('play', null);
        navigator.mediaSession.setActionHandler('pause', null);
        navigator.mediaSession.setActionHandler('seekbackward', null);
        navigator.mediaSession.setActionHandler('seekforward', null);
        navigator.mediaSession.setActionHandler('previoustrack', null);
        navigator.mediaSession.setActionHandler('nexttrack', null);
        try {
            (navigator.mediaSession as any).setActionHandler('enterpictureinpicture', null);
        } catch (error) {
            // 何もしない
        }
        if ('setPositionState' in navigator.mediaSession) {
            // Safari ではなぜかエラーになるので実行しない
            if (Utils.isSafari() === false) {
                navigator.mediaSession.setPositionState({});  // 空のオブジェクトを渡して状態をリセット
            }
        }

        // 破棄済みかどうかのフラグを立てる
        this.destroyed = true;
        this.adjacent_episodes_cache = null;
        this.adjacent_episodes_promise = null;

        console.log('[MediaSessionManager] Destroyed.');
    }
}

export default MediaSessionManager;
