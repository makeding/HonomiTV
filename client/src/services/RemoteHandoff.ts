import type { RouteLocationNormalizedLoaded, Router } from 'vue-router';

import Message from '@/message';
import playbackSession from '@/services/player/PlaybackSessionController';
import RemoteControl, { type RemoteCommand } from '@/services/RemoteControl';
import useChannelsStore from '@/stores/ChannelsStore';
import usePlayerStore from '@/stores/PlayerStore';


/** 視聴画面でブラウザが再生中のコンテンツをテレビへ引き継ぐ (ハンドオフ) ときの結果 */
export type RemoteHandoffResult =
    // 視聴画面にいないため、引き継ぐコンテンツがない (テレビ操作メニューの通常の「テレビを選択する」動作に任せる)
    | 'NotWatching'
    // 現在のチャンネルがテレビへの送信に対応していない (メッセージは表示済み)
    | 'Unsupported'
    // テレビへの送信に失敗した (テレビがオフラインなど)。エラーメッセージは RemoteControl 側で表示済み
    | 'Failure'
    // 引き継ぎが完了し、ブラウザ側の再生を終了して一覧ページへ戻った
    | 'Success';


/**
 * 視聴画面 (TV Watch / Videos Watch) でブラウザが再生中のコンテンツを、指定したテレビへ引き継ぐ (ハンドオフ)。
 *
 * Chrome の Cast や Apple の Handoff と同じく、「いま見ているものをその context のまま別の画面へ移す」ことを責務とする。
 * ライブ視聴なら表示中のチャンネルを、録画視聴なら表示中の録画番組と現在の再生位置をテレビへ送信する。
 * 送信に成功したらブラウザ側の再生を視聴画面から離れることで終了させ、テレビ操作メニューのある一覧ページへ戻る。
 * 以後はヘッダーのテレビ操作メニューがリモコンとして機能する (どのページからも同じ)。
 *
 * Args:
 *     device_id (string): 引き継ぎ先の Komorebi (テレビ) の ID。
 *     route (RouteLocationNormalizedLoaded): 現在のルート。視聴画面かどうかと、再生対象の ID の取得に使う。
 *     router (Router): 引き継ぎ完了後に一覧ページへ戻るために使う。
 * Returns:
 *     RemoteHandoffResult: 引き継ぎの結果。'NotWatching' の場合はメニューの通常動作 (テレビ選択のみ) を継続させる。
 */
export async function handoffCurrentPlaybackToDevice(
    device_id: string,
    route: RouteLocationNormalizedLoaded,
    router: Router,
): Promise<RemoteHandoffResult> {

    // 視聴画面またはミニプレイヤーで再生中のコンテンツから、引き継ぐ Open コマンドを組み立てる
    let command: Extract<RemoteCommand, {type: 'OpenLive' | 'OpenRecording'}> | null = null;
    // 視聴画面にいた場合だけ一覧ページへ戻す。ミニプレイヤー中は現在の閲覧ページに留める
    let back_path: string | null = null;

    const player_store = usePlayerStore();
    if (route.name === 'TV Watch' && typeof route.params.display_channel_id === 'string') {
        const channel = useChannelsStore().channel.current;
        if (channel.capabilities.remote_playback === false) {
            Message.warning('このチャンネルはテレビへの送信に対応していません。テレビ操作メニューで接続を解除するとブラウザで視聴できます。');
            return 'Unsupported';
        }
        command = {type: 'OpenLive', display_channel_id: route.params.display_channel_id};
        back_path = '/tv/';

    } else if (route.name === 'Videos Watch' && typeof route.params.video_id === 'string' &&
        /^[1-9]\d*$/.test(route.params.video_id)) {
        command = {
            type: 'OpenRecording',
            recorded_program_id: Number(route.params.video_id),
            position_seconds: player_store.video_playback_position,
        };
        back_path = '/videos/';

    } else if (player_store.is_watching === true && player_store.playback_target !== null) {
        if (player_store.playback_target.mode === 'Live') {
            const channel = useChannelsStore().channel.current;
            if (channel.capabilities.remote_playback === false) {
                Message.warning('このチャンネルはテレビへの送信に対応していません。テレビ操作メニューで接続を解除するとブラウザで視聴できます。');
                return 'Unsupported';
            }
            command = {type: 'OpenLive', display_channel_id: player_store.playback_target.display_channel_id};
        } else {
            command = {
                type: 'OpenRecording',
                recorded_program_id: player_store.playback_target.video_id,
                position_seconds: player_store.video_playback_position,
            };
        }
    }

    // 視聴画面でもミニプレイヤー再生中でもないときは引き継がない
    if (command === null) return 'NotWatching';

    // 送信に失敗した場合 (テレビがオフラインなど) はブラウザ側の再生を続けられるよう、視聴状態を維持する
    const sent = await RemoteControl.sendOpenCommand(device_id, command);
    if (sent === false) return 'Failure';

    // 引き継ぎ完了。ローカル側の再生セッションを明示的に終了してから (視聴画面にいた場合のみ) 直前の通常ページまたは一覧ページへ戻る
    const browse_return_path = player_store.last_browse_path &&
        !player_store.last_browse_path.startsWith('/tv/watch/') &&
        !player_store.last_browse_path.startsWith('/videos/watch/')
        ? player_store.last_browse_path
        : back_path;
    await playbackSession.stop();
    Message.success('テレビへ再生を引き継ぎました。');
    if (back_path !== null && browse_return_path !== null) {
        await router.push({path: browse_return_path});
    }
    return 'Success';
}
