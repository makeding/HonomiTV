
import mitt from 'mitt';
import { defineStore } from 'pinia';

import type { IOfflineVideo } from '@/services/OfflineVideos';

import { ITweetCapture } from '@/components/Watch/Panel/Twitter.vue';
import { ICommentData } from '@/services/player/managers/LiveCommentManager';
import { IRecordedProgram, IRecordedProgramDefault } from '@/services/Videos';
import useSettingsStore from '@/stores/SettingsStore';


/**
 * 再生セッションの対象
 * ルーティング URL と分離して保持し、通常視聴とミニプレイヤー間で同じ再生セッションを維持する
 */
export type PlaybackTarget =
    | {
        mode: 'Live';
        display_channel_id: string;
    }
    | {
        mode: 'Video';
        video_id: number;
        source?: 'offline';
        seek_seconds?: number | null;
        is_url_playback_position?: boolean;
    };

/**
 * プレイヤーシェルの表示形態
 * - hidden: 再生セッションなし
 * - expanded: フル視聴画面として表示
 * - mini: 画面隅/下部に縮小したミニプレイヤーとして表示
 */
export type PlayerPresentation = 'hidden' | 'expanded' | 'mini';


/**
 * プレイヤーに関連するイベントの型
 * PlayerManager 側からのイベントも UI 側からのイベントも PlayerEvents を通じて行う
 */
export type PlayerEvents = {
    // 初期化前の失敗からも、視聴画面が所有する新しい再生を開始できる。
    // UI コンポーネントからプレイヤーに通知メッセージの送信を要求する
    // DPlayer.notice() の引数と同じで、そのまま DPlayer.notice() に渡される
    SendNotification: {
        message: string;  // 通知メッセージの内容
        duration?: number;  // 通知メッセージの表示時間 (ミリ秒)
        opacity?: number;  // 通知メッセージの透明度
        color?: string;  // 通知メッセージの文字色
    }
    // PlayerManager からプレイヤーの再起動が必要になったことを通知する
    PlayerRestartRequired: {
        message?: string;  // プレイヤーに通知するメッセージ
        message_delay_seconds?: number;  // メッセージを表示するまでの待機時間 (秒)
        is_error_message?: boolean;  // メッセージをエラーメッセージとして表示するか (既定は true)
        should_resume_quality?: boolean;  // 再起動後に直前の画質を引き継ぐかどうか (既定は true)
    };
    // PlayerController.setControlDisplayTimer() をそのまま呼び出す
    SetControlDisplayTimer: {
        event?: Event;  // マウスやタッチイベント (手動実行する際は省略する)
        is_player_region_event?: boolean;  // プレイヤー画面の中で発火したイベントなら true に設定する
        timeout_seconds?: number;  // 何も操作がない場合にコントロール UI を非表示にするまでの秒数
    }
    // CaptureManager からキャプチャの撮影が完了したことを通知する
    CaptureCompleted: {
        capture: Blob;  // キャプチャの Blob
        filename: string;  // キャプチャのファイル名 (UI からの手動ダウンロード時に使う)
    };
    // LiveCommentManager からコメントを受信したことを通知する
    CommentReceived: {
        is_initial_comments: boolean;  // 初期コメントかどうか
        comments: ICommentData[];  // コメントデータのリスト
    }
    // ライブ視聴: LiveCommentManager からコメントを送信したことを通知する
    CommentSendCompleted: {
        comment: ICommentData;  // 送信したコメントデータ (を整形したもの)
    }
    // 録画再生時: 再生位置が変更されたことを通知する
    PlaybackPositionChanged: {
        playback_position: number;  // 再生位置 (秒)
    }
    // 録画再生時: UI コンポーネントからプレイヤーに指定秒数へのシークを要求する
    SeekRequest: {
        playback_position: number;  // シーク先の再生位置 (秒)
    }
};


/**
 * プレイヤー側の再生系ロジックと UI 側で共有される状態を管理するストア
 * 主に PlayerController や PlayerManager から状態変化に合わせて変更された値をリアクティブに UI に反映するためのもの
 */
