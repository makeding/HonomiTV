
import assert from 'assert';

import DPlayer, { DPlayerType } from 'dplayer';
import Hls from 'hls.js';
import { Mpeg2TsPlayer } from 'mpeg2toh264/player';
import { Deinterlacer, probeDecoder, supportsDeinterlace, type DecoderProbe } from 'mpeg2toh264/yadif';
import mpegts from 'mpegts.js';
import { nextTick, watch } from 'vue';

import APIClient from '@/services/APIClient';
import { usesHonoLinkTransport } from '@/services/HonoLink';
import OfflineVideos from '@/services/OfflineVideos';
import CustomBufferController from '@/services/player/CustomBufferController';
import LivePlaybackSession, { type ILivePlaybackSession } from '@/services/player/LivePlaybackSession';
import CaptureManager from '@/services/player/managers/CaptureManager';
import DocumentPiPManager from '@/services/player/managers/DocumentPiPManager';
import KeyboardShortcutManager from '@/services/player/managers/KeyboardShortcutManager';
import LiveCommentManager from '@/services/player/managers/LiveCommentManager';
import LiveDataBroadcastingManager from '@/services/player/managers/LiveDataBroadcastingManager';
import LiveEventManager from '@/services/player/managers/LiveEventManager';
import LiveHistoryManager from '@/services/player/managers/LiveHistoryManager';
import LiveSessionPlaybackManager from '@/services/player/managers/LiveSessionPlaybackManager';
import MediaSessionManager from '@/services/player/managers/MediaSessionManager';
import RecordedCMSkipManager from '@/services/player/managers/RecordedCMSkipManager';
import TLVDataBroadcastingManager from '@/services/player/managers/TLVDataBroadcastingManager';
import playbackSession from '@/services/player/PlaybackSessionController';
import {
    buildLiveOriginalMPEG2Quality,
    buildRecordedOriginalMPEG2Quality,
    MPEG2TOH264_PASSTHROUGH,
    shouldForceLiveSync,
    shouldKeepVideoStreamAlive,
    shouldShowNativeHLSWarning,
} from '@/services/player/PlayerBackendPolicy';
import { applyInitialPlaybackPosition } from '@/services/player/PlayerInitialPlayback';
import PlayerManager from '@/services/player/PlayerManager';
import TLVPlaybackNotification from '@/services/player/TLVPlaybackNotification';
import Settings from '@/services/Settings';
import Videos, { type IJikkyoComments } from '@/services/Videos';
import useChannelsStore from '@/stores/ChannelsStore';
import usePlayerStore from '@/stores/PlayerStore';
import useSettingsStore, { LiveStreamingQuality, LIVE_STREAMING_QUALITIES, VideoStreamingQuality, VIDEO_STREAMING_QUALITIES } from '@/stores/SettingsStore';
import useUserStore from '@/stores/UserStore';
import Utils, { dayjs, PlayerUtils } from '@/utils';


// デバイスのデコーダーが自動でのデインタレースに対応しているかを取得
// この判定はデバイス単位で不変のため、初回ロード時に1回だけ実行して共有する
const is_yadif_supported = supportsDeinterlace();  // WebGL2 で Deinterlacer を構築できるかを取得
let decoder_deinterlace_probe_result: DecoderProbe | null = null;
const decoder_deinterlace_probe_promise: Promise<DecoderProbe | null> = (async () => {
    // WebGL2 を利用できない端末では YADIF Deinterlacer を構築できないため、デコーダーの出力をそのまま表示する
    if (is_yadif_supported === false) {
        console.debug('[PlayerController] Decoder deinterlace probe:', {
            deinterlaces: null,
            survives: null,
            tookMs: 0,
            error: 'WebGL2 Deinterlacer is not supported.',
        });
        return null;
    }

    // 実際にデコーダーを通した結果の画素を図り、自動デインタレースに対応しているデバイスかを特定する
    decoder_deinterlace_probe_result = await probeDecoder();
    console.debug('[PlayerController] Decoder deinterlace probe:', decoder_deinterlace_probe_result);
    return decoder_deinterlace_probe_result;
})();


/**
 * 動画プレイヤーである DPlayer に関連するロジックを丸ごとラップするクラスで、再生系ロジックの中核を担う
 * DPlayer の初期化後は DPlayer が発行するイベントなどに合わせ、各イベントハンドラーや PlayerManager を管理する
 *
 * このクラスはコンストラクタで指定されたチャンネル or 録画番組の再生に責任を持つ
 * await destroy() 後に再度 await init() すると、コンストラクタに渡したのと同じチャンネル or 録画番組のプレイヤーを再起動できる
 * 再生対象が他のチャンネル or 録画番組に切り替えられた際は、既存の PlayerController を破棄し、新たに PlayerController を作り直す必要がある
 * 実装上、このクラスのインスタンスは必ずアプリケーション上で1つだけ存在するように実装する必要がある
 */
class PlayerController {

    // ライブ視聴: 低遅延モードオンでの再生バッファ (秒単位)
    // 0.9 秒程度余裕を持たせる
    private static readonly LIVE_PLAYBACK_BUFFER_SECONDS_LOW_LATENCY = 0.9;

    // ライブ視聴: 低遅延モードオフでの再生バッファ (秒単位)
    // 4 秒程度の遅延を許容する
    private static readonly LIVE_PLAYBACK_BUFFER_SECONDS = 4.0;

    // ライブ視聴: Raw TLV 向けの再生開始待ちバッファ (秒単位)
    // TLV/MMT の境界端数は demuxer 自身が保持できるため、低遅延時は大きな IO stash を置かず
    // CRA から音声を含む再生可能範囲が短く揃う分だけ待つ。
    private static readonly LIVE_TLV_PLAYBACK_BUFFER_SECONDS = 0.75;

    // 何秒視聴したら視聴履歴に追加するかの閾値 (秒)
    private static readonly WATCHED_HISTORY_THRESHOLD_SECONDS = 30;

    // 視聴履歴の更新間隔 (秒)
    private static readonly WATCHED_HISTORY_UPDATE_INTERVAL = 10;

    // 元ストリームを再エンコードせずに再生する特殊な画質の表示名
    private static readonly PASSTHROUGH_PRIMARY_QUALITY_NAME = 'TLV パススルー';
    private static readonly MMT_HLS_QUALITY_NAME = 'HLS (オリジナル)';
    private static readonly MPEGTS_PASSTHROUGH_QUALITY_NAME = 'MPEG-TS パススルー';
    private static readonly PASSTHROUGH_LEGACY_QUALITY_NAMES = [
        'Raw MMTS',
        'TLV パススルー',
        'TLV パススルー（降雨対応）',
        'TLV パススルー（降雨放送）',
    ];

    // DPlayer のインスタンス
    private player: DPlayer | null = null;

    // このインスタンスが所有するライブセッションと初期化世代。切り替え後の応答は再利用しない。
    private readonly live_session = new LivePlaybackSession();
    private live_session_info: ILivePlaybackSession | null = null;
    private live_session_required = false;
    private initialization_generation = 0;
    private disposed = false;

    // 初期化中の外部字幕確認を退出時に中止し、旧世代の応答を新しいプレイヤーへ渡さない。
    private subtitle_discovery_abort_controller: AbortController | null = null;
    private readonly display_channel_id: string;

    // それぞれの PlayerManager のインスタンスのリスト
    private player_managers: PlayerManager[] = [];

    // 再生モード (Live: ライブ視聴, Video: ビデオ視聴)
    private readonly playback_mode: 'Live' | 'Video';

    // 画質プロファイル (Wi-Fi 回線時 / モバイル回線時)
    // デフォルトは自動判定だが、ユーザーによって手動変更されうる
    private quality_profile_type: 'Wi-Fi' | 'Cellular';

    // ライブ視聴: mpegts.js のバッファ詰まり対策で定期的に強制シークするインターバルをキャンセルする関数
    private live_force_seek_interval_timer_cancel: (() => void) | null = null;

    // ビデオ視聴: ビデオストリームのアクティブ状態を維持するために Keep-Alive API にリクエストを送るインターバルのキャンセルする関数
    private video_keep_alive_interval_timer_cancel: (() => void) | null = null;

    // ビデオ視聴: 通信失敗時の保存版への切り替えが重複して走っているか
    private is_offline_fallback_in_progress = false;

    // setupPlayerContainerResizeHandler() で利用する ResizeObserver
    // 保持しておかないと disconnect() で ResizeObserver を止められない
    private player_container_resize_observer: ResizeObserver | null = null;

    // setControlDisplayTimer() で利用するタイマー ID
    // 保持しておかないと clearTimeout() でタイマーを止められない
    private player_control_ui_hide_timer_id: number = 0;

    // 視聴履歴に追加すべきかを判断するためのタイムアウトの ID
    private watched_history_threshold_timer_id: number = 0;

    // 再生時間軸の登録だけを解除する関数。同期リクエスト自体は既存の設定同期が所有する。
    private history_progress_source_cleanup: (() => void) | null = null;

    // Screen Wake Lock API の WakeLockSentinel のインスタンス
    // 確保した起動ロックを解放するために保持しておく必要がある
    // Screen Wake Lock API がサポートされていない場合やリクエストに失敗した場合は null になる
    private screen_wake_lock: WakeLockSentinel | null = null;

    // 共有の RomSound AudioContext と AudioBuffer (初回再生時のみ遅延生成して AudioContext リークと起動時の 14 連続 WAV 取得を防ぐ)
    private static shared_romsounds_context: AudioContext | null = null;
    private static shared_romsounds_buffers: AudioBuffer[] = [];
    private static shared_romsounds_load_promise: Promise<void> | null = null;

    private static async ensureRomSoundsLoaded(): Promise<{ context: AudioContext; buffers: AudioBuffer[] } | null> {
        if (typeof AudioContext === 'undefined') {
            return null;
        }
        if (PlayerController.shared_romsounds_context === null) {
            PlayerController.shared_romsounds_context = new AudioContext();
        }
        const context = PlayerController.shared_romsounds_context;
        if (PlayerController.shared_romsounds_load_promise === null) {
            PlayerController.shared_romsounds_load_promise = (async () => {
                const decoded = await Promise.all(
                    Array.from({ length: 14 }, async (_, offset) => {
                        const romsound_url = `/assets/romsounds/${(offset + 1).toString().padStart(2, '0')}.wav`;
                        const romsound_response = await APIClient.get<ArrayBuffer>(romsound_url, {
                            baseURL: '',
                            responseType: 'arraybuffer',
                        });
                        if (romsound_response.type !== 'success') {
                            return null;
                        }
                        try {
                            return await context.decodeAudioData(romsound_response.data);
                        } catch {
                            return null;
                        }
                    }),
                );
                PlayerController.shared_romsounds_buffers = decoded.filter((buffer): buffer is AudioBuffer => buffer !== null);
            })().catch(() => {
                PlayerController.shared_romsounds_load_promise = null;
            });
        }
        await PlayerController.shared_romsounds_load_promise;
        return { context, buffers: PlayerController.shared_romsounds_buffers };
    }

    // L字画面のクロップ設定で使うウォッチャーを保持する配列
    private lshaped_screen_crop_watchers: (() => void)[] = [];

    // 録画ファイル自体が HEVC でエンコードされているかどうか
    // HEVC 録画ファイルの場合、再エンコードなしで配信するため、モバイル回線向け画質スイッチを ON 状態で表示する
    private is_source_hevc = false;

    // 破棄中かどうか
    // 破棄中は destroy() が呼ばれても何もしない
    private destroying = false;

    // 破棄済みかどうか
    private destroyed = false;

    // ライブ再生開始時の一時ミュートを、保存済みミュートと区別するフラグ
    // 一時ミュートで発火した volumechange を、ユーザー操作として保存しないために使う
    private is_live_startup_temporary_muted = false;

    // TLV の通常/降雨映像が切り替わった直後に発生した MSE / Native error を、
    // 予期された切り替え由来として扱い PlayerController の自動再起動を抑止する期限
    private ignore_tlv_video_switch_error_until = 0;

    // ユーザーが選択した MMT/TLV 音声 packet_id
    // DPlayer の音声 UI は primary/secondary 前提のため、TLV では packet_id を PlayerController 側で保持する
    private tlv_preferred_audio_packet_id: number | null = null;

    // tlvdemux に選択を要求済みの MMT/TLV 音声 packet_id
    // トラック一覧の再通知で設定表示が巻き戻るのを防ぐために使う
    private tlv_selected_audio_packet_id_override: number | null = null;

    // DPlayer 標準の音声選択チェックアイコン
    // TLV のトラック列挙で項目を作り直しても、初期 DOM から取得した SVG を保持し続ける。
    private tlv_audio_check_icon_html: string | null = null;

    // DPlayer の TLV 障害イベントを DPlayer 左下の notice に集約し、
    // 同一再生世代で重複する破損・致命的エラー通知を抑止する。
    private readonly tlv_playback_notification = new TLVPlaybackNotification();


    /**
     * コンストラクタ
     * 実際の DPlayer の初期化処理は await init() で行われる
     */
    constructor(playback_mode: 'Live' | 'Video') {

        // 再生モードをセット
        this.playback_mode = playback_mode;
        this.display_channel_id = useChannelsStore().display_channel_id;

        const player_store = usePlayerStore();
        if (player_store.selected_quality_profile_type !== null) {
            // 視聴画面内で手動変更済みなら、プレイヤー再作成後もその選択を使う
            // 視聴画面を離れると PlayerStore.reset() で null に戻り、次回は回線種別から選び直す
            this.quality_profile_type = player_store.selected_quality_profile_type;
        } else {
            // 手動変更がない場合は、現在の回線種別から画質プロファイルを選ぶ
            // Wi-Fi 回線の場合や回線種別を取得できなかった場合は、Wi-Fi 向けの画質プロファイルを使う
            const network_circuit_type = PlayerUtils.getNetworkCircuitType();
            if (network_circuit_type === 'Cellular') {
                this.quality_profile_type = 'Cellular';
            } else {
                this.quality_profile_type = 'Wi-Fi';
            }
        }
    }


    /**
     * 現在の画質プロファイルタイプに応じた画質プロファイル
     */
    private get quality_profile(): {
        tv_streaming_quality: LiveStreamingQuality;
        tv_data_saver_mode: boolean;
        tv_low_latency_mode: boolean;
        tv_24fps_mode: boolean;
        video_streaming_quality: VideoStreamingQuality;
        video_data_saver_mode: boolean;
        video_24fps_mode: boolean;
    } {
        const settings_store = useSettingsStore();
        // モバイル回線向けの画質プロファイルを返す
        if (this.quality_profile_type === 'Cellular') {
            return {
                tv_streaming_quality: settings_store.settings.tv_streaming_quality_cellular,
                tv_data_saver_mode: settings_store.settings.tv_data_saver_mode_cellular,
                tv_low_latency_mode: settings_store.settings.tv_low_latency_mode_cellular,
                tv_24fps_mode: settings_store.settings.tv_24fps_mode_cellular,
                video_streaming_quality: settings_store.settings.video_streaming_quality_cellular,
                video_data_saver_mode: settings_store.settings.video_data_saver_mode_cellular,
                video_24fps_mode: settings_store.settings.video_24fps_mode_cellular,
            };
        // Wi-Fi 回線向けの画質プロファイルを返す
        } else {
            return {
                tv_streaming_quality: settings_store.settings.tv_streaming_quality,
                tv_data_saver_mode: settings_store.settings.tv_data_saver_mode,
                tv_low_latency_mode: settings_store.settings.tv_low_latency_mode,
                tv_24fps_mode: settings_store.settings.tv_24fps_mode,
                video_streaming_quality: settings_store.settings.video_streaming_quality,
                video_data_saver_mode: settings_store.settings.video_data_saver_mode,
                video_24fps_mode: settings_store.settings.video_24fps_mode,
            };
        }
    }


    /**
     * ライブ視聴: 許容する HTMLMediaElement の内部再生バッファの秒数
     */
    private get live_playback_buffer_seconds(): number {
        // 低遅延モードであれば低遅延向けの再生バッファを、そうでなければ通常の再生バッファ (秒単位)
        let live_playback_buffer_seconds = this.quality_profile.tv_low_latency_mode ?
            PlayerController.LIVE_PLAYBACK_BUFFER_SECONDS_LOW_LATENCY : PlayerController.LIVE_PLAYBACK_BUFFER_SECONDS;
        // Safari の Media Source Extensions API の実装はどうもバッファの揺らぎが大きい (?) ようなので、バッファ詰まり対策で
        // さらに 0.3 秒程度余裕を持たせる
        if (Utils.isSafari() === true) {
            live_playback_buffer_seconds += 0.3;
        }
        return live_playback_buffer_seconds;
    }


    /**
     * ライブ視聴: 現在選択中の画質に応じた再生開始待ちバッファ
     */
    private get current_live_playback_buffer_seconds(): number {
        // Raw MMTS は低遅延より安定性を優先し、通常 MPEG-TS より大きいバッファを使う
        if (this.player?.quality?.type === 'tlv') {
            return PlayerController.LIVE_TLV_PLAYBACK_BUFFER_SECONDS;
        }
        return this.live_playback_buffer_seconds;
    }


    /**
     * DPlayer と PlayerManager を初期化し、再生準備を行う
     */
    public async init(options: {
        default_quality: string | null;
        playback_rate: number | null;
        seek_seconds: number | null;
        is_url_playback_position?: boolean;
    } = {default_quality: null, playback_rate: null, seek_seconds: null}): Promise<void> {
        if (this.disposed) return;
        const generation = ++this.initialization_generation;
        const player_store = usePlayerStore();
        try {
            await this.initialize(options, generation);
        } catch (error) {
            if (generation !== this.initialization_generation) return;
            if (this.playback_mode !== 'Live') {
                await this.destroy();
                throw error;
            }
            if (useChannelsStore().display_channel_id !== this.display_channel_id) return;
            await this.live_session.close();
            const reason = error instanceof Error ? error.message : '再生の初期化に失敗しました。 [LIVE_INIT_FAILED]';
            this.player?.notice(reason, -1, undefined, '#FF6F6A');
            player_store.is_loading = false;
            player_store.is_video_buffering = false;
        }
    }


