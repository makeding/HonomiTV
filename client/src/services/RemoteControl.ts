import Message from '@/message';
import APIClient from '@/services/APIClient';
import useUserStore from '@/stores/UserStore';
import Utils from '@/utils';

export interface IRemoteDevice {
    device_id: string;
    device_name: string;
    last_seen_at: string;
    state: Record<string, unknown> | null;
}

export type RemoteDataBroadcastKey =
    | 'data'
    | 'red'
    | 'green'
    | 'yellow'
    | 'blue'
    | 'up'
    | 'down'
    | 'left'
    | 'right'
    | 'enter'
    | 'back';

export interface IRemoteSubtitleLanguage {
    id: number;
    display_name: string;
}

export type RemoteSleepTimerMode = 'Off' | 'Minutes' | 'EndOfProgram';

export type RemoteCommand =
    | {type: 'SelectSource'; source_id: string;}
    | {type: 'OpenLive'; display_channel_id: string;}
    | {type: 'OpenRecording'; recorded_program_id: number; position_seconds: number;}
    | {type: 'Play' | 'Pause' | 'Stop' | 'NextTrack' | 'PreviousTrack';}
    | {type: 'SeekRelative'; delta_seconds: number;}
    | {type: 'SeekTo'; position_seconds: number;}
    | {type: 'SkipChapter'; direction: 'Next' | 'Previous';}
    | {type: 'SkipCM';}
    | {type: 'SetCMSkipMode'; mode: RemoteCMSkipMode;}
    | {type: 'EnableTemporaryNHKHide'; duration_seconds: 1800;}
    | {type: 'VolumeUp' | 'VolumeDown' | 'VolumeMute';}
    | {type: 'SetVolume'; volume: number;}
    | {type: 'CycleAudioTrack';}
    | {type: 'ToggleSubtitle';}
    | {type: 'CycleSubtitleLanguage';}
    | {type: 'SetPlaybackSpeed'; speed: number;}
    | {type: 'CyclePlaybackSpeed';}
    | {type: 'ToggleKaraoke';}
    | {type: 'ToggleLCrop';}
    | {type: 'TakeCapture';}
    | {type: 'ToggleComment';}
    | {type: 'ToggleScreenOff';}
    | {type: 'SetSleepTimer'; mode: RemoteSleepTimerMode; minutes?: number;}
    | {type: 'DataBroadcastKey'; key: RemoteDataBroadcastKey;};

export type RemoteCMSkipMode = 'Off' | 'Manual' | 'Auto';
export type RemoteVolumeControlMode = 'VolumeKeys' | 'Direct';

/** 受信側 (Komorebi) が CM 判定から導いたチャプター区間。CM 区間は is_cm で区別される */
export interface IRemoteChapter {
    start_seconds: number;
    end_seconds: number;
    is_cm: boolean;
    label: string;
}

/**
 * 受信側が State メッセージで通知する再生状態。
 * サーバーは state を不透明な dict として中継するだけなので、この型がクライアント間の唯一の契約になる。
 */
export const KOMOREBI_SELF_SOURCE_ID = 'komorebi:self';

export interface IRemotePlaybackState {
    capabilities?: {commands: string[];};
    input_sources?: IRemoteInputSource[];
    source_command_result?: {command_id: string; status: 'Applied' | 'Failed'; error_code?: string;};
    input_signal?: {source_id: string; status: string; reason?: string;};
    content_type: 'Idle' | 'Live' | 'Recorded' | 'Smb' | 'Jellyfin' | 'JellyfinAudio' | 'Input';
    title?: string;
    subtitle?: string;
    artwork_url?: string;
    artwork_hash?: string;
    is_playing?: boolean;
    is_buffering?: boolean;
    can_seek?: boolean;
    has_previous?: boolean;
    has_next?: boolean;
    can_adjust_volume?: boolean;
    volume_control_mode?: RemoteVolumeControlMode;
    volume_level?: number;
    is_muted?: boolean;
    position_seconds?: number;
    duration_seconds?: number;
    // 再生位置をブラウザ側で補間するために使う。受信側の State 送信は 5 秒周期なので、この値がないと進捗バーがカクつく
    playback_rate?: number;
    // State を受け取るたびに単調増加する。値が変わったときだけ補間の基点を取り直し、
    // 他デバイスの接続などで同じ state が再ブロードキャストされたときに進捗バーが巻き戻るのを防ぐ
    state_sequence?: number;
    // 追いかけ再生中は duration_seconds が録画の進行に合わせて伸び続ける
    is_chase_playback?: boolean;
    chapters?: IRemoteChapter[];
    cm_skip_mode?: RemoteCMSkipMode;
    series_id?: number | null;
    audio_mode?: 'MAIN' | 'SUB';
    is_subtitle_enabled?: boolean;
    subtitle_language_id?: number;
    subtitle_languages?: IRemoteSubtitleLanguage[];
    can_change_speed?: boolean;
    is_karaoke_enabled?: boolean;
    is_l_crop_enabled?: boolean;
    is_comment_enabled?: boolean;
    is_screen_off?: boolean;
    sleep_timer_mode?: RemoteSleepTimerMode;
    sleep_timer_remaining_seconds?: number | null;
    is_data_broadcasting_available?: boolean;
    is_data_broadcasting_active?: boolean;
    supports_nhk_exclusion: boolean;
    nhk_exclusion_mode: 'OFF' | 'ON' | 'TEMPORARY';
    nhk_exclusion_expires_at: number | null;
    nhk_exclusion_command_result: {
        command_id: string;
        status: 'Applied' | 'Failed';
        error_code?: string;
    } | null;
}