const usePlayerStore = defineStore('player', {
    state: () => ({

        // 現在視聴セッションがアクティブか (通常視聴・ミニプレイヤーの双方で true)
        // 既定で表示していない
        is_watching: false,

        // 現在の再生対象 (ルートではなくセッション側が所有する)
        playback_target: null as PlaybackTarget | null,

        // プレイヤーシェルの表示形態
        presentation: 'hidden' as PlayerPresentation,

        // 視聴画面へ入る直前に開いていた通常ページのフルパス (ミニプレイヤー化時の戻り先)
        last_browse_path: null as string | null,

        // PlayerController が初期化されているか
        is_player_initialized: false,

        // プレイヤーに関連するイベントを発行する EventEmitter
        event_emitter: mitt<PlayerEvents>(),

        // 現在視聴中の録画番組の情報
        // 視聴中の録画番組がない場合は IRecordedProgramDefault を設定すべき (初期値も IRecordedProgramDefault にしている)
        recorded_program: structuredClone(IRecordedProgramDefault) as IRecordedProgram,

        // ビデオ視聴: PlayerController が timeupdate のたびに随時更新する、録画先頭基準の最新の再生位置 (秒)
        // UI は再生位置を PlaybackPositionChanged イベントで受けるため、この値はテレビへの再生引き継ぎ (RemoteHandoff) のように
        // 視聴画面の外から現在位置を参照する用途に限定する
        video_playback_position: 0,

        // 仮想キーボードが表示されているか
        // 既定で表示されていない想定
        is_virtual_keyboard_display: false,

        // フルスクリーン状態かどうか
        is_fullscreen: false,

        // Document Picture-in-Picture モードかどうか
        is_document_pip: false,

        // コントロールを表示するか
        is_control_display: true,

        // パネルを表示するか
        // panel_display_state が "AlwaysDisplay" なら常に表示し、"AlwaysFold" なら常に折りたたむ
        // "RestorePreviousState" なら showed_panel_last_time の値を使い､前回の状態を復元する
        is_panel_display: (() => {
            const settings_store = useSettingsStore();
            switch (settings_store.settings.panel_display_state) {
                case 'AlwaysDisplay':
                    return true;
                case 'AlwaysFold':
                    return false;
                case 'RestorePreviousState':
                    return settings_store.settings.showed_panel_last_time;
            }
        })(),

        // データ放送アプリケーションが表示されているか
        is_data_broadcasting_display: false,
        // 純データ放送の失敗理由。プレイヤーと隣接する再試行操作へ表示し、退出時に破棄する。
        data_broadcasting_error: null as string | null,
        // Hybridcast の状態は視聴セッション内だけで保持し、ユーザー設定として永続化しない。
        is_hybridcast_display: false,
        is_hybridcast_loading: false,
        hybridcast_error: null as string | null,
        hybridcast_available: false,
        hybridcast_public_help_available: false,

        // データ放送中の視聴パネルを表示するか
        // 通常時の is_panel_display とは分離し、データ放送のために開いたパネルでユーザー設定を上書きしない
        is_data_broadcasting_panel_display: true,

        // ライブ視聴: 表示されるパネルのタブ
        tv_panel_active_tab: useSettingsStore().settings.tv_panel_active_tab,

        // ビデオ視聴: 表示されるパネルのタブ
        video_panel_active_tab: useSettingsStore().settings.video_panel_active_tab,

        // パネルの Twitter タブ内で表示されるタブ
        twitter_active_tab: useSettingsStore().settings.twitter_active_tab,

        // リモコンを表示するか
        is_remocon_display: false,

        // ザッピング（「前/次のチャンネル」ボタン or 上下キーショートカット）によるチャンネル移動かどうか
        is_zapping: false,

        // DPlayer の設定パネルが開いているか
        is_player_setting_panel_open: false,

        // 視聴画面内で手動選択された画質プロファイル
        // null の間は回線種別から選び、チャンネル切り替えなどでプレイヤーを作り直すときは手動選択を引き継ぐ
        selected_quality_profile_type: null as 'Wi-Fi' | 'Cellular' | null,

        // ビデオ視聴: CacheStorage に保存した単一画質を再生しているか
        is_offline_playback: false,

        // ビデオ視聴: 再生中の保存世代と画質
        offline_video: null as IOfflineVideo | null,

        // プレイヤーのローディング状態
        // 既定でローディングとする
        is_loading: true,


        // プレイヤーが映像の再生をバッファリングしているか
        // 視聴開始時以外にも、ネットワークが遅くて再生が一時的に途切れたときなどで表示される
        // 既定でバッファリング中とする
        is_video_buffering: true,

        // プレイヤーの再生が停止しているか
        // 既定で再生中とする
        is_video_paused: false,

        // プレイヤーの音量がミュート中か
        is_video_muted: false,

        // ビデオ視聴: プレイヤー側で確定している動画尺 (秒)。ミニプレイヤーの進捗バー表示に使用する
        video_duration: 0,

        // プレイヤーの背景を表示するか
        // 既定で表示しない
        is_background_display: false,

        // プレイヤーの背景の URL
        background_url: '',

        // キーボードショートカットの一覧のモーダルを表示するか
        shortcut_key_modal: false,

        // L字画面のクロップ設定のモーダルを表示するか
        lshaped_screen_crop_settings_modal: false,

        // ライブ視聴: 現在のライブストリームのステータス
        // 既定で null (未視聴) とする
        live_stream_status: null as 'Offline' | 'Standby' | 'ONAir' | 'Idling' | 'Restart' | null,

        // ライブ視聴: ニコニコ実況への接続に失敗した際のエラーメッセージ
        // null のとき、エラーは発生していないとみなす
        live_comment_init_failed_message: null as string | null,

        // ビデオ視聴: 過去ログコメントへの取得に失敗した際のエラーメッセージ
        // null のとき、エラーは発生していないとみなす
        video_comment_init_failed_message: null as string | null,

        // ビデオ視聴: 録画番組メタデータの取得に失敗した際のエラーメッセージ
        // null のとき、エラーは発生していないとみなす
        video_load_error: null as string | null,

        // Twitter パネルコンポーネントで利用する、ツイート添付候補のキャプチャのリスト
        // UI 上と KeyboardShortcutManager の両方から操作する必要があるため PlayerStore に持たせている
        twitter_captures: [] as ITweetCapture[],

        // Twitter パネルコンポーネントで利用する、ツイートに添付するキャプチャの Blob データのリスト
        // Twitter パネル本体とキャプチャタブの間で共有するため PlayerStore に持たせている
        twitter_selected_capture_blobs: [] as Blob[],

        // Twitter パネルコンポーネントで利用する、キャプチャを拡大表示するモーダルの表示状態
        // UI 上と KeyboardShortcutManager の両方から操作する必要があるため PlayerStore に持たせている
        twitter_zoom_capture_modal: false,

        // Twitter パネルコンポーネントで利用する、現在モーダルで拡大表示中のキャプチャ
        // UI 上と KeyboardShortcutManager の両方から操作する必要があるため PlayerStore に持たせている
        twitter_zoom_capture: null as ITweetCapture | null,
    }),
    getters: {
        // 現在の再生モード (未再生時は null)
        playback_mode(): 'Live' | 'Video' | null {
            return this.playback_target?.mode ?? null;
        },

        // フル視聴画面として表示中か
        is_expanded(): boolean {
            return this.is_watching && this.presentation === 'expanded';
        },

        // ミニプレイヤーとして表示中か
        is_mini(): boolean {
            return this.is_watching && this.presentation === 'mini';
        },
    },
    actions: {

        /**
         * 視聴セッションを開始する際に呼び出す
         * 呼び出すと自動的に状態がリセットされ、is_watching が true になる
         */
        startWatching(
            target: PlaybackTarget | null = null,
            presentation: Exclude<PlayerPresentation, 'hidden'> = 'expanded',
        ): void {
            const previous_browse_path = this.last_browse_path;
            this.reset();
            this.last_browse_path = previous_browse_path;
            this.is_watching = true;
            this.playback_target = target;
            this.presentation = presentation;
        },

        /**
         * 視聴セッションを終了する際に呼び出す
         * 呼び出すと自動的に状態がリセットされ、is_watching が false になる
         */
        stopWatching(): void {
            const previous_browse_path = this.last_browse_path;
            this.reset();
            this.last_browse_path = previous_browse_path;
            this.is_watching = false;
            this.playback_target = null;
            this.presentation = 'hidden';
        },

        /**
         * Live <-> Video のモード切り替え時に、視聴セッションを閉じずにモード固有の状態だけを初期化する
         */
        resetForModeSwitch(
            target: PlaybackTarget,
            presentation: Exclude<PlayerPresentation, 'hidden'> = 'expanded',
        ): void {
            this.is_player_initialized = false;
            this.recorded_program = structuredClone(IRecordedProgramDefault);
            this.video_playback_position = 0;
            this.video_duration = 0;
            this.is_data_broadcasting_display = false;
            this.data_broadcasting_error = null;
            this.is_hybridcast_display = false;
            this.is_hybridcast_loading = false;
            this.hybridcast_error = null;
            this.hybridcast_available = false;
            this.hybridcast_public_help_available = false;
            this.is_data_broadcasting_panel_display = true;
            this.is_remocon_display = false;
            this.is_zapping = false;
            this.is_player_setting_panel_open = false;
            this.is_offline_playback = false;
            this.offline_video = null;
            this.is_loading = true;
            this.is_video_buffering = true;
            this.is_video_paused = false;
            this.is_background_display = false;
            this.background_url = '';
            this.live_stream_status = null;
            this.live_comment_init_failed_message = null;
            this.video_comment_init_failed_message = null;
            this.video_load_error = null;
            this.is_watching = true;
            this.playback_target = target;
            this.presentation = presentation;
        },

        /**
         * プレイヤーシェルの表示形態を変更する
         */
        setPresentation(presentation: PlayerPresentation): void {
            this.presentation = presentation;
            if (presentation === 'hidden') {
                this.is_watching = false;
                this.playback_target = null;
            }
        },

        /**
         * PlayerStore の内容を初期値に戻す
         * startWatching() / stopWatching() で呼び出される
         */
        reset(): void {
            this.is_watching = false;
            this.playback_target = null;
            this.presentation = 'hidden';
            this.is_player_initialized = false;
            this.recorded_program = structuredClone(IRecordedProgramDefault);
            this.video_playback_position = 0;
            this.video_duration = 0;
            this.is_virtual_keyboard_display = false;
            this.is_fullscreen = false;
            this.is_document_pip = false;
            this.is_data_broadcasting_panel_display = true;
            this.is_control_display = true;
            this.is_panel_display = (() => {
                const settings_store = useSettingsStore();
                switch (settings_store.settings.panel_display_state) {
                    case 'AlwaysDisplay':
                        return true;
                    case 'AlwaysFold':
                        return false;
                    case 'RestorePreviousState':
                        return settings_store.settings.showed_panel_last_time;
                }
            })();
            this.is_data_broadcasting_display = false;
            this.data_broadcasting_error = null;
            this.is_hybridcast_display = false;
            this.is_hybridcast_loading = false;
            this.hybridcast_error = null;
            this.hybridcast_available = false;
            this.hybridcast_public_help_available = false;
            this.tv_panel_active_tab = useSettingsStore().settings.tv_panel_active_tab;
            this.video_panel_active_tab = useSettingsStore().settings.video_panel_active_tab;
            this.twitter_active_tab = useSettingsStore().settings.twitter_active_tab;
            this.is_remocon_display = false;
            this.is_zapping = false;
            this.is_player_setting_panel_open = false;
            this.selected_quality_profile_type = null;
            this.is_offline_playback = false;
            this.offline_video = null;
            this.is_loading = true;
            this.is_video_buffering = true;
            this.is_video_paused = false;
            this.is_video_muted = false;
            this.is_background_display = false;
            this.background_url = '';
            this.shortcut_key_modal = false;
            this.lshaped_screen_crop_settings_modal = false;
            this.live_stream_status = null;
            this.live_comment_init_failed_message = null;
            this.video_comment_init_failed_message = null;
            this.video_load_error = null;
            this.twitter_captures = [];
            this.twitter_selected_capture_blobs = [];
            this.twitter_zoom_capture_modal = false;
            this.twitter_zoom_capture = null;
        }
    }
});

export default usePlayerStore;