    /**
     * 現在の世代だけに DPlayer と対応する管理機能を割り当てる。
     * @param options 既存プレイヤーの再開情報
     * @param generation 初期化開始時の世代
     */
    private async initialize(options: {
        default_quality: string | null;
        playback_rate: number | null;
        seek_seconds: number | null;
        is_url_playback_position?: boolean;
    } = {
        default_quality: null,
        playback_rate: null,
        seek_seconds: null,
    }, generation: number): Promise<void> {
        const channels_store = useChannelsStore();
        const player_store = usePlayerStore();
        const settings_store = useSettingsStore();
        console.log('\u001b[31m[PlayerController] Initializing...');

        // 破棄済みかどうかのフラグを下ろす
        this.destroyed = false;
        this.is_live_startup_temporary_muted = false;
        this.ignore_tlv_video_switch_error_until = 0;
        this.tlv_selected_audio_packet_id_override = null;
        this.is_offline_fallback_in_progress = false;
        this.tlv_playback_notification.reset();

        // PlayerStore にプレイヤーを初期化したことを通知する
        // 実際にはこの時点ではプレイヤーの初期化は完了していないが、PlayerController.init() を実行したことが通知されることが重要
        // ライブ視聴かつザッピングを経てチャンネルが確定した場合、破棄を遅らせていた以前の PlayerController に紐づく
        // KeyboardShortcutManager がこのタイミングで破棄される
        player_store.is_player_initialized = true;

        // 放送 SSE の有無にかかわらず、セッション作成待ちから既存の読み込み背景を表示する。
        if (this.playback_mode === 'Live') {
            player_store.background_url = PlayerUtils.generatePlayerBackgroundURL();
            player_store.is_background_display = true;
            player_store.is_loading = true;
            player_store.is_video_buffering = true;
        }

        // 録画再生時は埋め込み字幕がない番組向けの同名 WebVTT 有無確認を、他初期化と並行して先行開始しておく
        let webvtt_subtitle_probe_promise: Promise<string | undefined> | null = null;
        if (this.playback_mode === 'Video' && player_store.is_offline_playback === false) {
            const subtitle_path = `/videos/${player_store.recorded_program.id}/subtitles/webvtt`;
            const abort_controller = new AbortController();
            this.subtitle_discovery_abort_controller = abort_controller;
            webvtt_subtitle_probe_promise = APIClient.request<void>({
                method: 'HEAD',
                url: subtitle_path,
                signal: abort_controller.signal,
                timeout: 1500,
                validateStatus: (status) => status === 200 || status === 404,
            }).then((response) => {
                if (this.subtitle_discovery_abort_controller === abort_controller) {
                    this.subtitle_discovery_abort_controller = null;
                }
                return response.type === 'success' && response.status === 200
                    ? Utils.api_base_url + subtitle_path
                    : undefined;
            }).catch(() => {
                if (this.subtitle_discovery_abort_controller === abort_controller) {
                    this.subtitle_discovery_abort_controller = null;
                }
                return undefined;
            });
        }

        // ブラウザが H.265 / HEVC の再生に対応しているとき、以下の条件で H.265 / HEVC で再生する:
        // 1. 通信節約モードが有効な場合
        // 2. 録画ファイル自体が HEVC でエンコードされている場合（再エンコードなしでの配信が可能なため）
        let is_hevc_playback = false;
        // 録画ファイルが HEVC でエンコードされているかどうかを判定してインスタンス変数に保存
        this.is_source_hevc = this.playback_mode === 'Video' &&
            player_store.recorded_program.recorded_video.video_codec === 'H.265';
        if (PlayerUtils.isHEVCVideoSupported() &&
            ((this.playback_mode === 'Live' && this.quality_profile.tv_data_saver_mode === true) ||
             (this.playback_mode === 'Video' && (this.quality_profile.video_data_saver_mode === true || this.is_source_hevc)))) {
            // 通信節約モード設定または録画ファイルの编碼形式に従う
            is_hevc_playback = true;
            if (this.is_source_hevc) {
                console.log('[PlayerController] Source video is HEVC encoded, using HEVC playback');
            }
        }

        // HEVC 10bit は通信節約モード中の対応環境にだけ透過的に要求する
        // MediaCapabilities で滑らかに再生できると判断できない場合は、通常の HEVC 8bit に留めて互換性を優先する
        const is_hevc_10bit_playback = is_hevc_playback === true && await PlayerUtils.isHEVC10bitVideoSupported();
        if (generation !== this.initialization_generation) return;

        // セッション対応チャンネルは共通 API で開く。応答待ちの退出も所有権を失わず解放する。
        let session_open_error: string | null = null;
        this.live_session_required = this.playback_mode === 'Live' && channels_store.channel.current.capabilities.live_stream_session;
        if (this.live_session_required) {
            try {
                this.live_session_info = await this.live_session.open(this.display_channel_id);
            } catch (error) {
                // 失敗時も DPlayer のコントロールと通知を作り、既存の再起動操作を利用する。
                session_open_error = error instanceof Error ? error.message : 'ライブ再生を開始できませんでした。';
            }
            if (generation !== this.initialization_generation || this.disposed) return;
            if (this.live_session_info === null && session_open_error === null) return;
            player_store.live_comment_init_failed_message = 'このチャンネルは実況コメントに対応していません。';
        }

        // 再エンコード済みの MPEG-TS 録画は、ブラウザが元コーデックを再生できる場合だけ FFmpeg stream copy を利用できる
        // 録画中・インターレース・映像構成切り替えありのファイルは、固定 HLS セグメントへ安全に分割できないため対象外にする
        const recorded_video = this.playback_mode === 'Video' ? player_store.recorded_program.recorded_video : null;
        const is_mpegts_passthrough_available = recorded_video !== null &&
            recorded_video.status === 'Recorded' &&
            recorded_video.container_format === 'MPEG-TS' &&
            recorded_video.video_scan_type === 'Progressive' &&
            recorded_video.has_video_stream_changes === false &&
            (
                (
                    recorded_video.video_codec === 'H.264' &&
                    recorded_video.video_codec_profile !== 'High 10'
                ) ||
                (
                    recorded_video.video_codec === 'H.265' &&
                    is_hevc_playback === true &&
                    (
                        recorded_video.video_codec_profile !== 'Main 10' ||
                        is_hevc_10bit_playback === true
                    )
                )
            );

        // 現行 mpegts.js には Worker 内の HEVC 対応を確認する API がないため、
        // HEVC 再生時だけ Worker を無効化し、未検証の Worker 経路へ入らないようにする。
        const is_hevc_video_supported_in_worker = false;

        // HonoLink の Service Worker は fetch 元の clientId に DataChannel の要求を返す。
        // 直結時は MSE とトランスマクサーの両方を接続を所有する Window で動かす。
        const use_mpegts_worker = !usesHonoLinkTransport();

        // WebGL2 がサポートされていて、かつデバイスが自動デインタレースに対応していない場合は、
        // mpeg2toh264 で再生する際に YADIF Deinterlacer を有効にする
        // 万が一 decoder_deinterlace_probe_result がまだ取得できていない場合は、安全側に倒すために false が入る
        const is_yadif_enabled = is_yadif_supported === true &&
            decoder_deinterlace_probe_result?.deinterlaces !== true;

        // 文字スーパーの表示設定
        // ライブ視聴とビデオ視聴で設定キーが異なる
        const is_show_superimpose = this.playback_mode === 'Live' ?
            settings_store.settings.tv_show_superimpose : settings_store.settings.video_show_superimpose;

        // 録画中の録画番組を再生しているかどうか
        // 通常の録画番組と同じ Video モードで再生するが、HLS プレイリストは録画ファイルの伸長に合わせて更新される。
        // 末尾でループ再生すると 0 秒へ戻ってしまうため、追っかけ再生中だけはループ機能を強制的に無効化する。
        const is_recording_chase_playback = this.playback_mode === 'Video' &&
            player_store.recorded_program.recorded_video.status === 'Recording';

        // シーク秒数が指定されていない（初回ロード時）は、視聴履歴があればその位置から再生を開始する
        // 視聴履歴がなければ設定に応じてファイルの先頭、または録画開始マージン + 2秒から再生する
        // 番組の開始時刻を選んだときに2秒プラスしているのは、実際の放送波では EPG (EIT[p/f]) の変更より
        // 2〜4秒後に実際に番組が切り替わる場合が多いため。この誤差は放送局や TOT 精度によっておそらく異なるので、
        // 本編の最初が削れないように2秒のプラスに留めている
        // seek_seconds はこの後 DPlayer を初期化した後の初回シーク時に参照される
        let seek_seconds = options.seek_seconds;
        let is_initial_video_playback_without_history = false;
        // URL で指定された再生位置から再生を始めるか (視聴履歴からの再開と区別し、続きからの通知を視聴履歴のときだけ出すため)
        let is_url_playback_position = options.is_url_playback_position === true;
        if (seek_seconds === null) {
            if (this.playback_mode === 'Video') {
                const history = settings_store.settings.watched_history.find(
                    history => history.video_id === player_store.recorded_program.id
                );
                // URL で再生位置 (録画ファイルの先頭からの秒数) が指定されたときは、視聴履歴より優先してその位置から再生を開始する
                // キャプチャの「この場面から再生」などから使う (通常視聴ルート表示中のみフォールバック参照)
                const is_video_watch_location = window.location.pathname.startsWith('/videos/watch/');
                const url_params = is_video_watch_location ? new URLSearchParams(window.location.search) : null;
                const playback_position = url_params !== null ? Number(url_params.get('playback_position')) : NaN;
                if (url_params !== null && url_params.has('playback_position') && Number.isFinite(playback_position)) {
                    seek_seconds = Math.max(0, playback_position);
                    is_url_playback_position = true;
                    console.log(`\u001b[31m[PlayerController] Seeking to ${seek_seconds} seconds. (URL Playback Position)`);
                } else if (history) {
                    seek_seconds = history.last_playback_position;
                    console.log(`\u001b[31m[PlayerController] Seeking to ${seek_seconds} seconds. (Watched History)`);
                } else {
                    seek_seconds = settings_store.settings.video_playback_start_position === 'FileStart' ?
                        0 : player_store.recorded_program.recording_start_margin + 2;
                    is_initial_video_playback_without_history = true;
                    const playback_start_position_label = settings_store.settings.video_playback_start_position === 'FileStart' ?
                        'File Start' : 'Recording Start Margin + 2';
                    console.log(`\u001b[31m[PlayerController] Seeking to ${seek_seconds} seconds. (${playback_start_position_label})`);
                }
            } else {
                // ライブ再生時は使わない値だが、型エラー回避のために 0 を設定
                seek_seconds = 0;
            }
        }

        // 視聴履歴のない新規再生だけは、初期位置が CM 内ならロード開始前に CM 終了位置へ補正する。
        // 視聴履歴・画質切り替え・プレイヤー再起動からの位置復元は、ユーザーが見ていた位置を優先する。
        if (
            this.playback_mode === 'Video' &&
            is_initial_video_playback_without_history === true &&
            settings_store.settings.video_playback_start_position === 'ProgramStart' &&
            settings_store.settings.video_auto_skip_cm === true
        ) {
            const cm_skip_target = RecordedCMSkipManager.getInitialSkipTarget(
                seek_seconds,
                player_store.recorded_program.recorded_video.cm_sections,
                player_store.recorded_program.recorded_video.duration,
            );
            if (cm_skip_target !== null) {
                seek_seconds = cm_skip_target;
                console.log(`\u001b[31m[PlayerController] Seeking to ${seek_seconds} seconds. (Initial CM Auto Skip)`);
            }
        }
        // 上の分岐を抜けた時点で必ず number になっている。TLV の初回再生だけ実際の開始位置を 0 秒へ変更するため、
        // 元のオプションとは別の変数で保持し、コメント初期化などの非同期コールバックからも安全に参照できるようにする。
        const initial_playback_position_seconds: number = seek_seconds;

        // この時点で LocalStorage に dplayer-danmaku-opacity キーが存在しなければ、コメントの透明度の既定値を設定する
        // DPlayer のデフォルトは 1.0 (全表示) だが映像が見づらくなるため、0.5 に設定する
        if (localStorage.getItem('dplayer-danmaku-opacity') === null) {
            localStorage.setItem('dplayer-danmaku-opacity', '0.5');
        }

        // CM 区間からハイライトマーカーを作成する
        // 実際のシークバー上の CM 区間ハイライト描画は DPlayer 初期化後に renderCMSeekbarSections() で行う
        const highlights: Array<{text: string, time: number}> = [];
        if (this.playback_mode === 'Video' && player_store.recorded_program?.recorded_video?.cm_sections) {
            const cm_sections = player_store.recorded_program.recorded_video.cm_sections;
            const videoDuration = player_store.recorded_program.recorded_video.duration;
            const endThreshold = videoDuration - 2;

            for (const section of cm_sections) {
                // CM 開始位置に「CM」マーカーを追加（動画終了2秒以内は除外）
                if (section.start_time <= endThreshold) {
                    highlights.push({
                        text: 'CM',
                        time: section.start_time
                    });
                }

                // CM 終了位置に「本編」マーカーを追加（動画終了2秒以内は除外）
                if (section.end_time <= endThreshold) {
                    highlights.push({
                        text: '本編',
                        time: section.end_time
                    });
                }
            }
            console.log('\u001b[31m[PlayerController] Added CM section markers:', highlights);
        }

        // DPlayer が mpegts.js / hls.js / mpeg2toh264 を検出できるように、実行時ライブラリを window 直下へ公開する
        (window as any).mpegts = mpegts;
        (window as any).Hls = Hls;
        Object.assign(window, {mpeg2toh264: {Mpeg2TsPlayer, Deinterlacer}});

        const caption_normal_font = (() => {
            let font = settings_store.settings.caption_font;
            if (font === 'sans-serif') {
                return 'sans-serif';
            }
            if (font === 'Yu Gothic') {
                // 游ゴシックのみ、Windows と Mac で名前が異なる
                font = 'Yu Gothic Medium","Yu Gothic","YuGothic';
            }
            return `"${font}", "Rounded M+ 1m for ARIB", sans-serif`;
        })();
        const caption_background_color = (() => {
            if (settings_store.settings.specify_caption_opacity === true) {
                const opacity = settings_store.settings.caption_opacity;
                return `rgba(0, 0, 0, ${opacity})`;
            } else {
                return undefined;
            }
        })();

        // 先行開始していた同名 WebVTT の確認結果を回収する
        let webvtt_subtitle_url: string | undefined;
        if (webvtt_subtitle_probe_promise !== null) {
            webvtt_subtitle_url = await webvtt_subtitle_probe_promise;
            if (generation !== this.initialization_generation || this.disposed) return;
        }

        // DPlayer を初期化
        const is_bs4k_live_channel = this.playback_mode === 'Live' && channels_store.channel.current.type === 'BS4K';
        this.player = new DPlayer({
            // DPlayer を配置する要素
            container: document.querySelector<HTMLDivElement>('.watch-player__dplayer')!,
            // テーマカラー
            theme: '#E64F97',
            // 言語 (日本語固定)
            lang: 'ja-jp',
            // ライブモード (ビデオ視聴では無効)
            live: this.playback_mode === 'Live' ? true : false,
            // Raw MMTS では DPlayer の play() 時自動 seek が映像の参照関係を壊しやすいため無効化する。
            // 起動位置は短い startup gate で live edge 側に揃え、再生中は等速のまま維持する。
            syncWhenPlayingLive: is_bs4k_live_channel === false,
            // ライブモードで同期する際の最小バッファサイズ
            liveSyncMinBufferSize: (is_bs4k_live_channel === true ?
                PlayerController.LIVE_TLV_PLAYBACK_BUFFER_SECONDS :
                this.live_playback_buffer_seconds) - 0.1,
            // ループ再生 (ライブ視聴では無効)
            loop: (this.playback_mode === 'Live' || is_recording_chase_playback === true) ? false : true,
            // 自動再生
            autoplay: !(this.playback_mode === 'Live' && channels_store.channel.current.is_datachannel === true),
            // AirPlay 機能 (うまく動かないため無効化)
            airplay: false,
            // ショートカットキー（こちらで制御するため無効化）
            hotkey: false,
            // スクリーンショット (こちらで制御するため無効化)
            screenshot: false,
            // CORS を有効化
            crossOrigin: 'anonymous',
            // 音量の初期値
            volume: 1.0,
            // 再生速度の設定 (x1.1 を追加)
            playbackSpeed: [0.25, 0.5, 0.75, 1, 1.1, 1.25, 1.5, 1.75, 2],
            // シークバー上のハイライトマーカー（CM区間など）
            highlight: highlights.length > 0 ? highlights : undefined,

            // 動画の設定
            video: (() => {
                // 画質リスト
                const qualities: DPlayerType.VideoQuality[] = [];
                // H.265 / HEVC 再生時のみ、API に渡す画質の末尾に -hevc を付ける
                const hevc_suffix = is_hevc_playback === true ? '-hevc' : '';
                // -10bit や -24fps は品質名の末尾に付けて API パスに含める
                // 録画再生では session_id が同じでも画質が違うリクエストはサーバー側でエラーになる
                const build_api_quality = (quality_name: Exclude<LiveStreamingQuality | VideoStreamingQuality, 'original'>): string => {
                    let api_quality = `${quality_name}${hevc_suffix}`;
                    if (is_hevc_10bit_playback === true) {
                        api_quality += '-10bit';
                    }
                    if (
                        quality_name !== '1080p-60fps' &&
                        (
                            this.playback_mode === 'Live' ?
                                this.quality_profile.tv_24fps_mode :
                                this.quality_profile.video_24fps_mode
                        ) === true
                    ) {
                        api_quality += '-24fps';
                    }
                    return api_quality;
                };

                // ライブ視聴: チャンネル情報がセットされているはず
                if (this.playback_mode === 'Live') {
                    // 純データ放送は動画バックエンドを起動せず、既存 BML Manager が TS を受信する。
                    if (channels_store.channel.current.is_datachannel === true) {
                        return {url: '', type: 'data-broadcasting', customType: {'data-broadcasting': (video, player) => {
                            // 空 URL をページ自身へのメディアリクエストに変えず、動画操作も開始させない。
                            video.removeAttribute('src');
                            player.play = () => {};
                            player.pause = () => {};
                            player.toggle = () => {};
                        }}};
                    }
                    if (this.live_session_required && this.live_session_info === null) {
                        return {url: '', type: 'normal'};
                    }
                    if (this.live_session_info !== null) {
                        return {
                            quality: [{
                                name: 'Direct',
                                type: this.live_session_info.stream_type,
                                url: `${Utils.api_base_url}${this.live_session_info.stream_url.replace(/^\/api/, '')}`,
                            }],
                            defaultQuality: 'Direct',
                        };
                    }
                    // ライブストリーミング API のベース URL
                    const streaming_api_base_url = `${Utils.api_base_url}/streams/live/${channels_store.channel.current.display_channel_id}`;
                    // BS4K チャンネルでは、Mirakurun から decode=0 で受け取った Raw MMTS をそのまま再生できる
                    const is_bs4k_channel = channels_store.channel.current.type === 'BS4K';
                    // ラジオチャンネルの場合
                    // API が受け付ける画質の値は通常のチャンネルと同じだが (手抜き…)、実際の画質は 48KHz/192kbps で固定される
                    // ラジオチャンネルの場合は、1080p と渡しても 48kHz/192kbps 固定の音声だけの MPEG-TS が配信される
                    if (channels_store.channel.current.is_radiochannel === true) {
                        qualities.push({
                            name: '48kHz/192kbps',
                            type: 'mpegts',
                            url: `${streaming_api_base_url}/1080p/mpegts`,
                        });
                        // 通常のチャンネルの場合
                    } else {
                        // BS4K チャンネルでは Raw MMTS を最優先の選択肢として追加する
                        // Raw MMTS は設定画面のデフォルト画質とは独立したライブ視聴時専用の画質として扱う
                        if (is_bs4k_channel === true) {
                            qualities.push({
                                name: PlayerController.PASSTHROUGH_PRIMARY_QUALITY_NAME,
                                type: 'tlv',
                                url: `${streaming_api_base_url}/raw-mmts/mpegts`,
                            });
                        } else {
                            // 地上波・BS/CS の MPEG-2 TS は mpeg2toh264 へ原始ストリーム URL を直接渡す
                            qualities.push(buildLiveOriginalMPEG2Quality(
                                Utils.api_base_url,
                                channels_store.channel.current.display_channel_id,
                            ));
                        }
                        // 画質リストを作成
                        for (const quality_name of LIVE_STREAMING_QUALITIES) {
                            qualities.push({
                                // 1080p-60fps のみ、見栄えの観点から表示上 "1080p (60fps)" と表示する
                                name: quality_name === '1080p-60fps' ? '1080p (60fps)' : quality_name,
                                type: 'mpegts',
                                url: `${streaming_api_base_url}/${build_api_quality(quality_name)}/mpegts`,
                            });
                        }
                    }
                    // デフォルトの画質
                    // BS4K チャンネルでは設定画面のデフォルト画質に関わらず Raw MMTS を初期選択にする
                    let default_quality: string;
                    if (is_bs4k_channel === true) {
                        default_quality = PlayerController.PASSTHROUGH_PRIMARY_QUALITY_NAME;
                    // デフォルト画質に original が指定されている場合、ラジオチャンネルを除きデフォルト画質を "Original (MPEG-2)" に設定する
                    } else if (this.quality_profile.tv_streaming_quality === 'original') {
                        // ラジオチャンネルは mpeg2toh264 に対応していないため、1080p 固定 (実際には映像エンコードは行われない)
                        default_quality = channels_store.channel.current.is_radiochannel === true ? '1080p' : 'Original (MPEG-2)';
                    } else {
                        // DPlayer は画質の表示名で選択するため、設定値の 60fps 名を画質リストと揃える。
                        default_quality = this.quality_profile.tv_streaming_quality === '1080p-60fps' ?
                            '1080p (60fps)' : this.quality_profile.tv_streaming_quality;
                    }
                    if (options.default_quality !== null) {
                        // PlayerController.init() のオプションでデフォルト画質が指定されている場合は
                        // 画質プロファイルに記載の画質ではなく、指定された（前回再生時の）画質を使ってレジュームする
                        default_quality = options.default_quality;
                    }
                    // 旧バージョンの表示名がレジューム情報として残っている場合は、新しい表示名へ正規化する
                    if (PlayerController.PASSTHROUGH_LEGACY_QUALITY_NAMES.includes(default_quality)) {
                        default_quality = PlayerController.PASSTHROUGH_PRIMARY_QUALITY_NAME;
                    }
                    // Raw MMTS は BS4K 以外では使えないため、チャンネル切り替えなどで持ち越された場合は 1080p に戻す
                    if (
                        default_quality === PlayerController.PASSTHROUGH_PRIMARY_QUALITY_NAME &&
                        is_bs4k_channel === false
                    ) {
                        default_quality = '1080p';
                    }
                    // 旧設定の画質 ID がレジューム情報に残っていても、60fps の表示名へ揃える。
                    if (default_quality === '1080p-60fps') {
                        default_quality = '1080p (60fps)';
                    }
                    // ラジオチャンネルのみ常に 48KHz/192kbps に固定する
                    if (channels_store.channel.current.is_radiochannel) {
                        default_quality = '48kHz/192kbps';
                    }
                    return {
                        quality: qualities,
                        defaultQuality: default_quality,
                    };

                    // ビデオ視聴: 録画番組情報がセットされているはず
                } else {
                    // オフライン保存では保存済みの1画質だけを hls.js へ渡し、通常の配信セッションを一切作らない
                    if (player_store.is_offline_playback === true && player_store.offline_video !== null) {
                        const offlineQualityName = `オフライン保存 (${OfflineVideos.formatQualityLabel(player_store.offline_video.quality)})`;
                        const tileInfo = player_store.recorded_program.recorded_video.thumbnail_info?.tile ?? null;
                        return {
                            quality: [{
                                name: offlineQualityName,
                                type: 'hls',
                                url: OfflineVideos.getPlaylistURL(player_store.offline_video),
                            }],
                            defaultQuality: offlineQualityName,
                            thumbnails: tileInfo !== null ? {
                                url: OfflineVideos.getAssetURL(player_store.offline_video, 'thumbnail-tiled.webp'),
                                interval: tileInfo.interval_sec,
                                width: tileInfo.tile_width,
                                height: tileInfo.tile_height,
                                columnCount: tileInfo.column_count,
                            } : undefined,
                        };
                    }

                    // ビデオストリーミング API のベース URL
                    const streaming_api_base_url = `${Utils.api_base_url}/streams/video/${player_store.recorded_program.id}`;
                    // MMT/TLV 形式で保存された録画ファイルは、ライブの Raw MMTS と同じ demuxer で直接再生できる
                    const is_mmts_recorded_video = player_store.recorded_program.recorded_video.container_format === 'MMT/TLV';

                    // MMT/TLV 録画ファイルでは、FFmpeg / tsreadex を通さず元ファイルをそのまま mpegts.js に渡す画質を追加する
                    if (is_mmts_recorded_video === true) {
                        if (is_recording_chase_playback === false) {
                            qualities.push({
                                name: PlayerController.PASSTHROUGH_PRIMARY_QUALITY_NAME,
                                type: 'tlv',
                                url: `${streaming_api_base_url}/raw-mmts/mpegts`,
                                tlv: {
                                    fileSize: player_store.recorded_program.recorded_video.file_size,
                                },
                            });
                        }
                        const session_id = crypto.randomUUID().split('-')[0];
                        qualities.push({
                            name: PlayerController.MMT_HLS_QUALITY_NAME,
                            type: 'hls',
                            url: `${streaming_api_base_url}/copy/playlist?session_id=${session_id}&type=master` +
                                `${is_recording_chase_playback === true ? '&recording=1' : ''}`,
                        });
                    }

                    // H.264 / H.265 へ変換済みの MPEG-TS は、FFmpeg で再エンコードせず HLS へ再多重化する
                    if (is_mpegts_passthrough_available === true) {
                        const session_id = crypto.randomUUID().split('-')[0];
                        qualities.push({
                            name: PlayerController.MPEGTS_PASSTHROUGH_QUALITY_NAME,
                            type: 'hls',
                            url: `${streaming_api_base_url}/copy/playlist?session_id=${session_id}&type=master`,
                        });
                    }

                    // 録画ファイルが録画中でなく、かつ MPEG-TS コンテナに格納された MPEG-2 映像の場合のみ、mpeg2toh264 によるオリジナル画質を利用可能とする
                    // 現状 MPEG-TS コンテナに格納された H.264/H.265 映像には対応していない
                    const recorded_video = player_store.recorded_program.recorded_video;
                    const is_original_quality_available = (
                        recorded_video.status != 'Recording' &&
                        recorded_video.container_format === 'MPEG-TS' &&
                        recorded_video.video_codec === 'MPEG-2'
                    );
                    if (is_original_quality_available === true) {
                        // オリジナル画質は常に画質リストの先頭に追加する
                        qualities.push(buildRecordedOriginalMPEG2Quality(
                            Utils.api_base_url,
                            player_store.recorded_program.id,
                        ));
                    }
                    // 画質リストを作成
                    for (const quality_name of VIDEO_STREAMING_QUALITIES) {
                        // 画質ごとに異なるセッション ID を生成 (セッション ID は UUID の - で区切って一番左側のみを使う)
                        const session_id = crypto.randomUUID().split('-')[0];

                        // playlist URL を構築
                        const playlist_url = `${streaming_api_base_url}/${build_api_quality(quality_name)}/playlist?session_id=${session_id}&type=master` +
                                `${is_recording_chase_playback === true ? '&recording=1' : ''}`;

                        // 画質設定を追加
                        qualities.push({
                            // 1080p-60fps のみ、見栄えの観点から表示上 "1080p (60fps)" と表示する
                            name: quality_name === '1080p-60fps' ? '1080p (60fps)' : quality_name,
                            type: 'hls',
                            url: playlist_url,
                        });
                    }
                    // 録画ファイルのコンテナ・コーデック非対応などでオリジナル画質での再生ができない場合、
                    // 24fps モードがオンであれば 24fps で再生できる 1080p 、それ以外は最高画質でヌルヌルな 1080p (60fps) をデフォルト画質とする
                    const original_quality_fallback = this.quality_profile.video_24fps_mode === true ? '1080p' : '1080p (60fps)';
                    // デフォルトの画質
                    // ビデオ視聴時はラジオは考慮しない
                    let default_quality: string;
                    if (options.default_quality !== null) {
                        // PlayerController.init() のオプションでデフォルト画質が指定されている場合は
                        // 画質プロファイルに記載の画質ではなく、指定された（前回再生時の）画質を使ってレジュームする
                        default_quality = options.default_quality;
                    } else if (is_mmts_recorded_video === true) {
                        // 録画中は伸長するファイルに対応する HLS を使う
                        default_quality = is_recording_chase_playback === true ?
                            PlayerController.MMT_HLS_QUALITY_NAME : PlayerController.PASSTHROUGH_PRIMARY_QUALITY_NAME;
                    } else if (is_mpegts_passthrough_available === true) {
                        // 変換済み MPEG-TS 録画は、再エンコードを行わない画質を既定にする
                        default_quality = PlayerController.MPEGTS_PASSTHROUGH_QUALITY_NAME;
                    } else if (this.quality_profile.video_streaming_quality === 'original') {
                        default_quality = is_original_quality_available === true ? 'Original (MPEG-2)' : original_quality_fallback;
                    } else {
                        // DPlayer は画質の表示名で選択するため、設定値の 60fps 名を画質リストと揃える。
                        default_quality = this.quality_profile.video_streaming_quality === '1080p-60fps' ?
                            '1080p (60fps)' : this.quality_profile.video_streaming_quality;
                    }
                    // MMT/TLV 以外の録画番組で raw 直通画質のレジューム情報が残っている場合は通常画質に戻す
                    if (default_quality === PlayerController.PASSTHROUGH_PRIMARY_QUALITY_NAME &&
                        (is_mmts_recorded_video === false || is_recording_chase_playback === true)) {
                        default_quality = is_mmts_recorded_video === true ?
                            PlayerController.MMT_HLS_QUALITY_NAME : this.quality_profile.video_streaming_quality;
                    }
                    // 利用できない直通画質がレジューム情報として持ち越された場合は通常画質に戻す
                    if (
                        default_quality === PlayerController.MPEGTS_PASSTHROUGH_QUALITY_NAME &&
                        is_mpegts_passthrough_available === false
                    ) {
                        default_quality = this.quality_profile.video_streaming_quality;
                    }
                    if (default_quality === 'Original (MPEG-2)' && is_original_quality_available === false) {
                        default_quality = original_quality_fallback;
                    }
                    // 利用できない直通画質からの復帰でも、設定名を表示名へ変換して選択を維持する。
                    if (default_quality === '1080p-60fps') {
                        default_quality = '1080p (60fps)';
                    }

                    const tile_info = player_store.recorded_program.recorded_video.thumbnail_info?.tile ?? null;
                    return {
                        quality: qualities,
                        defaultQuality: default_quality,
                        thumbnails: tile_info !== null ? {
                            url: Videos.getTileURL(player_store.recorded_program, 0),
                            interval: tile_info.interval_sec,
                            width: tile_info.tile_width,
                            height: tile_info.tile_height,
                            columnCount: tile_info.column_count,
                        } : {
                            url: `${Utils.api_base_url}/videos/${player_store.recorded_program.id}/thumbnail/tiled`,
                            interval: (() => {
                                // 以下のロジックは server/app/metadata/ThumbnailGenerator.py の旧仕様と同一
                                // 録画番組の長さ (分単位で切り捨て)
                                const duration_min = Math.floor(player_store.recorded_program.recorded_video.duration / 60);
                                // 基準となる動画の長さ (30分)
                                const BASE_DURATION_MIN = 30;
                                // 基準となる間隔 (5秒)
                                const BASE_INTERVAL_SEC = 5.0;
                                // 最大間隔 (30秒)
                                const MAX_INTERVAL_SEC = 30.0;
                                // 30分以下は一律5秒間隔
                                if (duration_min <= BASE_DURATION_MIN) {
                                    return BASE_INTERVAL_SEC;
                                }
                                // 30分超の場合は対数関数的に増加を抑制
                                // duration_ratio = 2 (1時間) の時に、increase_ratio が約1.5になるように調整
                                const duration_ratio = duration_min / BASE_DURATION_MIN;
                                // log(1 + x) の代わりに log(1 + x/2) を使うことで、1時間の時に1.5倍程度になるよう調整
                                return Math.min(
                                    MAX_INTERVAL_SEC,
                                    BASE_INTERVAL_SEC * duration_ratio / Math.log2(1 + duration_ratio/2)
                                );
                            })(),
                            width: 480,  // サムネイルの幅
                            height: 270,  // サムネイルの高さ
                            columnCount: 34,  // サムネイルの列数
                        }
                    };
                }
            })(),

            // コメントの設定
            danmaku: this.playback_mode === 'Live' && (channels_store.channel.current.type === 'IPTV' || channels_store.channel.current.is_datachannel === true) ? undefined : {
                // コメントするユーザー名: 便宜上 KonomiTV に固定 (実際には利用されない)
                user: 'KonomiTV',
                // コメントの流れる速度
                speedRate: settings_store.settings.comment_speed_rate,
                // コメントのフォントサイズ
                fontSize: settings_store.settings.comment_font_size,
                // コメント送信後にコメントフォームを閉じるかどうか
                closeCommentFormAfterSend: settings_store.settings.close_comment_form_after_sending,
            },

            // コメント API バックエンドの設定
            apiBackend: {
                // コメント取得時
                read: async (options) => {
                    if (this.playback_mode === 'Live') {
                        // ライブ視聴: 空の配列を返す
                        // ライブ視聴では LiveCommentManager 側でリアルタイムにコメントを受信して直接描画するため、ここでは一旦コメント0件として認識させる
                        options.success([]);
                    } else {
                        // ビデオ視聴: 過去ログコメントを取得して返す
                        // オフライン保存では保存時点の実況コメントを読み、通常再生では従来の API を利用する
                        let jikkyo_comments: IJikkyoComments;
                        if (player_store.is_offline_playback === true && player_store.offline_video !== null) {
                            const empty_jikkyo_comments: IJikkyoComments = {
                                is_success: true,
                                comments: [],
                                detail: '保存時点の過去ログコメントはありません。',
                            };
                            try {
                                const response = await fetch(OfflineVideos.getAssetURL(player_store.offline_video, 'jikkyo.json'));
                                const saved_jikkyo_comments = response.ok === true ? await response.json() as unknown : null;

                                // 保存データが破損していても後続のコメント変換で例外を起こさず、コメントなしで再生を続ける
                                if (saved_jikkyo_comments !== null && typeof saved_jikkyo_comments === 'object' &&
                                    'is_success' in saved_jikkyo_comments && typeof saved_jikkyo_comments.is_success === 'boolean' &&
                                    'detail' in saved_jikkyo_comments && typeof saved_jikkyo_comments.detail === 'string' &&
                                    'comments' in saved_jikkyo_comments && Array.isArray(saved_jikkyo_comments.comments) &&
                                    saved_jikkyo_comments.comments.every(comment => comment !== null && typeof comment === 'object' &&
                                        typeof comment.time === 'number' && ['top', 'right', 'bottom'].includes(comment.type) &&
                                        ['big', 'medium', 'small'].includes(comment.size) && typeof comment.color === 'string' &&
                                        typeof comment.author === 'string' && typeof comment.text === 'string')) {
                                    jikkyo_comments = saved_jikkyo_comments as IJikkyoComments;
                                } else {
                                    jikkyo_comments = empty_jikkyo_comments;
                                }
                            } catch (error) {
                                // 付随データの欠損でプレイヤー初期化を止めず、コメントなしの保存映像として再生を続ける
                                console.warn('\u001b[31m[PlayerController] Failed to read the saved jikkyo comments:', error);
                                jikkyo_comments = empty_jikkyo_comments;
                            }
                        } else {
                            jikkyo_comments = await Videos.fetchVideoJikkyoComments(player_store.recorded_program.id);
                        }
                        if (jikkyo_comments.is_success === false) {
                            // 取得に失敗した場合はコメントリストにエラーメッセージを表示する
                            // ただし「この録画番組の過去ログコメントは存在しないか、現在取得中です。」の場合はエラー扱いしない
                            player_store.video_comment_init_failed_message = jikkyo_comments.detail;
                            if (jikkyo_comments.detail !== 'この録画番組の過去ログコメントは存在しないか、現在取得中です。') {
                                options.error(jikkyo_comments.detail);
                            } else {
                                options.success([]);
                            }
                        } else {
                            // 過去ログコメントを取得できているということは、recording_start_time は null ではないはず
                            const recording_start_time = player_store.recorded_program.recorded_video.recording_start_time!;
                            // コメントリストに取得した過去ログコメントを送る
                            // コメ番は重複している可能性がないとも言い切れないので、別途連番を振る
                            let count = 0;
                            player_store.event_emitter.emit('CommentReceived', {
                                is_initial_comments: true,
                                comments: jikkyo_comments.comments.map((comment) => ({
                                    id: count++,
                                    text: comment.text,
                                    time: Utils.apply28HourClock(dayjs(recording_start_time).add(comment.time, 'seconds').format('MM/DD HH:mm:ss')),
                                    playback_position: comment.time,
                                    user_id: comment.author,
                                    premium: null,
                                    my_post: false,
                                })),
                            });
                            options.success(jikkyo_comments.comments);
                        }
                        // コメント表示をシーク状態に同期する
                        // ここでシークしておかないと、DPlayer の初期化直後にシークした際にシーク位置より前のコメントが一斉に描画されてしまう
                        this.player!.danmaku!.seek();
                        // コメントリストもシークバーに合わせてスクロールさせておく（コメントリストコンポーネントに通知）
                        // この時点ではまだ映像の読み込みが完了していない可能性が高いので、currentTime がまだ 0 か非数の場合は seek_seconds をそのまま使う
                        let comment_seek_seconds = this.player!.video.currentTime;
                        if (comment_seek_seconds === 0 || isNaN(comment_seek_seconds)) {
                            comment_seek_seconds = initial_playback_position_seconds;
                        }
                        await Utils.sleep(0.1);  // 仮想スクローラーの準備ができるまで少し待つ
                        player_store.event_emitter.emit('PlaybackPositionChanged', {
                            playback_position: comment_seek_seconds,
                        });
                        console.log(`\u001b[31m[PlayerController] Comment list seeking to ${comment_seek_seconds} seconds.`);
                    }
                },
                // コメント送信時
                send: async (options) => {
                    if (this.playback_mode === 'Live') {
                        // ライブ視聴: コメントを送信する
                        // PlayerManager に登録されているはずの LiveCommentManager を探し、コメントを送信する
                        for (const player_manager of this.player_managers) {
                            if (player_manager instanceof LiveCommentManager) {
                                player_manager.sendComment(options);  // options.success() は LiveCommentManager 側で呼ばれる
                                return;
                            }
                        }
                        options.error('このチャンネルでは実況コメントを送信できません。');
                    } else {
                        // ビデオ視聴: 過去ログにはコメントできないのでエラーを返す
                        options.error('録画番組にはコメントできません。');
                    }
                },
            },

            // 字幕の設定
            subtitle: {
                type: webvtt_subtitle_url !== undefined ? 'webvtt' : 'aribb24',
                url: webvtt_subtitle_url,
            },

            // 再生プラグインの設定
            pluginOptions: {
                // mpeg2toh264
                mpeg2toh264: {
                    // 対応ブラウザでは変換処理と MediaSource を Web Worker 内へまとめ、メインスレッドの描画負荷から分離する
                    mediaSource: 'auto',
                    // MPEG-2 を直接デコードできるブラウザ環境…もあるらしいがデインタレースができるかは不明なため、パススルーモードは使わない
                    passthrough: MPEG2TOH264_PASSTHROUGH,
                    // 放送波の音声はもともと音量が小さく、通常の画質ではエンコード時に volume=2.0 で音量を2倍にしている
                    // オリジナル画質でも同じ音量で聞こえるよう、AAC の各チャンネルの global_gain を書き換えて再エンコードなしで音量を上げる
                    // 1段階あたり 2^(1/4) 倍 (約 1.5dB) なので、4段階でちょうど2倍になる
                    audioGainSteps: 4,
                    // 5.1ch はステレオで聞くとセンター・サラウンドが前方の左右に足し込まれ、同じ2倍でも音割れしやすい
                    // 通常の画質の FFmpeg の AAC エンコーダーは音割れしそうな箇所の音量を自動で抑えるが、global_gain の書き換えにはその処理がない
                    surroundAudioGainSteps: 3,
                    // ライブ放送では選択中のサービスを明示する (tsreadex がすでに選択してくれているが念のため)
                    // 録画再生では、DB に記録済みのサービス ID がある場合だけ指定する
                    serviceId: this.playback_mode === 'Live' ?
                        channels_store.channel.current.service_id ?? undefined : player_store.recorded_program.service_id ?? undefined,
                    // デコーダーが自動でデインタレースしてくれない端末だけ、YADIF Deinterlacer を通した Canvas を実際の表示映像として利用する
                    // TODO: Document Picture-in-Picture API に対応した環境では問題ないが、Picture-in-Picture API のみに対応した環境、
                    // かつデコーダーが自動でデインタレースしてくれない環境では、Picture-in-Picture するとインタレ未解除の映像が
                    // ミニプレイヤーで表示されると思われるが、技術的に改善が難しいのと、ミニプレイヤーならジャギ気にならんやろと言うことで当面仕様とする
                    deinterlace: is_yadif_enabled,
                    deinterlacer: is_yadif_enabled === true ? (video: HTMLVideoElement) => {
                        // PinP 内の画質切り替えでも、最初のフレーム通知は閉じられない元画面の Document で登録する
                        const document_pip_manager = this.player_managers.find((manager) => manager instanceof DocumentPiPManager);
                        document_pip_manager?.prepareVideoElement(video);
                        return new Deinterlacer(video, {
                            // 常に MPEG-2 60i 映像を 60fps でぬるぬる再生する
                            doubleRate: true,
                            // 24fps モードがオンの場合のみ、実写区間では 60fps でぬるぬる描画しつつ、
                            // 映画・アニメなど 24fps で制作された映像を自動検出し、余分なフレームを間引いて本来の動きに近づける
                            film: this.playback_mode === 'Live' ? this.quality_profile.tv_24fps_mode : this.quality_profile.video_24fps_mode,
                        });
                    } : undefined,
                },
                // mpegts.js
                mpegts: {
                    config: {
                        // 通常の HTTP 配信では Web Worker を有効にする
                        enableWorker: use_mpegts_worker,
                        // Media Source Extensions API 向けの Web Worker を有効にする
                        // メインスレッドから再生処理を分離することで、低スペック端末で DOM 描画の遅延が影響して映像再生が詰まる問題が解消される
                        // MSE in Worker が使えない環境では自動的に mpegts.js 側でフォールバックされるため、基本的に true を設定する
                        // ただし Windows 版 Microsoft Edge では MSE in Worker 有効時のみ H.265 / HEVC 再生が動作しないため、この場合のみ無効化する
                        enableWorkerForMSE: use_mpegts_worker && !(is_hevc_playback && !is_hevc_video_supported_in_worker),
                        // 再生開始まで 2048KB のバッファを貯める (?)
                        // あまり大きくしすぎてもどうも効果がないようだが、小さくしたり無効化すると特に Safari で不安定になる
                        enableStashBuffer: true,
                        stashInitialSize: Math.floor(2048 * 1024),
                        // HTMLMediaElement の内部バッファによるライブストリームの遅延を追跡する
                        // liveBufferLatencyChasing と異なり、いきなり再生時間をスキップするのではなく、
                        // 再生速度を少しだけ上げることで再生を途切れさせることなく遅延を追跡する
                        liveSync: this.quality_profile.tv_low_latency_mode,
                        // 許容する HTMLMediaElement の内部バッファの最大値 (秒単位, 3秒)
                        liveSyncMaxLatency: 3,
                        // HTMLMediaElement の内部バッファ (遅延) が liveSyncMaxLatency を超えたとき、ターゲットとする遅延時間 (秒単位)
                        liveSyncTargetLatency: this.live_playback_buffer_seconds,
                        // ライブストリームの遅延の追跡に利用する再生速度 (x1.1)
                        // 遅延が 3 秒を超えたとき、遅延が playback_buffer_sec を下回るまで再生速度が x1.1 に設定される
                        liveSyncPlaybackRate: 1.1,
                    }
                },
                // hls.js
                hls: {
                    ...Hls.DefaultConfig,
                    // Web Worker を有効にする
                    enableWorker: true,
                    // ManagedMediaSource が使える Safari では常に ManagedMediaSource を利用する
                    // iPadOS Safari や macOS Safari では通常の MediaSource も使えるが、Safari のシェアは iOS ユーザーが圧倒的なので、
                    // 動作確認上のパターンを iOS に揃えた方がバグなどの把握がしやすくなると考えられることから、ManagedMediaSource に統一する
                    preferManagedMediaSource: true,
                    // startPosition に視聴履歴などから求めた再生位置を渡し、ロード開始時点で正しい Media Sequence を選択させる
                    // これを指定しないと manifest 解析後に sequence=0 からフラグメント取得が始まってしまう
                    startPosition: this.live_session_info !== null ? -1 : seek_seconds,
                    // 副音声切替時にも同じ TS を使えるよう、通常録画は保持範囲内で先読みする。
                    maxMaxBufferLength: this.playback_mode === 'Video' && player_store.is_offline_playback === false ?
                        30 : Hls.DefaultConfig.maxMaxBufferLength,
                    // 追っかけ再生は EVENT playlist を使うが、視聴位置はユーザーの再生位置・視聴履歴を優先する。
                    // liveSyncDurationCount / liveMaxLatencyDurationCount を低遅延ライブ向けに詰めると、
                    // manifest 更新時に hls.js が「大きく遅延している」と判定し、現在位置から録画末尾へ飛んでしまう。
                    // そのため追っかけ再生中は明示的に live edge への自動追跡を無効化し、末尾付近の manifest 再読込だけ CustomBufferController に任せる。
                    liveSyncDurationCount: Hls.DefaultConfig.liveSyncDurationCount,
                    liveMaxLatencyDurationCount: is_recording_chase_playback === true ?
                        Number.POSITIVE_INFINITY : Hls.DefaultConfig.liveMaxLatencyDurationCount,
                    maxLiveSyncPlaybackRate: is_recording_chase_playback === true ?
                        1 : Hls.DefaultConfig.maxLiveSyncPlaybackRate,
                    // 通常再生ではサーバー側のエンコード済み範囲と連携し、保存再生では完結した HLS を標準実装で扱う
                    // 保存版には buffer.m3u8 の SSE がないため、CustomBufferController を使うとシーク時に存在しない URL へ接続してしまう
                    // @ts-ignore
                    bufferController: player_store.is_offline_playback === true || this.live_session_info !== null ?
                        Hls.DefaultConfig.bufferController : CustomBufferController,
                    // プレイリスト / セグメントのリクエスト時のタイムアウトを回避する
                    manifestLoadPolicy: {
                        default: {
                            maxTimeToFirstByteMs: 1000000,  // 適当に大きな値を設定
                            maxLoadTimeMs: 1000000,  // 適当に大きな値を設定
                            timeoutRetry: {
                                maxNumRetry: 2,
                                retryDelayMs: 0,
                                maxRetryDelayMs: 0,
                            },
                            errorRetry: {
                                maxNumRetry: 1,
                                retryDelayMs: 1000,
                                maxRetryDelayMs: 8000,
                            },
                        },
                    },
                    playlistLoadPolicy: {
                        default: {
                            maxTimeToFirstByteMs: 1000000,  // 適当に大きな値を設定
                            maxLoadTimeMs: 1000000,  // 適当に大きな値を設定
                            timeoutRetry: {
                                maxNumRetry: 2,
                                retryDelayMs: 0,
                                maxRetryDelayMs: 0,
                            },
                            errorRetry: {
                                maxNumRetry: 2,
                                retryDelayMs: 1000,
                                maxRetryDelayMs: 8000,
                            }
                        }
                    },
                    fragLoadPolicy: {
                        default: {
                            maxTimeToFirstByteMs: 1000000,  // 適当に大きな値を設定
                            maxLoadTimeMs: 1000000,  // 適当に大きな値を設定
                            timeoutRetry: {
                                maxNumRetry: 4,
                                retryDelayMs: 0,
                                maxRetryDelayMs: 0,
                            },
                            errorRetry: {
                                maxNumRetry: 6,
                                retryDelayMs: 1000,
                                maxRetryDelayMs: 8000,
                            }
                        }
                    },
                    // 外部配信の待機は HLS 標準の有限タイムアウトと再試行を使う。
                    ...(this.live_session_info !== null ? {
                        manifestLoadPolicy: Hls.DefaultConfig.manifestLoadPolicy,
                        playlistLoadPolicy: Hls.DefaultConfig.playlistLoadPolicy,
                        fragLoadPolicy: Hls.DefaultConfig.fragLoadPolicy,
                    } : {}),
                },
                // aribb24.js
                aribb24: {
                    // 文字スーパーレンダラーを無効にするかどうか
                    disableSuperimposeRenderer: is_show_superimpose === false,
                    // 描画フォント
                    normalFont: caption_normal_font,
                    // 縁取りする色
                    forceStrokeColor: settings_store.settings.always_border_caption_text,
                    // 背景色
                    forceBackgroundColor: caption_background_color,
                    // DRCS 文字を対応する Unicode 文字に置換
                    drcsReplacement: true,
                    // 高解像度の字幕 Canvas を取得できるように
                    enableRawCanvas: true,
                    // 縁取りに strokeText API を利用
                    useStroke: true,
                    // Unicode 領域の代わりに私用面の領域を利用 (Windows TV 系フォントのみ)
                    usePUA: (() => {
                        const font = settings_store.settings.caption_font;
                        const context = document.createElement('canvas').getContext('2d')!;
                        context.font = '10px "Rounded M+ 1m for ARIB"';
                        context.fillText('Test', 0, 0);
                        context.font = `10px "${font}"`;
                        context.fillText('Test', 0, 0);
                        if (font.startsWith('Windows TV')) {
                            return true;
                        } else {
                            return false;
                        }
                    })(),
                    // 文字スーパーの PRA (内蔵音再生コマンド) のコールバックを指定
                    PRACallback: async (index: number) => {
                        // 設定で文字スーパーが無効なら実行しない
                        if (is_show_superimpose === false) return;
                        const romsounds = await PlayerController.ensureRomSoundsLoaded();
                        if (romsounds === null) return;
                        const buffer = romsounds.buffers[index];
                        if (buffer === undefined) return;
                        // 自動再生ポリシーで一時停止している AudioContext を再開する
                        if (romsounds.context.state === 'suspended') {
                            await romsounds.context.resume();
                        }
                        const buffer_source_node = romsounds.context.createBufferSource();
                        buffer_source_node.buffer = buffer;
                        const gain_node = romsounds.context.createGain();
                        buffer_source_node.connect(gain_node);
                        gain_node.connect(romsounds.context.destination);
                        // 音量を元の wav の3倍にする (1倍だと結構小さめ)
                        gain_node.gain.value = 3;
                        buffer_source_node.start(0);
                    }
                },
                // aribb62.js
                aribb62: {
                    // 描画フォント
                    normalFont: caption_normal_font,
                    // 縁取りする色
                    forceStrokeColor: settings_store.settings.always_border_caption_text,
                    // 背景色
                    forceBackgroundColor: caption_background_color,
                    // DOM レンダリングでは背景を文字列の行に付けるため、aribb24.js の余白感に寄せる
                    backgroundPadding: '0 0.08em',
                    lineBackground: true,
                }
            }
        });

        // デバッグ用にプレイヤーインスタンスも window 直下に入れる
        (window as any).player = this.player;

        const dplayer_instance = this.player;
        // TLV のトラック列挙は DPlayer が tlvdemux から通知する。HonomiTV は既存の
        // 音声メニューへ packet_id ベースの表示と選択だけを反映する。
        const syncTLVTracks = (): void => {
            const audio_tracks = dplayer_instance.plugins.tlv?.tracks.filter((track) =>
                track.kind === 'audio' && this.isTLVAudioTrackBrowserCompatible(track)) ?? [];
            this.syncTLVAudioTracks({
                tracks: audio_tracks,
                selectedPacketId: this.tlv_preferred_audio_packet_id ?? audio_tracks[0]?.packetId ?? null,
            });
        };
        dplayer_instance.on('tlv_ready', syncTLVTracks);
        dplayer_instance.on('tlv_tracks', syncTLVTracks);
        dplayer_instance.on('tlv_layer_change', () => {
            this.ignore_tlv_video_switch_error_until = performance.now() + 10 * 1000;
        });
        dplayer_instance.on('tlv_playback_damage', (damage: DPlayerType.TLVPlaybackDamage) => {
            console.warn('[PlayerController] TLV playback damage:', damage);
            this.tlv_playback_notification.notifyPlaybackDamage(
                dplayer_instance,
                damage,
                this.playback_mode === 'Live',
            );
        });
        dplayer_instance.on('tlv_error', (error: unknown) => {
            console.error('\u001b[31m[PlayerController] TLV playback error:', error);
            this.tlv_playback_notification.notifyError(dplayer_instance, error);
        });

        const syncDPlayerSubtitleTypeForQuality = (quality: DPlayerType.VideoQuality | null | undefined): void => {
            if (!dplayer_instance.options.subtitle) {
                return;
            }
            dplayer_instance.options.subtitle.type = webvtt_subtitle_url !== undefined ? 'webvtt' :
                (quality?.type === 'tlv' ? 'aribb62' : 'aribb24');
        };
        const originalSwitchQuality = dplayer_instance.switchQuality.bind(dplayer_instance);
        dplayer_instance.switchQuality = (index: number): void => {
            syncDPlayerSubtitleTypeForQuality(dplayer_instance.options.video.quality?.[index]);
            if (dplayer_instance.options?.pluginOptions?.hls && dplayer_instance.video && dplayer_instance.options.live !== true) {
                // 画質切り替え前の再生位置を hls.js の startPosition に指定して、無駄な HLS セグメントの取得を抑止する
                dplayer_instance.options.pluginOptions.hls.startPosition = dplayer_instance.video.currentTime;
            }
            originalSwitchQuality(index);
        };

        // 録画中の追っかけ再生では、DPlayer の永続化された loop 設定も含めて強制的に無効化する。
        // DPlayer は options.loop より localStorage の dplayer-loop を優先するため、ここで UI と内部状態を明示的に揃える。
        if (is_recording_chase_playback === true) {
            const dplayer_internal = this.player as unknown as {
                setting: { loop: boolean };
                user: { set: (key: 'loop', value: number) => void };
                template: {
                    loop: HTMLElement;
                    loopToggle: HTMLInputElement;
                };
            };
            dplayer_internal.setting.loop = false;
            dplayer_internal.user.set('loop', 0);
            dplayer_internal.template.loopToggle.checked = false;
            dplayer_internal.template.loop.style.display = 'none';
        }

        // 万が一再生開始後にデバイスが自動デインタレースに対応していることが判明した場合は、再起動せず Deinterlacer の Canvas だけを停止する
        // この設定値も更新しておくことで、同じ DPlayer 内で後からオリジナル画質へ切り替えた場合にも判定結果を適用する
        void decoder_deinterlace_probe_promise.then((result) => {
            if (result?.deinterlaces !== true || this.player === null) return;
            this.player.options.pluginOptions!.mpeg2toh264!.deinterlace = false;
            this.player.options.pluginOptions!.mpeg2toh264!.deinterlacer = undefined;
            if (this.player.type === 'mpeg2toh264' && this.player.plugins.mpeg2toh264) {
                this.player.plugins.mpeg2toh264.deinterlace = false;
            }
        });
        // この時点で DPlayer のコンテナ要素に dplayer-mobile クラスが付与されている場合、
        // DPlayer は音量コントロールがないスマホ向けの UI になっている
        // 通常の UI で DPlayer の音量を 1.0 以外に設定した後スマホ向け UI になった場合、DPlayer の音量を変更できず OS の音量を上げるしかなくなる
        // そこで、スマホ向けの UI が表示されている場合のみ常に音量を 1.0 に設定する
        const is_dplayer_mobile = this.player.container.classList.contains('dplayer-mobile');
        if (is_dplayer_mobile === true) {
            // player.volume() を用いることで、単に音量を変更するだけでなく LocalStorage に音量を保存する処理も実行される
            // 第3引数を true に設定すると、通知を表示せずに音量を変更できる
            this.player.volume(1.0, undefined, true);
        }

        // PC 向け UI では、前回のミュート状態を戻す
        // DPlayer は音量だけを保存するため、ミュート状態だけ KonomiTV 側で補う
        // スマホ向け UI には音量ボタンがなく、ミュートで開始すると画面内で解除できない
        const is_saved_muted = is_dplayer_mobile === false && localStorage.getItem('dplayer-is-muted') === 'true';
        if (is_saved_muted === true) {
            this.player.muted(true);
        }
        player_store.is_video_muted = this.player.video.muted;

        // DPlayer 側で音量やミュート状態が変わったとき、次回起動時に使うミュート状態を保存する
        // スマホ向け UI ではミュートを解除する音量ボタンが表示されないため、PC 向け UI の状態だけを保存する
        this.player.on('volumechange', () => {
            if (this.player === null) return;
            player_store.is_video_muted = this.player.video.muted;
            if (this.player.container.classList.contains('dplayer-mobile') === true) return;
            if (this.is_live_startup_temporary_muted === true) return;
            localStorage.setItem('dplayer-is-muted', this.player.video.muted ? 'true' : 'false');
        });

        // DPlayer 側のコントロール UI 非表示タイマーを無効化（上書き）
        // 無効化しておかないと、PlayerController.setControlDisplayTimer() の処理と競合してしまう
        // 上書き元のコードは https://github.com/tsukumijima/DPlayer/blob/v1.30.2/src/ts/controller.ts#L397-L405 にある
        this.player.controller.setAutoHide = (time: number) => {};

        // DPlayer にプレビューの位置決めを任せ、録画全体の時刻から章と章内のセルを選ぶ。
        const thumbnails = this.player.controller.thumbnails;
        const program = player_store.recorded_program;
        const info = this.playback_mode === 'Video' ? program.recorded_video.thumbnail_info : null;
        if (thumbnails !== null && info?.version === 2) {
            const offline = player_store.is_offline_playback ? player_store.offline_video : null;
            const move = thumbnails.move.bind(thumbnails);
            let currentChapter = 0;
            thumbnails.move = (position: number) => {
                move(position);
                const time = position / thumbnails.barWidth * program.recorded_video.duration;
                const index = Math.floor(time / info.tile.interval_sec);
                const {chapter, backgroundPosition, backgroundSize} = Videos.getTilePosition(info, index);
                if (chapter !== currentChapter) {
                    const url = offline === null ? Videos.getTileURL(program, chapter) :
                        OfflineVideos.getAssetURL(offline, OfflineVideos.getTileName(chapter));
                    thumbnails.player.template.barWrap.style.setProperty('--thumbnail-url', `url(${url})`);
                    currentChapter = chapter;
                }
                thumbnails.container.style.backgroundSize = backgroundSize;
                thumbnails.container.style.backgroundPosition = backgroundPosition;
            };
        }

        // ビデオ視聴時はシークバー上に CM 区間を視覚的に表示する
        if (this.playback_mode === 'Video') {
            this.renderCMSeekbarSections();
        }

        // DPlayer に動画再生系のイベントハンドラーを登録する
        if (!(this.playback_mode === 'Live' && channels_store.channel.current.is_datachannel === true)) {
            this.setupVideoPlaybackHandler();
        }

        // DPlayer のフルスクリーン関係のメソッドを無理やり上書きし、KonomiTV の UI と統合する
        this.setupFullscreenHandler();

        // DPlayer の設定パネルを無理やり拡張し、KonomiTV 独自の項目を追加する
        this.setupSettingPanelHandler();

        // DPlayer のコントロールバー右下に YouTube スタイルのミニプレイヤー縮小ボタンを追加する
        this.setupMiniPlayerButtonHandler();

        // L字画面のクロップ設定が変更されたときのイベントハンドラーを登録する
        this.setupLShapedScreenCropHandler();

        // KonomiTV 本体の UI を含むプレイヤー全体のコンテナ要素がリサイズされたときのイベントハンドラーを登録する
        this.setupPlayerContainerResizeHandler();

        // プレイヤーのコントロール UI を表示する (初回実行)
        this.setControlDisplayTimer();

        // ビデオ視聴時のみ、指定されている場合は再生速度をレジュームし、指定秒数シークする
        if (this.playback_mode === 'Video') {
            // DPlayer の画質切り替え時にも現在の再生位置から HLS セグメントをロードさせるためのモンキーパッチを適用
            const dplayer_instance = this.player;
            const originalSwitchQuality = dplayer_instance.switchQuality.bind(dplayer_instance);
            dplayer_instance.switchQuality = (index: number): void => {
                const target_quality = dplayer_instance.options.video.quality?.[index];
                if (target_quality?.type === 'hls' && dplayer_instance.options?.pluginOptions?.hls &&
                    dplayer_instance.video && dplayer_instance.options.live !== true) {
                    // 画質切り替え前の再生位置を hls.js の startPosition に指定して、無駄な HLS セグメントの取得を抑止する
                    dplayer_instance.options.pluginOptions.hls.startPosition = dplayer_instance.video.currentTime;
                }
                originalSwitchQuality(index);

                // MSE は AAC のサンプル境界に合わせてシーク位置をわずかに補正する場合がある
                // DPlayer の画質切り替え完了判定が同じ位置へ戻し続けないよう、50ms 以内の補正値を現在位置として確定する
                if ((target_quality?.type === 'mpeg2toh264' || target_quality?.type === 'hls') && dplayer_instance.prevVideo !== null) {
                    const video = dplayer_instance.video;
                    const requested_time = dplayer_instance.prevVideoCurrentTime;
                    video.addEventListener('seeked', () => {
                        if (Math.abs(video.currentTime - requested_time) <= 0.05) {
                            dplayer_instance.prevVideoCurrentTime = video.currentTime;
                        }
                    }, {once: true});
                }
            };

            // 初回シークに付随するシークバーと通知を、再生バックエンドにかかわらず同じ状態へ揃える
            const apply_initial_seek = () => {
                if (this.player === null) return;

                // 録画マージンまたは再起動前の位置へ UI と再生状態を揃える。
                // TLV の初期化も並行しているため、この処理は先に表示された障害 notice を消してはならない。
                applyInitialPlaybackPosition({
                    player: this.player,
                    playbackPositionSeconds: initial_playback_position_seconds,
                    recordedDurationSeconds: player_store.recorded_program.recorded_video.duration,
                    recordingStartMarginSeconds: player_store.recorded_program.recording_start_margin,
                    suppressResumeNotice: is_url_playback_position,
                });
                console.log(`\u001b[31m[PlayerController] Seeking to ${initial_playback_position_seconds} seconds.`);
            };

            // 直接 TS 再生時は、ファイル全体のシーク範囲が判明した後に1回だけ位置を復元する
            // HLS は startPosition へ同じ値を渡しているため、初期化直後に UI と再生位置を同期する
            if (this.player.type === 'mpeg2toh264' && this.player.plugins.mpeg2toh264) {
                const mpeg2toh264_player = this.player.plugins.mpeg2toh264;
                mpeg2toh264_player.addEventListener('seekable', apply_initial_seek, {once: true});

                // 小さい録画ではリスナー登録前に seekable が確定するため、現在値でも復元できるようにする
                if (this.player.video.seekable.length > 0) {
                    mpeg2toh264_player.removeEventListener('seekable', apply_initial_seek);
                    apply_initial_seek();
                }
            } else {
                apply_initial_seek();
            }

            // 指定されている場合はプレイヤー再起動前の再生速度を復元する
            if (options.playback_rate !== null) {
                this.player.speed(options.playback_rate);
            }
        }

        // UI コンポーネントからプレイヤーに通知メッセージの送信を要求されたときのイベントハンドラーを登録する
        // このイベントは常にアプリケーション上で1つだけ登録されていなければならない
        player_store.event_emitter.off('SendNotification');  // SendNotification イベントの全てのイベントハンドラーを削除
        player_store.event_emitter.on('SendNotification', (event) => {
            if (this.destroyed === true || this.player === null) return;
            this.player.notice(event.message, event.duration, event.opacity, event.color);
        });

        // PlayerManager からプレイヤーの再起動が必要になったことを通知されたときのイベントハンドラーを登録する
        // このイベントは常にアプリケーション上で1つだけ登録されていなければならない
        // さもなければ使い終わった破棄済みの PlayerController が再起動イベントにより復活し、現在利用中の PlayerController と競合してしまう
        let is_player_restarting = false;  // 現在再起動中かどうか
        let delayed_restart_timer_id: number | null = null;  // コントロール UI 操作中に延期した再起動タイマーの ID
        player_store.event_emitter.off('PlayerRestartRequired');  // PlayerRestartRequired イベントの全てのイベントハンドラーを削除
        player_store.event_emitter.on('PlayerRestartRequired', async (event) => {

            // すでに破棄済みであれば何もしない
            if (this.destroyed === true || this.player === null) return;
            console.warn('\u001b[31m[PlayerController] PlayerRestartRequired event received. Message: ', event.message);

            // ライブ視聴: iOS 17.0 以下で mpegts.js がサポートされていない場合は再起動できない
            if (this.playback_mode === 'Live' && channels_store.channel.current.is_datachannel !== true && this.live_session_required === false && mpegts.isSupported() !== true) {  // mpegts.js 非対応環境では undefined が返る
                console.warn('\u001b[31m[PlayerController] PlayerRestartRequired event received, but mpegts.js is not supported. Ignored.');
                // iOS 17.0 以下は mpegts.js がサポートされていないため、再生できない
                this.player?.notice('iOS (Safari) 17.0 以下での視聴には対応していません。速やかに iOS を 17.1 以降に更新してください。', -1, undefined, '#FF6F6A');
                return;
            }

            // 既に再起動中であれば何もしない (再起動が重複して行われるのを防ぐ)
            if (is_player_restarting === true) {
                console.warn('\u001b[31m[PlayerController] PlayerRestartRequired event received, but already restarting. Ignored.');
                return;
            }
            // DPlayer の設定パネルや画質メニューを操作中に即座に再起動すると、
            // ユーザーが画質項目をクリックする前に DOM が作り直されてしまうため、操作が終わるまで少し待つ
            if (this.isPlayerSettingPanelInteracting() === true) {
                if (delayed_restart_timer_id === null) {
                    delayed_restart_timer_id = window.setTimeout(() => {
                        delayed_restart_timer_id = null;
                        if (this.destroyed === true) {
                            return;
                        }
                        player_store.event_emitter.emit('PlayerRestartRequired', event);
                    }, 1200);
                }
                console.warn('\u001b[31m[PlayerController] PlayerRestartRequired event delayed because the setting panel is being interacted with.');
                return;
            }
            is_player_restarting = true;

            // 現在の再生画質・再生速度・再生位置を取得
            // この情報がプレイヤー再起動後にレジュームされる
            const should_resume_quality = event.should_resume_quality !== false;
            const quality_index = this.player.qualityIndex ?? null;
            // 画質プロファイルの既定値を優先する場合は直前の画質を引き継がない
            const current_quality = should_resume_quality === true && this.player.options.video.quality && typeof quality_index === 'number'
                ? this.player.options.video.quality[quality_index]
                : null;
            const current_playback_rate = this.player.video.playbackRate ?? null;
            const current_time = this.player.video.currentTime ?? null;

            // PlayerController 自身を破棄
            await this.destroy();

            // ライブ視聴時のみ即座に再起動すると諸々問題があるので、少し待つ
            if (this.playback_mode === 'Live') {
                await Utils.sleep(0.5);
            }

            // PlayerController 自身を再初期化
            // 再起動完了時点でこの PlayerRestartRequired のイベントハンドラーは再登録されているはず
            await this.init({
                // 現在の再生画質・再生速度 (ビデオ視聴時のみ)・再生位置 (ビデオ視聴時のみ) を引き継ぐ
                default_quality: current_quality ? current_quality.name : null,
                playback_rate: this.playback_mode === 'Video' ? current_playback_rate : null,
                seek_seconds: this.playback_mode === 'Video' ? current_time : null,
            });
            is_player_restarting = false;

            // プレイヤー側にイベントの発火元から送られたメッセージ (プレイヤーを再起動中である旨) を通知する
            // 再初期化により、作り直した DPlayer が再び this.player にセットされているはず
            // 通知を表示してから PlayerController を破棄すると DPlayer の DOM 要素ごと消えてしまうので、DPlayer を作り直した後に通知を表示する
            assert(this.player !== null);
            if (event.message) {
                // 遅延時間が指定されていれば待つ
                await Utils.sleep(event.message_delay_seconds ?? 0);
                // 明示的にエラーメッセージではないことが指定されていればデフォルトの色で通知を表示する
                // デフォルトではメッセージは赤色で表示される
                const color = event.is_error_message === false ? undefined : '#FF6F6A';
                this.player.notice(event.message, undefined, undefined, color);
            }
        });

        // PlayerController.setControlDisplayTimer() の呼び出しを要求されたときのイベントハンドラーを登録する
        // このイベントは常にアプリケーション上で1つだけ登録されていなければならない
        player_store.event_emitter.off('SetControlDisplayTimer');  // SetControlDisplayTimer イベントの全てのイベントハンドラーを削除
        player_store.event_emitter.on('SetControlDisplayTimer', (event) => {
            this.setControlDisplayTimer(event.event, event.is_player_region_event, event.timeout_seconds);
        });

        // 録画再生時のみ: UI コンポーネントから指定秒数へのシークを要求されたときのイベントハンドラーを登録する
        // コメントリストからコメントをクリックした際などに利用される
        if (this.playback_mode === 'Video') {
            player_store.event_emitter.off('SeekRequest');  // SeekRequest イベントの全てのイベントハンドラーを削除
            player_store.event_emitter.on('SeekRequest', (event) => {
                if (this.destroyed === true || this.player === null) return;
                this.player.seek(event.playback_position);
                this.player.play();
            });
        }

        // プレイヤー再起動ボタンを DPlayer の UI に追加する (再生が止まった際などに利用する想定)
        // insertAdjacentHTML で .dplayer-icons-right の一番左側に配置する
        this.player.container.querySelector('.dplayer-icons.dplayer-icons-right')!.insertAdjacentHTML('afterbegin', `
            <div class="dplayer-icon dplayer-player-restart-icon" aria-label="プレイヤーを再起動"
                data-balloon-nofocus="" data-balloon-pos="up">
                <span class="dplayer-icon-content">
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 5V3.21c0-.45-.54-.67-.85-.35l-2.8 2.79c-.2.2-.2.51 0 .71l2.79 2.79c.32.31.86.09.86-.36V7c3.31 0 6 2.69 6 6c0 2.72-1.83 5.02-4.31 5.75c-.42.12-.69.52-.69.95c0 .65.62 1.16 1.25.97A7.991 7.991 0 0 0 20 13c0-4.42-3.58-8-8-8zm-6 8c0-1.34.44-2.58 1.19-3.59c.3-.4.26-.95-.09-1.31c-.42-.42-1.14-.38-1.5.1a7.991 7.991 0 0 0 4.15 12.47c.63.19 1.25-.32 1.25-.97c0-.43-.27-.83-.69-.95C7.83 18.02 6 15.72 6 13z"/></svg>
                </span>
            </div>
        `);
        // PlayerRestartRequired イベントとは異なり、通知メッセージなしで即座に PlayerController を再起動する
        this.player.container.querySelector('.dplayer-player-restart-icon')!.addEventListener('click', async () => {

            // 現在の再生画質・再生速度・再生位置を取得
            // この情報がプレイヤー再起動後にレジュームされる
            const current_quality = this.player?.qualityIndex ? this.player.options.video.quality![this.player.qualityIndex] : null;
            const current_playback_rate = this.player?.video.playbackRate ?? null;
            const current_time = this.player?.video.currentTime ?? null;

            // PlayerController 自身を破棄
            // このイベントは手動で再起動した際に実行されるものなので、再初期化までは待たずに即座に再初期化する
            await this.destroy();

            // PlayerController 自身を再初期化
            await this.init({
                // 現在の再生画質・再生速度 (ビデオ視聴時のみ)・再生位置 (ビデオ視聴時のみ) を引き継ぐ
                default_quality: current_quality ? current_quality.name : null,
                playback_rate: this.playback_mode === 'Video' ? current_playback_rate : null,
                seek_seconds: this.playback_mode === 'Video' ? current_time : null,
            });

            // 通知を表示してから PlayerController を破棄すると DPlayer の DOM 要素ごと消えてしまうので、DPlayer を作り直した後に通知を表示する
            if (player_store.live_stream_status !== 'Offline') {
                this.player?.notice('プレイヤーを再起動しました。', undefined, undefined, undefined);
            }
        });

        // Screen Wake Lock API を利用して画面の自動スリープを抑制する
        // 待つ必要はないので非同期で実行
        if ('wakeLock' in navigator) {
            navigator.wakeLock.request('screen').then((wake_lock) => {
                this.screen_wake_lock = wake_lock;  // 後で解除するために WakeLockSentinel を保持
                console.log('\u001b[31m[PlayerController] Screen Wake Lock API: Screen Wake Lock acquired.');
            });
        }

        // 各 PlayerManager を初期化・登録
        // ライブ視聴とビデオ視聴で必要な PlayerManager が異なる
        // この初期化順序は意図的 (入れ替えても動作するものもあるが、CaptureManager は KeyboardShortcutManager より先に初期化する必要がある)
        if (this.playback_mode === 'Live') {
            // ライブ視聴時に設定する PlayerManager
            this.player_managers = [
                ...(channels_store.channel.current.is_datachannel !== true ? [new LiveHistoryManager(this.player)] : []),
                ...(this.live_session_info !== null ? [new LiveSessionPlaybackManager(this.player, (reason) => {
                    // DPlayer 自体は残し、標準の通知と再起動ボタンを使う。
                    void this.live_session.close();
                    this.player?.pause();
                    player_store.is_loading = false;
                    player_store.is_video_buffering = false;
                    player_store.live_stream_status = 'Offline';
                    this.player?.notice(`${reason} プレイヤーの再起動ボタンで再試行できます。`, -1, undefined, '#FF6F6A');
                })] : []),
                ...(this.live_session_required === false && channels_store.channel.current.is_datachannel !== true ? [new LiveEventManager(this.player)] : []),
                ...(channels_store.channel.current.type !== 'IPTV' && channels_store.channel.current.is_datachannel !== true && this.live_session_required === false ?
                    [new LiveCommentManager(this.player)] : []),
                ...(this.live_session_required === false ? [this.player.quality?.type === 'tlv' ?
                    new TLVDataBroadcastingManager(this.player, this.playback_mode) :
                    new LiveDataBroadcastingManager(this.player)] : []),
                new CaptureManager(this.player, this.playback_mode),
                new DocumentPiPManager(this.player, this.playback_mode),
                new KeyboardShortcutManager(this.player, this.playback_mode),
                new MediaSessionManager(this.player, this.playback_mode),
            ];
        } else {
            // ビデオ視聴時に設定する PlayerManager
            this.player_managers = [
                ...(this.player.quality?.type === 'tlv' ? [new TLVDataBroadcastingManager(this.player, this.playback_mode)] : []),
                new RecordedCMSkipManager(this.player),
                new CaptureManager(this.player, this.playback_mode),
                new DocumentPiPManager(this.player, this.playback_mode),
                new KeyboardShortcutManager(this.player, this.playback_mode),
                new MediaSessionManager(this.player, this.playback_mode),
            ];
        }

        // 登録されている PlayerManager をすべて初期化
        // これにより各 PlayerManager での実際の処理が開始される
        // 同期処理すると時間が掛かるので、並行して実行する
        await Promise.all(this.player_managers.map((player_manager) => player_manager.init()));
        if (generation !== this.initialization_generation) return;

        if (session_open_error !== null) {
            await this.live_session.close();
            this.player.pause();
            player_store.is_loading = false;
            player_store.is_video_buffering = false;
            player_store.live_stream_status = 'Offline';
            this.player.notice(`${session_open_error} プレイヤーの再起動ボタンで再試行できます。`, -1, undefined, '#FF6F6A');
        }

        console.log('\u001b[31m[PlayerController] Initialized.');
    }