export interface IRemoteInputSource {
    id: string;
    label: string;
    type: string;
    connection_state: string;
    selectable: boolean;
    selected: boolean;
    channels: {id: string; label: string;}[];
}

export type RemoteTemporaryNHKHideSubmission =
    | {type: 'Accepted'; command_id: string;}
    | {type: 'Offline';}
    | {type: 'Failed';};

export interface IRemoteArtworkMessage {
    device_id: string;
    artwork_hash: string;
    artwork_data_url: string;
}

export interface IRemoteDeviceSubscription {
    unsubscribe: () => void;
    requestArtwork: (deviceId: string, artworkHash: string) => void;
}

class RemoteControl {
    static async selectSource(deviceId: string, sourceId: string): Promise<string | null> {
        const response = await APIClient.post<{command_id: string;}>(
            `/remote/devices/${encodeURIComponent(deviceId)}/commands`,
            {type: 'SelectSource', source_id: sourceId},
        );
        return response.type === 'success' ? response.data.command_id : null;
    }
    static subscribeDevices(
        onDevices: (devices: IRemoteDevice[]) => void,
        onDisconnected: () => void,
        onArtwork?: (artwork: IRemoteArtworkMessage) => void,
    ): IRemoteDeviceSubscription {
        const accessToken = Utils.getAccessToken();

        const websocketURL = new URL(`${Utils.api_base_url}/remote/devices/ws`);
        websocketURL.protocol = websocketURL.protocol === 'https:' ? 'wss:' : 'ws:';
        const websocket = new WebSocket(websocketURL);
        let isDisposed = false;
        let isAuthenticated = false;
        const pendingArtworkRequests: Array<{device_id: string; artwork_hash: string;}> = [];
        websocket.addEventListener('open', () => {
            websocket.send(JSON.stringify({type: 'Authenticate', token: accessToken}));
            isAuthenticated = true;
            while (pendingArtworkRequests.length > 0) {
                const request = pendingArtworkRequests.shift();
                if (request !== undefined) {
                    websocket.send(JSON.stringify({type: 'RequestArtwork', ...request}));
                }
            }
        });
        websocket.addEventListener('message', (event) => {
            const message: unknown = JSON.parse(event.data);
            if (typeof message !== 'object' || message === null) return;
            if ('devices' in message && Array.isArray(message.devices)) {
                onDevices(message.devices as IRemoteDevice[]);
            } else if (
                onArtwork !== undefined &&
                'type' in message &&
                message.type === 'Artwork' &&
                'device_id' in message &&
                'artwork_hash' in message &&
                'artwork_data_url' in message &&
                typeof message.device_id === 'string' &&
                typeof message.artwork_hash === 'string' &&
                typeof message.artwork_data_url === 'string' &&
                message.artwork_data_url.startsWith('data:image/')
            ) {
                onArtwork({
                    device_id: message.device_id,
                    artwork_hash: message.artwork_hash,
                    artwork_data_url: message.artwork_data_url,
                });
            }
        });
        websocket.addEventListener('close', (event) => {
            if (!isDisposed && event.code === 4001 && accessToken !== null && accessToken === Utils.getAccessToken()) {
                useUserStore().logout(true);
            }
            if (isDisposed === false) onDisconnected();
        });

        return {
            unsubscribe: () => {
                isDisposed = true;
                websocket.close();
            },
            requestArtwork: (deviceId: string, artworkHash: string) => {
                if (isDisposed === true) return;
                if (isAuthenticated === true && websocket.readyState === WebSocket.OPEN) {
                    websocket.send(JSON.stringify({
                        type: 'RequestArtwork',
                        device_id: deviceId,
                        artwork_hash: artworkHash,
                    }));
                } else {
                    pendingArtworkRequests.push({device_id: deviceId, artwork_hash: artworkHash});
                }
            },
        };
    }

    static async fetchDevices(): Promise<IRemoteDevice[] | null> {
        const response = await APIClient.get<{devices: IRemoteDevice[];}>('/remote/devices');
        if (response.type === 'error') {
            APIClient.showGenericError(response, 'テレビの一覧を取得できませんでした。');
            return null;
        }
        return response.data.devices;
    }

    static async sendCommand(deviceId: string, command: RemoteCommand): Promise<boolean> {
        const response = await APIClient.post<{command_id: string;}>(
            `/remote/devices/${encodeURIComponent(deviceId)}/commands`,
            command,
        );
        if (response.type === 'error') {
            if (response.status === 409) {
                Message.error('選択したテレビはオフラインです。テレビの接続を確認して、もう一度送信してください。');
            } else {
                APIClient.showGenericError(response, 'テレビへ送信できませんでした。');
            }
            return false;
        }
        return true;
    }

    /**
     * 一時的な N〇K 除外の配達結果を取得する。
     *
     * HTTP の受理はテレビでの実行完了を意味しないため、呼び出し元は command_id と State の結果を照合してから成功を表示する。
     */
    static async sendTemporaryNHKHideCommand(deviceId: string): Promise<RemoteTemporaryNHKHideSubmission> {
        const response = await APIClient.post<{command_id: string;}>(
            `/remote/devices/${encodeURIComponent(deviceId)}/commands`,
            {type: 'EnableTemporaryNHKHide', duration_seconds: 1800},
        );
        if (response.type === 'error') {
            return response.status === 409 ? {type: 'Offline'} : {type: 'Failed'};
        }
        return {type: 'Accepted', command_id: response.data.command_id};
    }

    static async sendOpenCommand(deviceId: string, command: Extract<RemoteCommand, {type: 'OpenLive' | 'OpenRecording'}>): Promise<boolean> {
        return this.sendCommand(deviceId, command);
    }
}

export default RemoteControl;