    /**
     * ビデオ視聴時、DPlayer のシークバー上に CM 区間を描画する
     */
    private renderCMSeekbarSections(): void {
        if (this.player === null) return;
        const player_store = usePlayerStore();
        const recorded_video = player_store.recorded_program?.recorded_video;
        if (!recorded_video) return;

        const bar_element = this.player.container.querySelector<HTMLDivElement>('.dplayer-bar');
        if (bar_element === null) return;

        // 既存の CM 区間要素があれば除去して冪等に再描画する
        bar_element.querySelector('.dplayer-cm-sections')?.remove();

        const segments = RecordedCMSkipManager.getCMSeekbarSegments(
            recorded_video.cm_sections,
            recorded_video.duration,
        );
        if (segments.length === 0) return;

        const container = document.createElement('div');
        container.className = 'dplayer-cm-sections';
        for (const segment of segments) {
            const segment_element = document.createElement('div');
            segment_element.className = 'dplayer-cm-section';
            segment_element.style.left = `${segment.left_percent}%`;
            segment_element.style.width = `${segment.width_percent}%`;
            container.appendChild(segment_element);
        }
        bar_element.appendChild(container);
    }


    /**
     * ライブ視聴: 現在の DPlayer の再生バッファを再生位置とバッファ秒数の差から取得する
     * ビデオ視聴時と、取得に失敗した場合は 0 を返す
     * @returns バッファ秒数
     */
    private getPlaybackBufferSeconds(): number {
        if (this.player === null) return 0;
        if (this.playback_mode === 'Live') {
            try {
                const buffered_range_count = this.player.video.buffered.length;
                const buffer_remain = this.player.video.buffered.end(buffered_range_count - 1) - this.player.video.currentTime;
                return Utils.mathFloor(buffer_remain, 3);
            } catch (error) {
                return 0;
            }
        } else {
            return 0;
        }
    }


    /**
     * まだ再生が開始できていない場合 (HTMLVideoElement.readyState < HAVE_FUTURE_DATA) に再生状態の復旧を試みる
     * 処理の完了を待つ必要はないので、基本 await せず非同期で実行すべき
     * 基本 Safari だとなぜか再生開始がうまく行かないことが多いので（自動再生まわりが影響してる？）、その対策として用意した処理
     */
    private async recoverPlayback(): Promise<void> {
        assert(this.player !== null);
        const player_store = usePlayerStore();

        // 1 秒待つ
        await Utils.sleep(1);

        // この時点で映像が停止していて、かつ readyState が HAVE_FUTURE_DATA な場合、復旧を試みる
        // Safari ではタイミングによっては this.player.video が null になる場合があるらしいので ? を付ける
        if (player_store.is_video_buffering === true && this.player?.video?.readyState < 3) {
            console.warn('\u001b[31m[PlayerController] Video still buffering. (HTMLVideoElement.readyState < HAVE_FUTURE_DATA) Trying to recover.');

            // 一旦停止して、0.25 秒間を置く
            this.player.video.pause();
            await Utils.sleep(0.25);

            // 再度再生を試みる
            try {
                await this.player.video.play();
            } catch (error) {
                assert(this.player !== null);
                console.warn('\u001b[31m[PlayerController] HTMLVideoElement.play() rejected. paused.');
                this.player.pause();
                return;  // 再生開始がリジェクトされた場合はここで終了
            }

            // さらに 0.5 秒待った時点で映像が停止している場合、復旧を試みる
            await Utils.sleep(0.5);
            if (player_store.is_video_buffering === true && this.player?.video?.readyState < 3) {
                console.warn('\u001b[31m[PlayerController] Video still buffering. (HTMLVideoElement.readyState < HAVE_FUTURE_DATA) Trying to recover.');

                // 一旦停止して、0.25 秒間を置く
                this.player.video.pause();
                await Utils.sleep(0.25);

                // 再度再生を試みる
                try {
                    await this.player.video.play();
                } catch (error) {
                    assert(this.player !== null);
                    console.warn('\u001b[31m[PlayerController] (retry) HTMLVideoElement.play() rejected. paused.');
                    this.player.pause();
                }
            }
        }
    }


    /**
     * DPlayer に動画再生系のイベントハンドラーを登録する
     * 特にライブ視聴ではここで適切に再生状態の管理 (再生可能かどうか、エラーが発生していないかなど) を行う必要がある
     */
    private setupVideoPlaybackHandler(): void {
        assert(this.player !== null);
        const channels_store = useChannelsStore();
        const player_store = usePlayerStore();
        const settings_store = useSettingsStore();
        const user_store = useUserStore();

        // ライブ視聴: 再生停止状態かつ現在の再生位置からバッファが 30 秒以上離れていないかを 60 秒おきに監視し、そうなっていたら強制的にシークする
        // mpegts.js の仕様上、MSE 側に未再生のバッファが貯まり過ぎると新規に SourceBuffer が追加できなくなるため、強制的に接続が切断されてしまう
        // 再生停止状態でも定期的にシークすることで、バッファが貯まりすぎないように調節する
        if (this.playback_mode === 'Live') {
            this.live_force_seek_interval_timer_cancel = Utils.setIntervalInWorker(() => {
                if (this.player === null) return;
                // mpeg2toh264 は変換済みバッファを自身で管理するため、強制同期は mpegts.js の再生時だけ実行する
                if (shouldForceLiveSync(this.player.type) === false) return;
                if ((this.player.video.paused && this.player.video.buffered.length >= 1) &&
                    (this.player.video.buffered.end(0) - this.player.video.currentTime > 30)) {
                    this.player.sync();
                }
            }, 60 * 1000);
        }

        // ビデオ視聴: ビデオストリームのアクティブ状態を維持するために 5 秒おきに Keep-Alive API にリクエストを送る
        // HLS プレイリストやセグメントのリクエストが行われたタイミングでも Keep-Alive が行われるが、
        // それだけではタイミング次第では十分ではないため、定期的に Keep-Alive を行う
        // Keep-Alive が行われなくなったタイミングで、サーバー側で自動的にビデオストリームの終了処理 (エンコードタスクの停止) が行われる
        // オフライン再生にはサーバー側セッションがなく、TLV パススルーもループ内で除外する
        if (this.playback_mode === 'Video' && player_store.is_offline_playback === false) {
            this.video_keep_alive_interval_timer_cancel = Utils.setIntervalInWorker(async () => {
                // 画質切り替えでベース URL が変わることも想定し、あえて毎回 API URL を取得している
                if (this.player === null) return;
                // 維持リクエストはサーバー側に VideoStream セッションがある HLS 再生時だけ送る
                if (shouldKeepVideoStreamAlive(this.player.type) === false) return;
                const api_quality = PlayerUtils.extractVideoAPIQualityFromDPlayer(this.player);
                const session_id = PlayerUtils.extractSessionIdFromDPlayer(this.player);
                await APIClient.put(`${Utils.api_base_url}/streams/video/${player_store.recorded_program.id}/${api_quality}/keep-alive?session_id=${session_id}`);
            }, 5 * 1000);
        }

        // 再生/停止されたときのイベント
        // デバイスの通知バーからの制御など、ブラウザの画面以外から動画の再生/停止が行われる事もあるため必要
        const on_play_or_pause = () => {
            if (this.player === null) return;
            player_store.is_video_paused = this.player.video.paused;
            // 停止された場合、ロード中でなければ Progress Circular を非表示にする
            if (this.player.video.paused === true && player_store.is_loading === false) {
                player_store.is_video_buffering = false;
            }
            // まだ設定パネルが表示されていたら非表示にする
            this.player.setting.hide();
            // プレイヤーのコントロール UI を表示する
            this.setControlDisplayTimer();
        };
        this.player.on('play', on_play_or_pause);
        this.player.on('pause', on_play_or_pause);

        // 再生が一時的に止まってバッファリングしているとき/再び再生されはじめたときのイベント
        // バッファリングの Progress Circular の表示を制御する
        this.player.on('waiting', () => {
            // Progress Circular を表示する
            player_store.is_video_buffering = true;
        });
        this.player.on('playing', () => {
            // ロード中 (映像が表示されていない) でなければ Progress Circular を非表示にする
            if (player_store.is_loading === false) {
                player_store.is_video_buffering = false;
            }
            // ライブ視聴: 再生が開始できていない場合に再生状態の復旧を試みる
            if (this.playback_mode === 'Live') {
                this.recoverPlayback();
            }
        });

        // DPlayer は画質切り替え完了時に再生速度を元へ戻すため、ライブ視聴のバッファ調整中は再度 0 にする
        // 必要なバッファが貯まった時点で on_canplay() が再生速度を 1 に戻し、背景写真を非表示にする
        this.player.on('quality_end', () => {
            if (this.playback_mode === 'Live' && this.player?.type === 'mpegts' && player_store.is_loading === true) {
                this.player.video.playbackRate = 0;
            }
        });

        // 今回 (DPlayer 初期化直後) と画質切り替え開始時の両方のタイミングで実行する必要がある処理
        // mpegts.js などの DPlayer のプラグインは画質切り替え時に一旦破棄されるため、再度イベントハンドラーを登録する必要がある
        const on_init_or_quality_change = async (is_initial: boolean) => {
            assert(this.player !== null);

            // ライブの初回背景はセッション作成前に設定済みなので、ここでは変更しない。
            // 録画の初期化と実際の画質切り替え時のみ、新しい背景写真を選ぶ。
            if (this.playback_mode !== 'Live' || !is_initial) {
                player_store.background_url = PlayerUtils.generatePlayerBackgroundURL();
            }

            // Raw MMTS とネットテレビも放送イベントに依存せず同じ背景表示を開始する。
            if (this.playback_mode === 'Live') {
                player_store.is_background_display = true;
            }

            // 実装上画質切り替え後にそのまま対応できない PlayerManager (LiveDataBroadcastingManager など) をここで再起動する
            // 初回実行時はそもそもまだ PlayerManager が一つも初期化されていないので、何も起こらない
            for (const player_manager of this.player_managers) {
                if (player_manager.restart_required_when_quality_switched === true) {
                    player_manager.destroy().then(() => player_manager.init());  // 非同期で実行
                }
            }

            // ライブ視聴時のみ
            if (this.playback_mode === 'Live') {

                // セッション再生の準備と失敗は LiveSessionPlaybackManager が所有する。
                // 放送用のバッファ待機や ONAir イベント待機へ進まない。
                if (this.live_session_required) return;

                // mpeg2toh264 によるオリジナル画質再生時のみの専用処理
                if (this.player.type === 'mpeg2toh264' && this.player.plugins.mpeg2toh264) {
                    player_store.is_loading = true;
                    player_store.is_background_display = true;

                    // 最初の映像が再生可能になった時点で背景と待機表示を解除する
                    let on_canplay_called = false;
                    const mpeg2toh264_player = this.player.plugins.mpeg2toh264;
                    const startup_timeout_id = window.setTimeout(() => {
                        if (this.destroyed === true || this.player?.plugins.mpeg2toh264 !== mpeg2toh264_player ||
                            on_canplay_called === true) return;
                        player_store.event_emitter.emit('PlayerRestartRequired', {
                            message: '再生開始までに時間が掛かっています。プレイヤーを再起動しています…',
                        });
                    }, 15 * 1000);  // 15 秒でタイムアウト
                    const on_canplay = () => {
                        if (this.player === null || on_canplay_called === true) return;
                        on_canplay_called = true;
                        window.clearTimeout(startup_timeout_id);
                        this.player.video.oncanplay = null;
                        this.player.video.oncanplaythrough = null;
                        player_store.is_loading = false;
                        player_store.is_video_buffering = false;
                        player_store.is_background_display = false;
                    };
                    this.player.video.oncanplay = on_canplay;
                    this.player.video.oncanplaythrough = on_canplay;

                    // 変換処理が失敗した場合は DPlayer のエラー表示を残し、プレイヤーを停止状態にする
                    mpeg2toh264_player.addEventListener('error', () => {
                        window.clearTimeout(startup_timeout_id);
                        this.player?.pause();
                    }, {once: true});
                    this.player.play();

                    // オリジナル画質では mpeg2toh264 自身がバッファを適切に管理してくれるため、mpegts.js 専用の同期処理はスキップする
                    return;
                }

                // mpegts.js のエラーログハンドラーを登録
                // 再生中に mpegts.js 内部でエラーが発生した際 (例: デバイスの通信が一時的に切断され、API からのストリーミングが途切れた際) に呼び出される
                // このエラーハンドラーでエラーをキャッチして、PlayerController の再起動を要求する
                // PlayerController 内部なので直接再起動してもいいのだが、PlayerController を再起動させる処理は共通化しておきたい
                this.player.plugins.mpegts?.on(mpegts.Events.ERROR, async (error_type: string, detail: string) => {

                    // DPlayer がすでに破棄されている場合は何もしない
                    if (this.player === null) {
                        return;
                    }

                    // すぐ再起動すると問題があるケースがあるので、少し待機する
                    await Utils.sleep(1);

                    // もしこの時点でオフラインの場合、ネットワーク接続の変更による接続切断の可能性が高いので、オンラインになるまで待機する
                    if (navigator.onLine === false) {
                        this.player.notice('現在ネットワーク接続がありません。オンラインになるまで待機しています…', undefined, undefined, '#FF6F6A');
                        console.warn('\u001b[31m[PlayerController] mpegts.js error event: Network error. Waiting for online...');
                        await Utils.waitUntilOnline();
                    }

                    // TLV の通常/降雨映像切り替え直後に発生した一時的なエラーでは、プレイヤーを再起動しない
                    if (this.shouldIgnoreTLVVideoSwitchError() === true) {
                        console.warn('\u001b[31m[PlayerController] mpegts.js error event ignored after TLV video track switch:', error_type, detail);
                        return;
                    }

                    // PlayerController の再起動を要求する
                    console.error('\u001b[31m[PlayerController] mpegts.js error event:', error_type, detail);
                    player_store.event_emitter.emit('PlayerRestartRequired', {
                        message: `再生中にエラーが発生しました。(${error_type}: ${detail}) プレイヤーを再起動しています…`,
                    });
                });

                // HTMLVideoElement ネイティブの再生時エラーのイベントハンドラーを登録
                // mpegts.js が予期せずクラッシュした場合など、意図せず発生してしまうことがある
                // Offline 以外であれば PlayerController の再起動を要求する
                this.player.on('error', async (event: MediaError) => {

                    // DPlayer がすでに破棄されているか、現在ライブストリームが Offline であれば何もしない
                    if (this.player === null || player_store.live_stream_status === 'Offline') {
                        return;
                    }

                    // すぐ再起動すると問題があるケースがあるので、少し待機する
                    await Utils.sleep(1);

                    // TLV の通常/降雨映像切り替え直後に発生した一時的なエラーでは、プレイヤーを再起動しない
                    if (this.shouldIgnoreTLVVideoSwitchError() === true) {
                        console.warn('\u001b[31m[PlayerController] HTMLVideoElement error event ignored after TLV video track switch:', this.player.video.error);
                        return;
                    }

                    if (this.player.video.error) {
                        console.error('\u001b[31m[PlayerController] HTMLVideoElement error event:', this.player.video.error);
                        player_store.event_emitter.emit('PlayerRestartRequired', {
                            message: `再生中にエラーが発生しました。(Native: ${this.player.video.error.code}: ${this.player.video.error.message}) プレイヤーを再起動しています…`,
                        });
                    } else {
                        // MediaError オブジェクトは場合によっては存在しないことがあるらしい…
                        // 存在しない場合は unknown error として扱う
                        player_store.event_emitter.emit('PlayerRestartRequired', {
                            message: '再生中にエラーが発生しました。(Native: unknown error) プレイヤーを再起動しています…',
                        });
                    }
                });

                // 必ず最初はローディング状態とする
                player_store.is_loading = true;

                // DPlayer のスマホ向け UI ではミュート解除用の音量ボタンがないため、PC 向け UI の保存値だけ参照する
                const should_keep_muted_after_live_startup =
                    this.player.container.classList.contains('dplayer-mobile') === false &&
                    localStorage.getItem('dplayer-is-muted') === 'true';

                // 再生準備中の音声を出さないため、一時的にミュートする
                // 保存済みミュートと区別し、volumechange 側で保存値を上書きしないようにする
                this.is_live_startup_temporary_muted = this.player.video.muted === false;
                this.player.video.muted = true;

                // この時点で HTMLVideoElement.paused が true のとき、再生できるようになるまで 0.05 秒間を開けて 5 回試す
                if (this.player.video.paused === true) {
                    let attempts = 0;
                    const maxAttempts = 5;  // 試行回数
                    const attemptInterval = 0.05;  // 試行間隔 (秒)
                    const attemptPlay = async (): Promise<void> => {
                        if (attempts >= maxAttempts) {
                            console.warn(`\u001b[31m[PlayerController] Failed to start playback after ${maxAttempts} attempts.`);
                            return;
                        }
                        try {
                            await this.player?.video.play();
                            console.log('\u001b[31m[PlayerController] Playback started successfully.');
                        } catch (error) {
                            console.warn(`\u001b[31m[PlayerController] Attempt ${attempts + 1} to start playback failed:`, error);
                            attempts++;
                            await Utils.sleep(attemptInterval);
                            await attemptPlay();
                        }
                    };
                    await attemptPlay();
                }

                // 再生準備ができた段階で再生バッファを調整し、再生準備ができた段階でローディング中の背景写真を非表示にするイベントハンドラーを登録
                let on_canplay_called = false;
                const on_canplay = async () => {

                    // 重複実行を回避する
                    if (this.player === null) return;
                    if (on_canplay_called === true) return;
                    this.player.video.oncanplay = null;
                    this.player.video.oncanplaythrough = null;
                    on_canplay_called = true;

                    // 再生バッファ調整のため、一旦停止させる
                    // this.player.video.pause() を使うとプレイヤーの UI アイコンが停止してしまうので、代わりに playbackRate を使う
                    console.log('\u001b[31m[PlayerController] Buffering...');
                    this.player.video.playbackRate = 0;

                    // 再生バッファが current_live_playback_buffer_seconds を超えるまで 0.1 秒おきに再生バッファをチェックする
                    // 再生バッファが current_live_playback_buffer_seconds を切ると再生が途切れやすくなるので (特に動きの激しい映像)、
                    // 再生開始までの時間を若干犠牲にして、再生バッファの調整と同期に時間を割く
                    // Raw MMTS は demuxer 側の短い startup gate と同じ値を使い、二重に数秒待たない
                    const live_playback_buffer_seconds = this.current_live_playback_buffer_seconds;  // 毎回取得すると負荷が掛かるのでキャッシュする
                    let current_playback_buffer_sec = this.getPlaybackBufferSeconds();
                    while (current_playback_buffer_sec < live_playback_buffer_seconds) {
                        await Utils.sleep(0.1);
                        current_playback_buffer_sec = this.getPlaybackBufferSeconds();
                    }

                    // 再生バッファ調整のため一旦停止していた再生を再び開始
                    this.player.video.playbackRate = 1;
                    console.log('\u001b[31m[PlayerController] Buffering completed.');

                    // ローディング状態を解除し、映像を表示する
                    player_store.is_loading = false;

                    // バッファリング中の Progress Circular を非表示にする
                    player_store.is_video_buffering = false;

                    // この時点で再生が開始できていない場合、再生状態の復旧を試みる
                    this.recoverPlayback();

                    if (channels_store.channel.current.is_radiochannel === true) {
                        // ラジオチャンネルでは引き続き映像の代わりとしてローディング中の背景写真を表示し続ける
                        player_store.is_background_display = true;
                    } else {
                        // ローディング中の背景写真をフェードアウト
                        player_store.is_background_display = false;
                    }

                    // ユーザーがミュートを保存している場合は、再生開始時のフェードインでミュートを解除しない
                    if (should_keep_muted_after_live_startup === true) {
                        this.is_live_startup_temporary_muted = false;
                    } else {
                        this.is_live_startup_temporary_muted = false;
                        this.player.video.muted = false;
                        // ミュート中でない場合だけフェードインする (いきなり再生されるよりも体験が良い)
                        // 開始音量を 0 に下げてから、保存されている音量まで徐々に上げる
                        this.player.video.volume = 0;
                        // 0.5 秒間かけて 0 から current_volume まで音量を上げる
                        const current_volume = this.player.user.get('volume');  // 0.0 ~ 1.0 の範囲
                        const volume_step = current_volume / 10;
                        for (let i = 0; i < 10; i++) {  // 10 回に分けて音量を上げる
                            await Utils.sleep(0.5 / 10);
                            // 音量が current_volume を超えないようにする
                            // 浮動小数点絡みの問題 (丸め誤差) が出るため小数第3位で切り捨てる
                            this.player.video.volume = Math.min(Utils.mathFloor(this.player.video.volume + volume_step, 3), current_volume);
                        }
                        // 最後に current_volume に設定し直す
                        // 上記ロジックでは丸め誤差の関係で完全に current_volume とは一致しないことがあるため
                        this.player.video.volume = current_volume;
                    }
                };
                this.player.video.oncanplay = on_canplay;
                this.player.video.oncanplaythrough = on_canplay;

                // TLV パススルーは DPlayer の生成直後から読み込みを開始するため、ハンドラー登録より先に
                // canplay / canplaythrough が発火していることがある。すでに再生可能なら待たずに loading を解除する。
                if (this.player.video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
                    void on_canplay();
                }

                // 万が一 canplay(through) が発火しなかった場合のために (ほぼ Safari 向け) 、
                // mpegts.js 側でメディア情報が取得できたタイミングでも再生開始を試みる
                // 特に Safari 18 以降では MSE の canplay(through) が場合によっては発火しなかったり、発火が異常に遅かったりする…
                // Safari 18 以降、MSE において canplay(through) の発火タイミングと readyState の値は信頼できない
                this.player.plugins.mpegts?.on(mpegts.Events.MEDIA_INFO, async (info: {[key: string]: any}) => {
                    console.log('\u001b[31m[PlayerController] mpegts.js media info:', info);
                    // 一応ブラウザネイティブの canplay(through) を優先したいので、0.25 秒待ってから再生開始を試みる
                    // 既に再生開始処理を実行済みの場合は実行しない
                    await Utils.sleep(0.25);
                    if (on_canplay_called === false) {
                        console.warn('\u001b[31m[PlayerController] mpegts.js media info fired, but canplay(through) event not fired. Trying to manually start playback.');
                        on_canplay();
                    }
                });

                // 万が一 canplay(through) が発火しなかった場合のために (ほぼ Safari 向け) 、
                // 非同期で 0.05 秒おきに直接 readyState === HAVE_ENOUGH_DATA かどうかを確認する
                // ほとんどのケースでは 先に上記 mpegts.js の MEDIA_INFO イベントが発火するため、この処理は実行されない
                (async () => {
                    let have_future_data_count = 0;
                    while (this.player !== null && this.player.video.readyState < 4) {
                        // プレイヤーが充分と判断する基準はまちまちでブラウザによっては HAVE_FUTURE_DATA のままタイムアウトするので
                        // HAVE_FUTURE_DATA がおおむね 5 秒つづけば HAVE_ENOUGH_DATA 扱いする
                        if (this.player.video.readyState < 3) {
                            have_future_data_count = 0;
                        } else if (++have_future_data_count > 100) {
                            break;
                        }
                        await Utils.sleep(0.05);
                    }
                    // ループを終えた時点で readyState === HAVE_ENOUGH_DATA になっているので、再生開始を試みる
                    // 既に再生開始処理を実行済みの場合は実行しない
                    await Utils.sleep(0.1);
                    if (on_canplay_called === false) {
                        console.warn('\u001b[31m[PlayerController] canplay(through) event not fired. Trying to manually start playback.');
                        on_canplay();
                    }
                })();

                // もしライブストリームのステータスが ONAir にも関わらず 15 秒以上バッファリング中で canplaythrough が発火しない場合、
                // ロードに失敗したとみなし PlayerController の再起動を要求する
                await Utils.sleep(15);
                if (this.destroyed === true || this.player === null) return;
                if (
                    player_store.live_stream_status === 'ONAir' &&
                    player_store.is_video_buffering === true &&
                    on_canplay_called === false &&
                    this.shouldIgnoreTLVVideoSwitchError() === false
                ) {
                    player_store.event_emitter.emit('PlayerRestartRequired', {
                        message: '再生開始までに時間が掛かっています。プレイヤーを再起動しています…',
                    });
                }

            // ビデオ視聴のみ
            } else {

                // HLS 画質にだけ hls.js / Native HLS 固有の処理を適用する。
                // TLV で plugins.hls が存在しないのは正常で、Native HLS フォールバックではない。
                const hls_plugin = this.player.plugins.hls;
                if (this.player.quality?.type === 'hls') {
                    if (hls_plugin !== undefined) {
                        // hls.js の初期化時に startPosition を指定したことで、シーク時に常に startPosition に対応する HLS セグメントが
                        // ロードされるようになってしまうため、画質切り替えが完了する前に startPosition をデフォルト値の -1 に無理やり戻す
                        // こうすることで startPosition を指定しつつ、シーク時は従来通りシーク先のセグメントから先読みが開始されるようになる
                        // 部分録画を同一番組の別ファイルから継ぎ合わせた仮想プレイリストでは、
                        // EXT-X-GAP が付いた未録画区間を hls.js が自動的に飛ばす。
                        // 前後の実セグメントが切り替わった時点で、その区間を一度だけユーザーへ知らせる。
                        let virtual_gap_ranges: Array<{ start: number; end: number }> = [];
                        let previous_fragment_end: number | null = null;
                        const notified_virtual_gap_ranges = new Set<string>();
                        hls_plugin.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
                            virtual_gap_ranges = [];
                            for (const fragment of data.details.fragments) {
                                if (fragment.gap !== true) continue;
                                const gap_start = fragment.start;
                                const gap_end = fragment.start + fragment.duration;
                                const previous_range = virtual_gap_ranges.at(-1);
                                if (previous_range !== undefined && gap_start <= previous_range.end + 0.25) {
                                    previous_range.end = Math.max(previous_range.end, gap_end);
                                } else {
                                    virtual_gap_ranges.push({ start: gap_start, end: gap_end });
                                }
                            }
                        });
                        hls_plugin.on(Hls.Events.FRAG_CHANGED, (_event, data) => {
                            if (previous_fragment_end !== null) {
                                const skipped_gap_range = virtual_gap_ranges.find((gap_range) => (
                                    gap_range.start >= previous_fragment_end! - 0.5 &&
                                    gap_range.end <= data.frag.start + 0.5
                                ));
                                if (skipped_gap_range !== undefined) {
                                    const range_key = `${skipped_gap_range.start}:${skipped_gap_range.end}`;
                                    if (notified_virtual_gap_ranges.has(range_key) === false) {
                                        const formatPosition = (seconds: number): string => {
                                            const rounded_seconds = Math.max(0, Math.round(seconds));
                                            const hours = Math.floor(rounded_seconds / 3600);
                                            const minutes = Math.floor((rounded_seconds % 3600) / 60);
                                            const remaining_seconds = rounded_seconds % 60;
                                            const minute_and_second = `${minutes.toString().padStart(2, '0')}:${remaining_seconds.toString().padStart(2, '0')}`;
                                            return hours > 0 ? `${hours.toString().padStart(2, '0')}:${minute_and_second}` : minute_and_second;
                                        };
                                        this.player?.notice(
                                            `${formatPosition(skipped_gap_range.start)}–${formatPosition(skipped_gap_range.end)} の未録画区間をスキップしました。`,
                                            undefined,
                                            undefined,
                                            '#FFA86A',
                                        );
                                        notified_virtual_gap_ranges.add(range_key);
                                    }
                                }
                            }
                            previous_fragment_end = data.frag.start + data.frag.duration;
                        });

                        const resetStartPosition = () => {
                            hls_plugin.off(Hls.Events.FRAG_BUFFERED, resetStartPosition);
                            hls_plugin.config.startPosition = -1;
                            const internal_hls = hls_plugin as unknown as {
                                streamController?: {
                                    startPosition?: number;
                                    nextLoadPosition?: number;
                                };
                            };
                            if (internal_hls.streamController) {
                                internal_hls.streamController.startPosition = -1;
                                if (hls_plugin.media) {
                                    internal_hls.streamController.nextLoadPosition = hls_plugin.media.currentTime;
                                }
                            }
                        };
                        hls_plugin.on(Hls.Events.FRAG_BUFFERED, resetStartPosition);

                        // 通常の HLS 配信が通信エラーで復旧不能になった場合だけ、同じ録画の保存版へ現在位置を保って切り替える
                        hls_plugin.on(Hls.Events.ERROR, async (_event, data) => {
                            if (data.fatal !== true || data.type !== Hls.ErrorTypes.NETWORK_ERROR ||
                                player_store.is_offline_playback === true || this.is_offline_fallback_in_progress === true) {
                                return;
                            }
                            this.is_offline_fallback_in_progress = true;
                            const offlineVideo = await OfflineVideos.getVideo(player_store.recorded_program.id);
                            if (this.destroyed === true || this.player === null || offlineVideo === null) {
                                this.is_offline_fallback_in_progress = false;
                                return;
                            }

                            // 保存時点の番組情報と保存世代を同時に切り替え、オンライン側の別ファイル情報を保存映像へ混在させない
                            player_store.recorded_program = offlineVideo.program;
                            player_store.is_offline_playback = true;
                            player_store.offline_video = offlineVideo;
                            player_store.event_emitter.emit('PlayerRestartRequired', {
                                message: '通信できないため、オフライン保存した映像へ切り替えました。',
                                should_resume_quality: false,
                                is_error_message: false,
                            });
                        });
                    } else if (shouldShowNativeHLSWarning(this.player.quality?.type, hls_plugin !== undefined)) {
                        // 実はなぜか hls.js を使わずとも Safari では普通に Native HLS 再生できてしまうようなので、警告を出しつつ何もしない
                        // DPlayer 側の機能により、Native HLS 再生であっても字幕は表示される
                        console.warn('\u001b[31m[PlayerController] hls.js plugin not found. (Native HLS playback may be supported on Safari.)');
                        this.player.notice('お使いの iOS / iPadOS Safari は hls.js での再生に対応していません。代わりに Native HLS での再生を試みますが、正常に再生できない可能性があります。',
                            undefined, undefined, '#FFA86A');
                    }
                }

                // 必ず最初はローディング状態で、背景写真を表示する
                player_store.is_loading = true;
                player_store.is_background_display = true;

                // 再生準備ができた段階でローディング中の背景写真を非表示にするイベントハンドラーを登録する。
                // TLV パススルーは DPlayer の生成直後から非同期で読み込みが始まるため、このハンドラーを登録する前に
                // canplay / canplaythrough が発火済みになることがある。その場合も後段の readyState チェックで確実に表示へ切り替える。
                let on_canplay_called = false;
                const on_canplay = async () => {

                    // 重複実行を回避する
                    if (this.player === null) return;
                    if (on_canplay_called === true) return;
                    this.player.video.oncanplay = null;
                    this.player.video.oncanplaythrough = null;
                    on_canplay_called = true;

                    // ローディング状態を解除し、映像を表示する
                    player_store.is_loading = false;

                    // バッファリング中の Progress Circular を非表示にする
                    player_store.is_video_buffering = false;

                    // ローディング中の背景写真をフェードアウト
                    player_store.is_background_display = false;
                };
                this.player.video.oncanplay = on_canplay;
                this.player.video.oncanplaythrough = on_canplay;

                // 高速なローカル配信や Range キャッシュでは、上記ハンドラーを設定した時点ですでに再生可能なことがある。
                // イベントの再発火を待つと watch-player--loading が残り、再生中の video まで opacity: 0 のまま隠れてしまう。
                if (this.player.video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
                    void on_canplay();
                }

                // HTMLVideoElement ネイティブの再生時エラーのイベントハンドラーを登録
                // HLS 再生時にブラウザが呼び出す HW デコーダーがクラッシュした場合など、意図せず発生してしまうことがある
                // プレイヤー自体の破棄・再生成以外では基本復旧できないので、PlayerController の再起動を要求する
                if (this.player.type !== 'mpeg2toh264') this.player.on('error', async (event: MediaError) => {

                    // DPlayer がすでに破棄されていれば何もしない
                    if (this.player === null) {
                        return;
                    }

                    // ライブ視聴時とは異なり、録画なので待たなくても再起動できる
                    if (this.player.video.error) {
                        console.error('\u001b[31m[PlayerController] HTMLVideoElement error event:', this.player.video.error);
                        player_store.event_emitter.emit('PlayerRestartRequired', {
                            message: `再生中にエラーが発生しました。(Native: ${this.player.video.error.code}: ${this.player.video.error.message}) プレイヤーを再起動しています…`,
                        });
                    } else {
                        // MediaError オブジェクトは場合によっては存在しないことがあるらしい…
                        // 存在しない場合は unknown error として扱う
                        player_store.event_emitter.emit('PlayerRestartRequired', {
                            message: '再生中にエラーが発生しました。(Native: unknown error) プレイヤーを再起動しています…',
                        });
                    }
                });

                // mpeg2toh264 の再生中になんらかの再生エラーが発生した場合は、エラー状態を明示するために自動で HLS 画質へ切り替わらないようにする
                if (this.player.type === 'mpeg2toh264' && this.player.plugins.mpeg2toh264) {
                    this.player.plugins.mpeg2toh264.addEventListener('error', () => {
                        this.player?.pause();
                    }, {once: true});
                }
            }
        };

        // 初回実行
        on_init_or_quality_change(true);

        // 画質切り替え開始時のイベント
        this.player.on('quality_start', () => on_init_or_quality_change(false));

        // 動画の統計情報の表示/非表示を切り替える隠しコマンドのイベントハンドラーを登録
        // iOS / iPadOS Safari では DPlayer 側の contextmenu が長押ししても発火しないため、代替の表示手段として用意
        // 番組情報タブ内の NEXT >> を 500ms 以内に3回連続でタップすると統計情報の表示/非表示が切り替わる
        // イベントを重複定義しないように、あえて ontouchstart を使う
        let tap_count = 0;
        let last_tap = 0;
        const element = document.querySelector<HTMLDivElement>('.program-info__next');
        if (element !== null) {
            element.ontouchstart = () => {
                if (this.player === null) return;
                const current_time = new Date().getTime();
                const time_difference = current_time - last_tap;
                if (time_difference < 500 && time_difference > 0) {
                    tap_count++;
                    if (tap_count === 3) {
                        this.player.infoPanel.toggle();
                        tap_count = 0;
                    }
                }
                last_tap = current_time;
            };
        }

        // ビデオ視聴時のみ実行する処理
        if (this.playback_mode === 'Video') {
            const sync_video_duration = () => {
                if (!this.player || !this.player.video) return;
                if (Number.isFinite(this.player.video.duration) && this.player.video.duration > 0) {
                    player_store.video_duration = this.player.video.duration;
                }
            };
            this.player.on('loadedmetadata', sync_video_duration);
            this.player.on('durationchange', sync_video_duration);
            sync_video_duration();

            // 再生位置の変更（再生の進行状況）を Comment.vue にイベントとして通知する
            this.player.on('timeupdate', () => {
                if (!this.player || !this.player.video) {
                    return;
                }
                sync_video_duration();
                // テレビへの再生引き継ぎ (RemoteHandoff) が視聴画面の外から現在位置を読めるよう、随時 PlayerStore へも反映する
                player_store.video_playback_position = this.player.video.currentTime;
                player_store.event_emitter.emit('PlaybackPositionChanged', {
                    playback_position: this.player.video.currentTime,
                });
            });

            // 履歴同期が起きた瞬間に実プレイヤーの現在位置を読む。独立した上報は行わない。
            this.history_progress_source_cleanup?.();
            const history_video_id = player_store.recorded_program.id;
            this.history_progress_source_cleanup = Settings.bindPlaybackProgress(() => {
                const video = this.player?.video;
                if (!video || player_store.recorded_program.id !== history_video_id || player_store.is_offline_playback ||
                    !Number.isFinite(video.duration) || video.duration <= 0 || !Number.isFinite(video.currentTime)) {
                    return null;
                }
                return {video_id: history_video_id, playback_position: video.currentTime, duration: video.duration};
            });

            // 視聴履歴の更新処理
            // timeupdate イベントを間引いて処理
            // ここで登録したイベントは、destroy() を実行した際にプレイヤーごと破棄される
            let last_timeupdate_fired_at = 0;
            this.player.on('timeupdate', () => {
                if (!this.player || !this.player.video) {
                    return;
                }
                // 前回 timeupdate イベントが発火した時刻から WATCHED_HISTORY_UPDATE_INTERVAL 秒間は処理を実行しない（間引く）
                const now = dayjs().valueOf();
                if (now - last_timeupdate_fired_at < PlayerController.WATCHED_HISTORY_UPDATE_INTERVAL * 1000) {
                    return;
                }
                last_timeupdate_fired_at = now;
                const current_time = this.player.video.currentTime;
                const video_id = player_store.recorded_program.id;
                const history_index = settings_store.settings.watched_history.findIndex(
                    history => history.video_id === video_id
                );
                // 視聴履歴が既に登録されている場合のみ、現在の再生位置を更新
                if (history_index !== -1) {
                    settings_store.settings.watched_history[history_index].last_playback_position = current_time;
                    settings_store.settings.watched_history[history_index].updated_at = Utils.time();
                    console.log(`\u001b[31m[PlayerController] Last playback position updated. (Video ID: ${video_id}, last_playback_position: ${current_time})`);
                }
            });

            // 視聴開始から WATCHED_HISTORY_THRESHOLD_SECONDS 秒間このページが開かれ続けていたら、視聴履歴に追加する
            this.watched_history_threshold_timer_id = window.setTimeout(() => {
                if (!this.player || !this.player.video) {
                    return;
                }
                const video_id = player_store.recorded_program.id;
                const history_index = settings_store.settings.watched_history.findIndex(
                    history => history.video_id === video_id
                );
                // まだ視聴履歴に存在しない場合のみ追加
                if (history_index === -1) {
                    // 視聴履歴が最大件数に達している場合は、最も古い履歴を削除
                    if (settings_store.settings.watched_history.length >= settings_store.settings.video_watched_history_max_count) {
                        // 最も古い created_at のタイムスタンプを持つ履歴のインデックスを探す
                        const oldest_index = settings_store.settings.watched_history.reduce((oldest_idx, current, idx, arr) => {
                            return current.created_at < arr[oldest_idx].created_at ? idx : oldest_idx;
                        }, 0);
                        // 最も古い履歴を削除
                        settings_store.settings.watched_history.splice(oldest_index, 1);
                    }
                    settings_store.settings.watched_history.push({
                        video_id: video_id,
                        last_playback_position: this.player.video.currentTime,
                        created_at: Utils.time(),  // 秒単位
                        updated_at: Utils.time(),  // 秒単位
                    });
                    console.log(`\u001b[31m[PlayerController] Watched history added. (Video ID: ${video_id}, last_playback_position: ${this.player.video.currentTime})`);
                }
            }, PlayerController.WATCHED_HISTORY_THRESHOLD_SECONDS * 1000);
        }
    }


    /**
     * DPlayer のフルスクリーン関係のメソッドを無理やり上書きし、KonomiTV の UI と統合する
     * 上書き元のコードは https://github.com/tsukumijima/DPlayer/blob/master/src/ts/fullscreen.ts にある
     */
    private setupFullscreenHandler(): void {
        assert(this.player !== null);
        const player_store = usePlayerStore();

        // フルスクリーンにするコンテナ要素 (ページ全体)
        const fullscreen_container = document.body;

        // フルスクリーンかどうか
        this.player.fullScreen.isFullScreen = (type?: DPlayerType.FullscreenType) => {
            return !!(document.fullscreenElement || document.webkitFullscreenElement);
        };

        // フルスクリーンをリクエスト
        this.player.fullScreen.request = (type?: DPlayerType.FullscreenType) => {
            assert(this.player !== null);
            // すでにフルスクリーンだったらキャンセルする
            if (this.player.fullScreen.isFullScreen()) {
                this.player.fullScreen.cancel();
                return;
            }
            // ミニプレイヤー表示中にフルスクリーンを要求された場合は、先に通常視聴へ展開する
            if (player_store.is_mini) {
                player_store.presentation = 'expanded';
            }
            // フルスクリーンをリクエスト
            // Safari は webkit のベンダープレフィックスが必要
            fullscreen_container.requestFullscreen = fullscreen_container.requestFullscreen || fullscreen_container.webkitRequestFullscreen;
            if (fullscreen_container.requestFullscreen) {
                fullscreen_container.requestFullscreen();
            } else {
                // フルスクリーンがサポートされていない場合はエラーを表示
                this.player.notice('iPhone Safari は動画のフルスクリーン表示に対応していません。', undefined, undefined, '#FF6F6A');
                return;
            }
            // 画面の向きを横に固定 (Screen Orientation API がサポートされている場合)
            if (screen.orientation) {
                screen.orientation.lock('landscape').catch(() => {});
            }
        };

        // フルスクリーンをキャンセル
        this.player.fullScreen.cancel = (type?: DPlayerType.FullscreenType) => {
            // フルスクリーンを終了
            // Safari は webkit のベンダープレフィックスが必要
            document.exitFullscreen = document.exitFullscreen || document.webkitExitFullscreen;
            if (document.exitFullscreen) {
                document.exitFullscreen();
            }
            // 画面の向きの固定を解除
            if (screen.orientation) {
                screen.orientation.unlock();
            }
        };

        // フルスクリーン状態が変化した時のイベントハンドラーを登録
        // 複数のイベントを重複登録しないよう、あえて onfullscreenchange を使う
        const fullscreen_handler = () => {
            assert(this.player !== null);
            player_store.is_fullscreen = this.player.fullScreen.isFullScreen() === true;
        };
        if (fullscreen_container.onfullscreenchange !== undefined) {
            fullscreen_container.onfullscreenchange = fullscreen_handler;
        } else if (fullscreen_container.onwebkitfullscreenchange !== undefined) {
            fullscreen_container.onwebkitfullscreenchange = fullscreen_handler;
        }
    }


    /**
     * DPlayer の設定パネルを無理やり拡張し、KonomiTV 独自の項目を追加する
     */
    private setupSettingPanelHandler(): void {
        assert(this.player !== null);
        const player_store = usePlayerStore();
        const settings_store = useSettingsStore();

        // 設定パネルの開閉を把握するためモンキーパッチを追加し、PlayerStore に通知する
        const original_hide = this.player.setting.hide;
        const original_show = this.player.setting.show;
        this.player.setting.hide = () => {
            if (this.player === null) return;
            original_hide.call(this.player.setting);
            player_store.is_player_setting_panel_open = false;
        };
        this.player.setting.show = () => {
            if (this.player === null) return;
            // DPlayer の設定ボタンは表示中でも常に show() を呼ぶため、再度押したときは閉じる
            // 実際の DOM 状態を判定に使い、Store の状態が一時的にずれていても開閉操作を正しく反映する
            if (this.player.template.settingBox.classList.contains('dplayer-setting-box-open') === true) {
                original_hide.call(this.player.setting);
                player_store.is_player_setting_panel_open = false;
            } else {
                original_show.call(this.player.setting);
                player_store.is_player_setting_panel_open = true;
            }
        };

        const is_offline_playback = this.playback_mode === 'Video' && player_store.is_offline_playback === true;

        // CM 区間は録画メタデータに含まれるため、オンライン・オフラインを問わず録画再生時に切り替えられる。
        if (this.playback_mode === 'Video') {
            this.player.template.audio.insertAdjacentHTML('afterend', `
                <div class="dplayer-setting-item dplayer-setting-auto-skip-cm">
                    <span class="dplayer-label">CM自動スキップ</span>
                    <div class="dplayer-toggle">
                        <input class="dplayer-auto-skip-cm-setting-input" type="checkbox" name="dplayer-toggle-auto-skip-cm">
                        <label for="dplayer-toggle-auto-skip-cm" style="--theme-color:#E64F97"></label>
                    </div>
                </div>
            `);
            const auto_skip_cm_button = this.player.container.querySelector<HTMLElement>('.dplayer-setting-auto-skip-cm')!;
            const auto_skip_cm_input = auto_skip_cm_button.querySelector<HTMLInputElement>('.dplayer-auto-skip-cm-setting-input')!;
            auto_skip_cm_input.checked = settings_store.settings.video_auto_skip_cm;
            auto_skip_cm_button.addEventListener('click', () => {
                auto_skip_cm_input.checked = !auto_skip_cm_input.checked;
                settings_store.settings.video_auto_skip_cm = auto_skip_cm_input.checked;
            });
        }

        // オフライン再生では通信節約モードや画質プロファイル切り替えは無関係なので、該当スイッチを設定パネルへ追加しない
        if (is_offline_playback === false && this.live_session_required === false) {
            // モバイル回線プロファイルに切り替えるボタンを動的に追加する
            // DPlayer の設定パネルは画質・音声・再生速度の順なので、再生速度の直後へ挿入する
            // ライブでは再生速度項目が非表示のため、見た目上は音声の直下に出る
            this.player.template.speed.insertAdjacentHTML('afterend', `
                <div class="dplayer-setting-item dplayer-setting-mobile-profile">
                    <span class="dplayer-label">モバイル回線向け画質</span>
                    <div class="dplayer-toggle">
                        <input class="dplayer-mobile-profile-setting-input" type="checkbox" name="dplayer-toggle-mobile-profile">
                        <label for="dplayer-toggle-mobile-profile" style="--theme-color:#E64F97"></label>
                    </div>
                </div>
            `);

            const toggle_mobile_profile_input = this.player.container.querySelector<HTMLInputElement>('.dplayer-mobile-profile-setting-input')!;
            const toggle_mobile_profile_button = this.player.container.querySelector<HTMLDivElement>('.dplayer-setting-mobile-profile')!;

            // デフォルトのチェック状態を画質プロファイルタイプに合わせる
            toggle_mobile_profile_input.checked = this.quality_profile_type === 'Cellular';
            // モバイル回線プロファイルに切り替えるボタンがクリックされた時のイベントハンドラーを登録
            toggle_mobile_profile_button.addEventListener('click', () => {
                // チェックボックスの状態を切り替える
                toggle_mobile_profile_input.checked = !toggle_mobile_profile_input.checked;
                // 画質プロファイルをモバイル回線向けに切り替えてから、プレイヤーを再起動
                if (toggle_mobile_profile_input.checked) {
                    this.quality_profile_type = 'Cellular';
                    player_store.selected_quality_profile_type = this.quality_profile_type;
                    player_store.event_emitter.emit('PlayerRestartRequired', {
                        message: 'モバイル回線向けの画質プロファイルに切り替えました。',
                        // 他の通知と被らないように、メッセージを遅らせて表示する
                        message_delay_seconds: this.quality_profile.tv_low_latency_mode || this.playback_mode === 'Video' ? 2 : 4.5,
                        is_error_message: false,
                        // モバイル回線プロファイル切り替え時、切り替え後の画質プロファイルのデフォルト画質を優先する
                        should_resume_quality: false,
                    });
                // 画質プロファイルを Wi-Fi 回線向けに切り替えてから、プレイヤーを再起動
                } else {
                    this.quality_profile_type = 'Wi-Fi';
                    player_store.selected_quality_profile_type = this.quality_profile_type;
                    player_store.event_emitter.emit('PlayerRestartRequired', {
                        message: 'Wi-Fi 回線向けの画質プロファイルに切り替えました。',
                        // 他の通知と被らないように、メッセージを遅らせて表示する
                        message_delay_seconds: this.quality_profile.tv_low_latency_mode || this.playback_mode === 'Video' ? 2 : 4.5,
                        is_error_message: false,
                        // Wi-Fi プロファイル切り替え時、切り替え後の画質プロファイルのデフォルト画質を優先する
                        should_resume_quality: false,
                    });
                }
            });
        }

        // 設定パネルにL字画面のクロップ設定を表示するボタンを動的に追加する
        this.player.template.settingOriginPanel.insertAdjacentHTML('beforeend', `
            <div class="dplayer-setting-item dplayer-setting-lshaped-screen-crop">
                <span class="dplayer-label">Ｌ字画面のクロップ</span>
                <div class="dplayer-toggle">
                    <svg xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="0 0 32 32">
                        <path d="M22 16l-10.105-10.6-1.895 1.987 8.211 8.613-8.211 8.612 1.895 1.988 8.211-8.613z"></path>
                    </svg>
                </div>
            </div>
        `);

        // L字画面のクロップ設定モーダルを表示するボタンがクリックされたときのイベントハンドラーを登録
        this.player.template.settingOriginPanel.querySelector('.dplayer-setting-lshaped-screen-crop')!.addEventListener('click', () => {
            assert(this.player !== null);
            // 設定パネルを閉じる
            this.player.setting.hide();
            // L字画面のクロップ設定モーダルを表示する
            player_store.lshaped_screen_crop_settings_modal = true;
        });

        // 設定パネルにショートカット一覧を表示するボタンを動的に追加する
        // スマホなどのタッチデバイスでは基本キーボードが使えないため、タッチデバイスの場合はボタンを表示しない
        if (Utils.isTouchDevice() === false) {
            this.player.template.settingOriginPanel.insertAdjacentHTML('beforeend', `
                <div class="dplayer-setting-item dplayer-setting-keyboard-shortcut">
                    <span class="dplayer-label">キーボードショートカット</span>
                    <div class="dplayer-toggle">
                        <svg xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="0 0 32 32">
                            <path d="M22 16l-10.105-10.6-1.895 1.987 8.211 8.613-8.211 8.612 1.895 1.988 8.211-8.613z"></path>
                        </svg>
                    </div>
                </div>
            `);

            // ショートカット一覧モーダルを表示するボタンがクリックされたときのイベントハンドラーを登録
            this.player.template.settingOriginPanel.querySelector('.dplayer-setting-keyboard-shortcut')!.addEventListener('click', () => {
                assert(this.player !== null);
                // 設定パネルを閉じる
                this.player.setting.hide();
                // ショートカットキー一覧モーダルを表示する
                player_store.shortcut_key_modal = true;
            });
        }
    }


    /**
     * DPlayer のコントロールバー右下にミニプレイヤー縮小ボタンを追加する
     */
    private setupMiniPlayerButtonHandler(): void {
        assert(this.player !== null);
        const existing_button = this.player.container.querySelector('.dplayer-miniplayer-icon');
        if (existing_button !== null) {
            existing_button.remove();
        }
        const anchor = this.player.container.querySelector('.dplayer-pip-icon') ??
            this.player.container.querySelector('.dplayer-full-icon');
        if (anchor === null) return;

        anchor.insertAdjacentHTML('beforebegin', `
            <button type="button" class="dplayer-icon dplayer-miniplayer-icon" aria-label="ミニプレイヤー (I)"
                data-balloon-nofocus="" data-balloon-pos="up">
                <span class="dplayer-icon-content">
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
                        <path d="M21 3H3c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H3V5h18v14zm-10-7h9v6h-9z"/>
                    </svg>
                </span>
            </button>
        `);
        const miniplayer_button = this.player.container.querySelector<HTMLButtonElement>('.dplayer-miniplayer-icon');
        miniplayer_button?.addEventListener('click', (event) => {
            event.stopPropagation();
            void playbackSession.minimizeAndNavigate();
        });
    }


    /*
     * L字画面のクロップ設定に応じて映像のクロップを変更する
     */
    private setupLShapedScreenCropHandler(): void {
        assert(this.player !== null);
        const settings_store = useSettingsStore();

        // Deinterlacer の動作中は video と Canvas をまとめたコンテナへ同じクロップ変形を適用する
        const get_video_element = (): HTMLElement => {
            const deinterlacer = this.player?.plugins.mpeg2toh264?.deinterlacer;
            if (deinterlacer instanceof Deinterlacer && deinterlacer.running === true) {
                return deinterlacer.container;
            }
            return this.player!.video;
        };
        let video_element = get_video_element();
        // 画質切り替え後に新しい映像要素が生成されるため、画質切り替え後にリサイズ対象を更新する
        this.player.on('quality_end', () => {
            if (!this.player || !this.player.video) {
                return;
            }
            video_element.style.position = '';
            video_element.style.transform = '';
            video_element.style.transformOrigin = '';
            video_element = get_video_element();
            crop();
        });
        // デインタレース用 Canvas は映像の走査方式が判明した後に動き始めるため、再生可能時にも対象を更新する
        this.player.on('canplay', () => {
            const current_video_element = get_video_element();
            if (video_element !== current_video_element) {
                video_element.style.position = '';
                video_element.style.transform = '';
                video_element.style.transformOrigin = '';
                video_element = current_video_element;
                crop();
            }
        });

        // 現在の設定状態を DOM に反映する関数
        // 以前 TVRemotePlus で実装した際のコードをほぼそのまま移植した
        // ref: https://github.com/tsukumijima/TVRemotePlus/blob/master/htdocs/files/index.js#L410-L536
        const crop = () => {

            // L字画面のクロップが無効なときはスタイルを削除
            if (settings_store.settings.lshaped_screen_crop_enabled === false) {
                video_element.style.position = '';
                video_element.style.transform = '';
                video_element.style.transformOrigin = '';
                return;
            }

            // 現在の設定値を取得
            const lshaped_screen_crop_zoom_level = settings_store.settings.lshaped_screen_crop_zoom_level;
            const lshaped_screen_crop_x_position = settings_store.settings.lshaped_screen_crop_x_position;
            const lshaped_screen_crop_y_position = settings_store.settings.lshaped_screen_crop_y_position;
            const lshaped_screen_crop_zoom_origin = settings_store.settings.lshaped_screen_crop_zoom_origin;

            // 全てデフォルト（オフ）状態ならスタイルを削除
            // 空文字を入れると style 属性から当該スタイルが除去される
            if (lshaped_screen_crop_zoom_level === 100 && lshaped_screen_crop_x_position === 0 && lshaped_screen_crop_y_position === 0) {
                video_element.style.position = '';
                video_element.style.transform = '';
                video_element.style.transformOrigin = '';
            } else {
                // transform をクリア
                video_element.style.position = 'relative';
                video_element.style.transform = '';

                // 拡大起点別に
                switch (lshaped_screen_crop_zoom_origin) {
                    // 右上
                    case 'TopRight': {
                        // 拡大起点を右上に設定
                        video_element.style.transformOrigin = 'right top';
                        // 動画の表示サイズを 100% として、拡大率を超えない範囲で座標をずらす
                        video_element.style.transform += `translateX(${(lshaped_screen_crop_zoom_level - 100) * (lshaped_screen_crop_x_position / 100)}%) `;
                        video_element.style.transform += `translateY(-${(lshaped_screen_crop_zoom_level - 100) * (lshaped_screen_crop_y_position / 100)}%) `;
                        break;
                    }
                    // 右下
                    case 'BottomRight': {
                        // 拡大起点を右下に設定
                        video_element.style.transformOrigin = 'right bottom';
                        // 動画の表示サイズを 100% として、拡大率を超えない範囲で座標をずらす
                        video_element.style.transform += `translateX(${(lshaped_screen_crop_zoom_level - 100) * (lshaped_screen_crop_x_position / 100)}%) `;
                        video_element.style.transform += `translateY(${(lshaped_screen_crop_zoom_level - 100) * (lshaped_screen_crop_y_position / 100)}%) `;
                        break;
                    }
                    // 左上
                    case 'TopLeft': {
                        // 拡大起点を左上に設定
                        video_element.style.transformOrigin = 'left top';
                        // 動画の表示サイズを 100% として、拡大率を超えない範囲で座標をずらす
                        video_element.style.transform += `translateX(-${(lshaped_screen_crop_zoom_level - 100) * (lshaped_screen_crop_x_position / 100)}%) `;
                        video_element.style.transform += `translateY(-${(lshaped_screen_crop_zoom_level - 100) * (lshaped_screen_crop_y_position / 100)}%) `;
                        break;
                    }
                    // 左下
                    case 'BottomLeft': {
                        // 拡大起点を左下に設定
                        video_element.style.transformOrigin = 'left bottom';
                        // 動画の表示サイズを 100% として、拡大率を超えない範囲で座標をずらす
                        video_element.style.transform += `translateX(-${(lshaped_screen_crop_zoom_level - 100) * (lshaped_screen_crop_x_position / 100)}%) `;
                        video_element.style.transform += `translateY(${(lshaped_screen_crop_zoom_level - 100) * (lshaped_screen_crop_y_position / 100)}%) `;
                        break;
                    }
                }

                // video 要素を拡大
                // transform は後ろから適用されるため、先にリサイズしておかないと正しく座標をずらせない
                // ref: https://techblog.kayac.com/css-transform-tips
                video_element.style.transform += `scale(${lshaped_screen_crop_zoom_level / 100})`;
            }
        };

        // 初回実行
        crop();

        // 設定値が変更されたときに実行
        this.lshaped_screen_crop_watchers = [
            watch(() => settings_store.settings.lshaped_screen_crop_enabled, crop, { immediate: true }),
            watch(() => settings_store.settings.lshaped_screen_crop_zoom_level, crop, { immediate: true }),
            watch(() => settings_store.settings.lshaped_screen_crop_x_position, crop, { immediate: true }),
            watch(() => settings_store.settings.lshaped_screen_crop_y_position, crop, { immediate: true }),
            watch(() => settings_store.settings.lshaped_screen_crop_zoom_origin, crop, { immediate: true }),
        ];
    }


    /**
     * KonomiTV 本体の UI を含むプレイヤー全体のコンテナ要素がリサイズされたときのイベントハンドラーを登録する
     */
    private setupPlayerContainerResizeHandler(): void {

        // 監視対象のプレイヤー全体のコンテナ要素
        const player_container_element = document.querySelector('.watch-player')!;

        // プレイヤー全体のコンテナ要素がリサイズされた際に発火するイベント
        const resize_handler = () => {

            // コメント描画領域の要素
            if (this.player?.danmaku == null) return;
            const comment_area_element = this.player.danmaku.container;

            // コメント描画領域の幅から算出した、映像の要素の幅/高さ (px)
            // 実際の映像の要素の幅は BML ブラウザの ShadowDOM 内に入ると正確な算出ができないため、代わりにコメント描画領域の幅を使って算出する
            const video_element_width = comment_area_element.clientWidth;
            const video_element_height = comment_area_element.clientWidth * (9 / 16);

            // プレイヤー全体と映像の高さの差（レターボックス）から、コメント描画領域の高さを狭める必要があるかを判定する
            // 2で割っているのは単体の差を測るため
            if (player_container_element === null || player_container_element.clientHeight === null) return;
            const letter_box_height = (player_container_element.clientHeight - video_element_height) / 2;

            // コメント描画領域の高さがしきい値より小さい場合、コメント描画領域のアスペクト比を狭める
            // しきい値はデバイスの画面サイズや向きによって異なる
            // ミニプレイヤーやスマホ縦画面ではコメント描画領域を狭める必要がある上部のヘッダーがないため、しきい値を 0 にする
            const player_store = usePlayerStore();
            const threshold = (player_store.is_mini || Utils.isSmartphoneVertical()) ? 0 : Utils.isSmartphoneHorizontal() ? 50 : 66;
            if (letter_box_height < threshold) {

                // コメント描画領域に必要な上下マージン
                const comment_area_vertical_margin = (threshold - letter_box_height) * 2;

                // 狭めるコメント描画領域の幅
                // 映像の要素の幅をそのまま利用する
                const comment_area_width = video_element_width;

                // 狭めるコメント描画領域の高さ
                const comment_area_height = video_element_height - comment_area_vertical_margin;

                // 狭めるコメント描画領域のアスペクト比を求める
                // https://tech.arc-one.jp/asepct-ratio/
                const gcd = (x: number, y: number) => {  // 最大公約数を求める関数
                    if (y === 0) return x;
                    return gcd(y, x % y);
                };
                // 幅と高さの最大公約数を求める
                const gcd_result = gcd(comment_area_width, comment_area_height);
                // 幅と高さをそれぞれ最大公約数で割ってアスペクト比を算出
                const comment_area_height_aspect = `${comment_area_width / gcd_result} / ${comment_area_height / gcd_result}`;

                // 一時的に transition を無効化する
                // アスペクト比の設定は連続して行われるが、その際に transition が適用されるとワンテンポ遅れたアニメーションになってしまう
                comment_area_element.style.transition = 'none';

                // コメント描画領域に算出したアスペクト比を設定する
                comment_area_element.style.setProperty('--comment-area-aspect-ratio', comment_area_height_aspect);

                // コメント描画領域に必要な上下マージンを設定する
                comment_area_element.style.setProperty('--comment-area-vertical-margin', `${comment_area_vertical_margin}px`);

                // 0.2秒後に再び transition を有効化する
                // 0.2秒より前にもう一度リサイズイベントが来た場合はタイマーがクリアされるため実行されない
                window.setTimeout(() => comment_area_element.style.transition = '', 0.2 * 1000);

            } else {

                // コメント描画領域に設定したアスペクト比・上下マージンを削除する
                comment_area_element.style.removeProperty('--comment-area-aspect-ratio');
                comment_area_element.style.removeProperty('--comment-area-vertical-margin');
            }
        };

        // 初回実行
        resize_handler();

        // 要素の監視を開始
        this.player_container_resize_observer = new ResizeObserver(resize_handler);
        this.player_container_resize_observer.observe(player_container_element);
    }


    /**
     * 一定の条件に基づいてプレイヤーのコントロール UI の表示状態を切り替える
     * マウスが動いたりタップされた時に実行するタイマー関数で、3秒間何も操作がなければプレイヤーのコントロール UI を非表示にする
     * 本来は View 側に実装すべきだが、プレイヤー側のロジックとも密接に関連しているため PlayerController に実装した
     * @param event マウスやタッチイベント (手動実行する際は省略する)
     * @param is_player_region_event プレイヤー画面の中で発火したイベントなら true に設定する
     * @param timeout_seconds 何も操作がない場合にコントロール UI を非表示にするまでの秒数
     */
    private setControlDisplayTimer(
        event: Event | null = null,
        is_player_region_event: boolean = false,
        timeout_seconds: number = 3,
    ): void {
        const player_store = usePlayerStore();

        // タッチデバイスで mousemove 、あるいはタッチデバイス以外で touchmove か click が発火した時は実行じない
        if (Utils.isTouchDevice() === true  && event !== null && (event.type === 'mousemove')) return;
        if (Utils.isTouchDevice() === false && event !== null && (event.type === 'touchmove' || event.type === 'click')) return;

        // 以前セットされたタイマーを止める
        window.clearTimeout(this.player_control_ui_hide_timer_id);

        // 実行された際にプレイヤーのコントロール UI を非表示にするタイマー関数 (setTimeout に渡すコールバック関数)
        const player_control_ui_hide_timer = () => {

            // 万が一実行されたタイミングですでに DPlayer が破棄されていたら何もしない
            if (this.player === null) return;

            // コメント入力フォームが表示されているときは実行しない
            // タイマーを掛け直してから抜ける
            if (this.player.template.controller.classList.contains('dplayer-controller-comment')) {
                this.player_control_ui_hide_timer_id =
                    window.setTimeout(player_control_ui_hide_timer, timeout_seconds * 1000);  // 3秒後に再実行
                return;
            }

            // 設定パネルが開いている間は、操作中にコントロール UI を閉じない
            // 画質や音声などの設定パネルはマウス移動やタッチ操作が止まっても、ユーザーが閉じるまで表示を続ける
            if (player_store.is_player_setting_panel_open === true) {
                this.player_control_ui_hide_timer_id =
                    window.setTimeout(player_control_ui_hide_timer, timeout_seconds * 1000);
                return;
            }

            // コントロールを非表示にする
            player_store.is_control_display = false;

            // プレイヤーのコントロールと設定パネルを非表示にする
            this.player.controller.hide();
            this.player.setting.hide();
        };

        // 万が一実行されたタイミングですでに DPlayer が破棄されていたら何もしない
        if (this.player === null) return;

        // タッチデバイスかつプレイヤー画面の中がタップされたとき
        if (Utils.isTouchDevice() === true && is_player_region_event === true) {

            // DPlayer 側のコントロール UI の表示状態に合わせる
            if (this.player.controller.isShow()) {

                // コントロールを表示する
                player_store.is_control_display = true;

                // プレイヤーのコントロールを表示する
                this.player.controller.show();

                // 3秒間何も操作がなければコントロールを非表示にする
                // 3秒間の間一度でもタッチされればタイマーが解除されてやり直しになる
                this.player_control_ui_hide_timer_id =
                    window.setTimeout(player_control_ui_hide_timer, timeout_seconds * 1000);

            } else {

                // コントロール UI を非表示にする
                player_store.is_control_display = false;

                // DPlayer 側のコントロール UI と設定パネルを非表示にする
                this.player.controller.hide();
                this.player.setting.hide();
            }

        // それ以外の画面がクリックされたとき
        } else {

            // コントロール UI を表示する
            player_store.is_control_display = true;

            // DPlayer 側のコントロール UI を表示する
            this.player.controller.show();

            // 3秒間何も操作がなければコントロールを非表示にする
            // 3秒間の間一度でもマウスが動けばタイマーが解除されてやり直しになる
            this.player_control_ui_hide_timer_id =
                window.setTimeout(player_control_ui_hide_timer, timeout_seconds * 1000);
        }
    }


    /**
     * tlvdemux から通知される MMT/TLV 音声トラック情報を DPlayer の音声メニューに反映する
     */
    private syncTLVAudioTracks(audio_tracks: any): void {
        if (this.player === null || Array.isArray(audio_tracks?.tracks) === false) {
            return;
        }

        // tlvdemux は MMT のテーブル更新時に同じトラックを再通知することがある。
        // packet_id (0xf310, 0xf311 など) を一意キーにして、メニューに同じ音声を複数表示しない。
        const tracks_by_packet_id = new Map<number, any>();
        for (const track of audio_tracks.tracks as any[]) {
            const packet_id = this.getTLVAudioTrackPacketId(track);
            if (packet_id === null || this.isTLVAudioTrackBrowserCompatible(track) === false) continue;
            tracks_by_packet_id.set(packet_id, track);
        }
        const tracks = [...tracks_by_packet_id.values()];
        const reported_selected_packet_id = typeof audio_tracks.selectedPacketId === 'number' ? audio_tracks.selectedPacketId : null;
        if (
            this.tlv_selected_audio_packet_id_override !== null &&
            reported_selected_packet_id === this.tlv_selected_audio_packet_id_override
        ) {
            this.tlv_selected_audio_packet_id_override = null;
        }
        const preferred_track = this.tlv_preferred_audio_packet_id !== null ?
            tracks.find((track) => this.getTLVAudioTrackPacketId(track) === this.tlv_preferred_audio_packet_id) :
            undefined;
        const should_restore_preferred_track =
            preferred_track !== undefined &&
            reported_selected_packet_id !== this.tlv_preferred_audio_packet_id &&
            this.tlv_selected_audio_packet_id_override !== this.tlv_preferred_audio_packet_id;
        const selected_packet_id =
            this.tlv_selected_audio_packet_id_override ??
            (preferred_track !== undefined ? this.getTLVAudioTrackPacketId(preferred_track) : null) ??
            reported_selected_packet_id ??
            this.getTLVAudioTrackPacketId(tracks.find((track) => track.selected === true));

        const audio_panel = this.player.container.querySelector<HTMLDivElement>('.dplayer-setting-audio-panel');
        if (audio_panel === null) {
            return;
        }

        // トラックが一時的に 0 件になる TLV restart 中でもアイコンを失わないよう、
        // すでに置き換えた panel ではなく DPlayer が作った初期項目から一度だけ保存する。
        this.tlv_audio_check_icon_html ??=
            this.player.template.audioItem[0]?.querySelector<HTMLDivElement>('.dplayer-toggle')?.innerHTML ?? '';
        const current_icon_html = this.tlv_audio_check_icon_html;
        audio_panel.querySelectorAll('.dplayer-setting-audio-item').forEach((item) => item.remove());

        this.player.template.settingBox.style.setProperty('--tlv-audio-panel-height', `${54 + tracks.length * 30}px`);

        if (tracks.length <= 1) {
            this.player.container.classList.add('dplayer-no-audio-switching');
        } else {
            this.player.container.classList.remove('dplayer-no-audio-switching');
        }

        for (const track of tracks) {
            const packet_id = this.getTLVAudioTrackPacketId(track);
            if (packet_id === null) {
                continue;
            }

            const item = document.createElement('div');
            const selected = packet_id === selected_packet_id ||
                (selected_packet_id === undefined && track.selected === true);
            item.className = [
                'dplayer-setting-audio-item',
                selected ? 'dplayer-setting-audio-current' : '',
            ].filter(Boolean).join(' ');
            item.dataset.audio = `tlv-${packet_id}`;
            item.dataset.audioPacketId = String(packet_id);

            const toggle = document.createElement('div');
            toggle.className = 'dplayer-toggle';
            toggle.innerHTML = current_icon_html;
            item.appendChild(toggle);

            const label = document.createElement('span');
            label.className = 'dplayer-label';
            label.textContent = this.formatTLVAudioTrackLabel(track);
            item.appendChild(label);

            item.addEventListener('click', () => {
                this.selectTLVAudioTrack(track, true);
            });

            audio_panel.appendChild(item);
        }

        const selected_track = tracks.find((track) => this.getTLVAudioTrackPacketId(track) === selected_packet_id) ??
            tracks.find((track) => track.selected === true);
        if (selected_track !== undefined) {
            const selected_track_packet_id = this.getTLVAudioTrackPacketId(selected_track);
            if (selected_track_packet_id !== null) {
                this.syncTLVAudioTrackSelection(selected_track_packet_id, this.formatTLVAudioTrackLabel(selected_track));
            }
        }

        if (should_restore_preferred_track === true) {
            // 新しい TLV Player で音声トラック情報が揃ったあと、ユーザーが選んだ packet_id を復元する。
            Promise.resolve().then(() => {
                this.selectTLVAudioTrack(preferred_track, false);
            });
        }
    }


    /**
     * MMT/TLV 音声トラックを packet_id で選択する
     */
    private selectTLVAudioTrack(track: any, show_notice: boolean): void {
        if (this.player === null) {
            return;
        }

        const packet_id = this.getTLVAudioTrackPacketId(track);
        if (packet_id === null) {
            return;
        }

        if (this.player.plugins.tlv === undefined) {
            return;
        }

        const label = this.formatTLVAudioTrackLabel(track);
        this.tlv_preferred_audio_packet_id = packet_id;
        this.tlv_selected_audio_packet_id_override = packet_id;
        void this.player.selectTLVAudioTrack(packet_id);
        this.syncTLVAudioTrackSelection(packet_id, label);
        this.player.template.settingBox.classList.remove('dplayer-setting-box-audio');
        if (show_notice === true) {
            this.player.notice(`音声を ${label} に切り替えました。`);
        }
    }


    /**
     * MMT/TLV 音声トラック情報から packet_id を取り出す
     */
    private getTLVAudioTrackPacketId(track: any): number | null {
        if (track === undefined || track === null || typeof track.packetId !== 'number') {
            return null;
        }
        if (Number.isInteger(track.packetId) === false) {
            return null;
        }
        return track.packetId;
    }


    /**
     * MMT/TLV 音声トラックがブラウザの MSE で再生できるかを判定する
     */
    private isTLVAudioTrackBrowserCompatible(track: any): boolean {
        // 8K の 22.2ch は 24 channels の AAC として送出されるが、Chromium の MSE decoder は
        // この構成を受け付けない。tlvdemux が復元した実声道数で判定し、5.1ch までを表示する。
        const channels = track?.audio?.channels;
        return typeof channels !== 'number' || channels === 0 || channels <= 6;
    }


    /**
     * MMT/TLV 音声トラック選択を DPlayer の音声 UI に反映する
     */
    private syncTLVAudioTrackSelection(packet_id: number, label: string): void {
        if (this.player === null) {
            return;
        }

        this.player.template.audioValue.textContent = label;
        const audio_value = this.player.container.querySelector<HTMLElement>('.dplayer-setting-audio .dplayer-label-value');
        if (audio_value !== null) {
            audio_value.textContent = label;
        }

        this.player.container.querySelectorAll<HTMLElement>('.dplayer-setting-audio-item').forEach((audio_item) => {
            audio_item.classList.toggle(
                'dplayer-setting-audio-current',
                audio_item.dataset.audioPacketId === String(packet_id),
            );
        });
    }


    /**
     * MMT/TLV 音声トラックの表示名を生成する
     */
    private formatTLVAudioTrackLabel(track: any): string {
        const channel_layout = track.audio?.channelLayout ?? track.channelLayout;
        // channelLayout は声道数ではなく、ARIB STD-B60 の audio_component_descriptor にある
        // component_type 下位 5bit の音声モード。数値をそのまま表示せず、人が識別できる表記に変換する。
        const channel_layout_labels: Record<number, string> = {
            0x01: 'モノラル',
            0x02: 'デュアルモノ',
            0x03: 'ステレオ',
            0x04: '3ch',
            0x05: '3ch',
            0x06: '4ch',
            0x07: '4ch',
            0x08: '5ch',
            0x09: '5.1ch',
            0x0a: '6.1ch',
            0x0b: '6.1ch',
            0x0c: '7.1ch',
            0x0d: '7.1ch',
            0x0e: '7.1ch',
            0x0f: '7.1ch',
            0x10: '10.2ch',
            0x11: '22.2ch',
        };
        const channels = track.audio?.channels ?? track.channelCount;
        const layout = typeof channel_layout === 'number' ? channel_layout_labels[channel_layout] : undefined;
        const channel_label = layout ?? (typeof channels === 'number' && channels > 0 ? `${channels}ch` : '声道不明');
        const language = track.language ?? 'und';
        const resolved_sample_rate = track.audio?.sampleRate ?? track.audioSampleRate;
        const sample_rate = typeof resolved_sample_rate === 'number' ? ` ${resolved_sample_rate}Hz` : '';
        const packet_id = typeof track.packetId === 'number' ? ` ${this.formatHex(track.packetId, 4)}` : '';
        return `${channel_label}${sample_rate} / ${language}${packet_id}`;
    }


    /**
     * 数値を 0x 前置の 16 進数に整形する
     */
    private formatHex(value: number, width: number): string {
        return `0x${value.toString(16).padStart(width, '0')}`;
    }


    /**
     * TLV 映像トラック切り替え直後の一時的な MSE / Native error を自動再起動の対象外にする
     */
    private shouldIgnoreTLVVideoSwitchError(): boolean {
        return performance.now() < this.ignore_tlv_video_switch_error_until;
    }


    /**
     * DPlayer の設定パネルがユーザー操作中かどうかを判定する
     * 設定パネル操作中のプレイヤー再起動を避けるため、PlayerRestartRequired のハンドラーから参照される
     *
     * Returns:
     *     設定パネルや画質メニューを開いている、hover している、またはフォーカスしている場合は true
     */
    private isPlayerSettingPanelInteracting(): boolean {

        // プレイヤーがまだ初期化されていない場合は、操作中とはみなさない
        if (this.player === null) {
            return false;
        }

        // DPlayer の設定パネルは開いている間 dplayer-setting-box-open が付与される
        const setting_box = this.player.template.settingBox;
        if (setting_box.classList.contains('dplayer-setting-box-open') === true) {
            return true;
        }

        // 画質サブメニューが開いている間も、パネル操作中として扱う
        if (setting_box.classList.contains('dplayer-setting-box-quality') === true) {
            return true;
        }

        // マウス操作中は hover 状態を頼りに、クリック直前の自動再起動を遅らせる
        if (
            this.player.template.settingButton.matches(':hover') === true ||
            this.player.template.settingBox.matches(':hover') === true ||
            this.player.template.quality.matches(':hover') === true
        ) {
            return true;
        }

        // キーボード/リモコン操作では hover が付かないため、設定パネル内の focus も操作中として扱う
        const active_element = document.activeElement;
        if (active_element instanceof HTMLElement && setting_box.contains(active_element) === true) {
            return true;
        }

        return false;
    }


    /**
     * ミニプレイヤー UI など外部から再生/一時停止を切り替える
     */
    public togglePlayPause(): void {
        if (this.player === null) return;
        this.player.toggle();
    }


    /**
     * ミニプレイヤー UI など外部からミュートを切り替える
     */
    public toggleMute(): void {
        if (this.player === null || !this.player.video) return;
        if (this.player.container.classList.contains('dplayer-mobile')) {
            this.player.video.muted = !this.player.video.muted;
        } else {
            this.player.muted(!this.player.video.muted);
        }
        usePlayerStore().is_video_muted = this.player.video.muted;
    }


    /**
     * ミニプレイヤー UI など外部から相対秒数シークを行う (ビデオ視聴用)
     */
    public seekRelative(delta_seconds: number): void {
        if (this.player === null || !this.player.video || this.playback_mode !== 'Video') return;
        const duration = Number.isFinite(this.player.video.duration) ? this.player.video.duration : Infinity;
        const target_time = Math.min(Math.max(0, this.player.video.currentTime + delta_seconds), duration);
        this.player.seek(target_time);
    }


    /**
     * ミニプレイヤー UI など外部からライブストリームを同期する
     */
    public syncLive(): void {
        if (this.player === null || this.playback_mode !== 'Live') return;
        this.player.sync();
    }


    /**
     * ミニプレイヤー化時などに DPlayer の設定パネルを閉じる
     */
    public hideSettingPanel(): void {
        if (this.player === null) return;
        this.player.setting.hide();
    }


    /**
     * DPlayer と PlayerManager を破棄し、再生を終了する
     * 常に init() で作成したものが destroy() ですべてクリーンアップされるように実装すべき
     * PlayerController の再起動を行う場合、基本外部から直接 await destroy() と await init() は呼び出さず、代わりに
     * player_store.event_emitter.emit('PlayerRestartRequired', 'プレイヤーを再起動しています…') のようにイベントを発火させるべき
     */
    public async dispose(): Promise<void> {
        this.disposed = true;
        await this.destroy();
    }


    /** 再起動にも使う破棄処理。画面から離れる場合は dispose() で再初期化も禁止する。 */
    public async destroy(): Promise<void> {
        ++this.initialization_generation;
        this.subtitle_discovery_abort_controller?.abort();
        this.subtitle_discovery_abort_controller = null;
        // 開始要求がまだ応答していなくても、後から届くセッションを無効化する。
        const release_session = this.live_session.close();
        this.live_session_info = null;
        const settings_store = useSettingsStore();
        const player_store = usePlayerStore();

        // すでに破棄されているのに再度実行してはならない
        if (this.destroyed === true) {
            return;
        }
        // すでに破棄中なら何もしない
        if (this.destroying === true) {
            return;
        }
        this.destroying = true;

        // 非同期の終了処理を待つ間に視聴画面の DOM が外れるため、先に字幕と文字スーパーの描画を止める
        // aribb24.js がサイズ 0 の Canvas に字幕を再描画すると例外になる
        this.player?.plugins.aribb24Caption?.hide();
        this.player?.plugins.aribb24Superimpose?.hide();

        // 視聴履歴の最終位置を更新
        // 現在の再生位置を取得するため、プレイヤーの破棄前に実行する必要がある
        if (this.playback_mode === 'Video' && this.player && this.player.video) {
            const history_index = settings_store.settings.watched_history.findIndex(
                history => history.video_id === player_store.recorded_program.id
            );
            if (history_index !== -1) {
                // 次再生するときにスムーズに再開できるよう、現在の再生位置の10秒前の位置を記録する
                const current_time = this.player.video.currentTime - 10;
                settings_store.settings.watched_history[history_index].last_playback_position = current_time;
                settings_store.settings.watched_history[history_index].updated_at = Utils.time();
                console.log(`\u001b[31m[PlayerController] Last playback position updated. (Video ID: ${player_store.recorded_program.id}, last_playback_position: ${current_time})`);
            }
        }

        // 最終履歴更新の既存 Pinia 同期が現在位置を読むまで、登録を保持する。
        await nextTick();
        this.history_progress_source_cleanup?.();
        this.history_progress_source_cleanup = null;

        console.log('\u001b[31m[PlayerController] Destroying...');

        // 登録されている PlayerManager をすべて破棄
        // CSS アニメーションの関係上、ローディング状態にする前に破棄する必要がある (特に LiveDataBroadcastingManager)
        // 同期処理すると時間が掛かるので、並行して実行する
        await Promise.all(this.player_managers.map(async (player_manager) => player_manager.destroy()));
        this.player_managers = [];

        // Screen Wake Lock API で確保した起動ロックを解放
        // 起動ロックが確保できていない場合は何もしない
        if (this.screen_wake_lock !== null) {
            this.screen_wake_lock.release();
            this.screen_wake_lock = null;
            console.log('\u001b[31m[PlayerController] Screen Wake Lock API: Screen Wake Lock released.');
        }

        // ローディング中の背景写真を隠す
        player_store.is_background_display = false;

        // 再びローディング状態にする
        player_store.is_loading = true;

        // 破棄中のプレイヤーで発生した waiting 状態は、次に作り直されるプレイヤーへ引き継いではならない
        // 多重 reload 時に旧インスタンス由来の Progress Circular だけが残り、映像再生状態と UI が脱同期するため明示的に解除する
        player_store.is_video_buffering = false;

        // コメントの取得に失敗した際のエラーメッセージを削除
        player_store.live_comment_init_failed_message = null;
        player_store.video_comment_init_failed_message = null;

        // 映像がフェードアウトするアニメーション (0.2秒) 分待ってから実行
        // この 0.2 秒の間に音量をフェードアウトさせる
        if (this.player !== null) {
            // 0.2 秒間かけて current_volume から 0 まで音量を下げる
            const current_volume = this.player.user.get('volume');  // 0.0 ~ 1.0 の範囲
            const volume_step = current_volume / 10;
            for (let i = 0; i < 10; i++) {  // 10 回に分けて音量を下げる
                await Utils.sleep(0.2 / 10);
                // ごく稀に映像が既に破棄されている or まだ再生開始されていない場合がある (?) ので、その場合は実行しない
                if (this.player && this.player.video) {
                    // 音量が 0 より小さくならないようにする
                    // 浮動小数点絡みの問題 (丸め誤差) が出るため小数第3位で切り捨てる
                    this.player.video.volume = Math.max(Utils.mathFloor(this.player.video.volume - volume_step, 3), 0);
                }
            }
            // 最後に音量を 0 に設定
            // 上記ロジックでは丸め誤差の関係で完全に 0 とは一致しないことがあるため
            this.player.video.volume = 0;
        }

        // タイマーを破棄
        if (this.live_force_seek_interval_timer_cancel !== null) {
            this.live_force_seek_interval_timer_cancel();
            this.live_force_seek_interval_timer_cancel = null;
        }
        if (this.video_keep_alive_interval_timer_cancel !== null) {
            this.video_keep_alive_interval_timer_cancel();
            this.video_keep_alive_interval_timer_cancel = null;
        }
        window.clearTimeout(this.watched_history_threshold_timer_id);
        window.clearTimeout(this.player_control_ui_hide_timer_id);

        // プレイヤー全体のコンテナ要素の監視を停止
        if (this.player_container_resize_observer !== null) {
            this.player_container_resize_observer.disconnect();
            this.player_container_resize_observer = null;
        }

        // L字画面のクロップ設定で使うウォッチャーを破棄
        if (this.lshaped_screen_crop_watchers.length > 0) {
            this.lshaped_screen_crop_watchers.forEach((unwatcher) => unwatcher());
            this.lshaped_screen_crop_watchers = [];
        }

        // DPlayer 本体を破棄
        // なぜか例外が出ることがあるので try-catch で囲む
        if (this.player !== null) {
            // プレイヤーの破棄を実行する前に、DPlayer 側に登録された HTMLVideoElement の error イベントハンドラーを全て削除
            // Safari のみ、削除しておかないと「動画の読み込みに失敗しました」というエラーが発生する
            if (this.player.events.events['error']) {
                this.player.events.events['error'] = [];
            }
            // 通常 this.player.destroy() が実行された後 mpegts.js も自動的に破棄されるのだが、Safari のみ
            // なぜか video.src = '' を実行した後に mpegts.js を破棄するとエラーというか挙動不審になるので、
            // あえて mpegts.js を明示的に先に破棄しておいて Safari の地雷を回避する
            if (this.player.plugins.mpegts) {
                try {
                    this.player.destroyMediaBackend();
                } catch (e) {
                    // 何もしない
                }
            }
            // 引数に true を指定して、破棄後も DPlayer 側の HTML 要素を保持する
            // これにより、チャンネルを切り替えるなどして再度初期化されるまでの僅かな間もプレイヤーのコントロール UI が表示される (動作はしない)
            // ここで HTML 要素を削除してしまうと、プレイヤーのコントロール UI が一瞬削除されることでちらつきが発生して見栄えが悪い
            // HTML 要素を保持する分、破棄中に描画されていたコメントも残ってしまうので、破棄前にコメントを全て削除する
            this.player.danmaku?.clear();
            try {
                this.player.destroy(true);
            } catch (e) {
                // 何もしない
            }
            this.player = null;
        }

        // 破棄済みかどうかのフラグを立てる
        this.destroying = false;
        this.destroyed = true;

        await release_session;

        // PlayerStore にプレイヤーを破棄したことを通知
        player_store.is_player_initialized = false;

        console.log('\u001b[31m[PlayerController] Destroyed.');
    }
}

export default PlayerController;
