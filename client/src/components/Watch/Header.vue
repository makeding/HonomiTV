<template>
    <header class="watch-header" :class="{'watch-header--video': playback_mode === 'Video'}">
        <button
            type="button"
            class="watch-header__back-icon"
            v-ripple
            aria-label="ミニプレイヤーに縮小"
            @click.stop="minimizeToMiniPlayer"
        >
            <Icon icon="fluent:chevron-down-20-filled" width="22px" />
        </button>
        <div class="watch-header__broadcaster" v-if="playback_mode === 'Live'">
            <div class="ch-sprite" :class="{'channel-logo--iptv': channelsStore.channel.current.type === 'IPTV'}" :chid="channelsStore.channel.current.id">
                <img loading="lazy" :src="`${Utils.api_base_url}/channels/${channelsStore.channel.current.id}/logo`">
            </div>
        </div>
        <span class="watch-header__program-title" v-html="ProgramUtils.decorateProgramInfo(
            playback_mode === 'Live' ? channelsStore.channel.current.program_present : playerStore.recorded_program, 'title',
            playback_mode === 'Live' && channelsStore.channel.current.has_paid_program
        )"></span>
        <span class="watch-header__program-time">
            {{ProgramUtils.getProgramTime(playback_mode === 'Live' ? channelsStore.channel.current.program_present : playerStore.recorded_program, true)}}
        </span>
        <v-spacer></v-spacer>
        <button
            type="button"
            v-ripple
            class="watch-header__minimize"
            v-ftooltip.bottom="'ミニプレイヤーに縮小 (I)'"
            aria-label="ミニプレイヤーに縮小"
            @click.stop="minimizeToMiniPlayer"
        >
            <Icon icon="fluent:chevron-down-20-filled" width="21px" />
        </button>
        <RemoteDeviceActivator class="watch-header__cast" />
        <span class="watch-header__now">
            <Icon v-if="is_showing_original_broadcast_time" class="watch-header__timeshift-icon" icon="fluent:history-16-regular" width="16px" />
            {{time}}
        </span>
    </header>
</template>
<script lang="ts">

import { mapStores } from 'pinia';
import { defineComponent, PropType } from 'vue';

import type { Dayjs } from 'dayjs';

import RemoteDeviceActivator from '@/components/RemoteDeviceActivator.vue';
import playbackSession from '@/services/player/PlaybackSessionController';
import useChannelsStore from '@/stores/ChannelsStore';
import usePlayerStore from '@/stores/PlayerStore';
import useSettingsStore from '@/stores/SettingsStore';
import Utils, { dayjs, ProgramUtils } from '@/utils';

export default defineComponent({
    name: 'Watch-Header',
    components: {
        RemoteDeviceActivator,
    },
    props: {
        playback_mode: {
            type: String as PropType<'Live' | 'Video'>,
            required: true,
        },
    },
    data() {
        return {

            // ユーティリティをテンプレートで使えるように
            Utils: Object.freeze(Utils),
            ProgramUtils: Object.freeze(ProgramUtils),

            // 現在時刻 (ライブ再生時は現在時刻、録画再生時は設定に応じて録画当時の時刻または現在時刻)
            time: dayjs().format(Utils.isSmartphoneHorizontal() ? 'HH:mm:ss' : 'YYYY/MM/DD HH:mm:ss'),

            // 録画再生時の再生位置 (秒)
            playback_position: 0,

            // setTimeout の ID (beforeUnmount でクリアするために保持)
            update_time_timer_id: 0 as ReturnType<typeof setTimeout> | number,

            // PlaybackPositionChanged リスナー参照 (解除用)
            playback_position_handler: null as ((event: { playback_position: number }) => void) | null,
        };
    },
    computed: {
        ...mapStores(useChannelsStore, usePlayerStore, useSettingsStore),

        // 元の放送時刻を表示すべきかどうか
        // 録画再生時かつ設定がオンの場合に true
        is_showing_original_broadcast_time(): boolean {
            return this.playback_mode === 'Video' && this.settingsStore.settings.show_original_broadcast_time_during_playback === true;
        },
    },
    methods: {
        formatTime(time_obj: Dayjs): string {
            const is_sp_h = Utils.isSmartphoneHorizontal();
            const formatted = time_obj.format(is_sp_h ? 'HH:mm:ss' : 'YYYY/MM/DD HH:mm:ss');
            return Utils.apply28HourClock(formatted);
        },
        // 元の放送時刻を計算する
        getOriginalBroadcastTime(): Dayjs {
            const recorded_program = this.playerStore.recorded_program;
            // 録画開始時刻を取得 (recording_start_time があればそちらを優先、なければ番組の開始時刻を使用)
            const recording_start_time = recorded_program.recorded_video.recording_start_time ?? recorded_program.start_time;
            // 録画開始時刻に再生位置を加算して元の放送時刻を計算
            return dayjs(recording_start_time).add(this.playback_position, 'second');
        },
        updateTimeCore(): number {
            // 元の放送時刻を表示すべき場合は、元の放送時刻を計算して表示
            if (this.is_showing_original_broadcast_time === true) {
                // 再生中の場合のみ、元の放送時刻を計算して表示
                // 一時停止中の場合は、一時停止した時点の時刻がそのまま表示される
                if (this.playerStore.is_video_paused === false) {
                    this.time = this.formatTime(this.getOriginalBroadcastTime());
                }
                // 再生位置から計算した時刻なので、現在時刻の秒境界に同期させる必要はない
                // 単に 1 秒ごとに更新する
                return 1000;
            } else {
                // 通常は現在時刻を表示
                const now = dayjs();
                this.time = this.formatTime(now);
                // 現在時刻モードでは秒の境界にぴったり合わせて更新
                const ms = now.millisecond();
                return ms > 800 ? 500 : 1000 - ms;
            }
        },
        updateTime() {
            this.update_time_timer_id = setTimeout(() => {
                this.updateTime();
            }, this.updateTimeCore());
        },
        minimizeToMiniPlayer() {
            void playbackSession.minimizeAndNavigate();
        },
    },
    created() {
        // 初期表示の時刻を設定
        this.time = this.formatTime(dayjs());
        this.update_time_timer_id = setTimeout(() => {
            this.updateTime();
        }, 1000);

        // 録画再生時: 再生位置が変更されたときに playback_position を更新
        this.playback_position_handler = (event) => {
            this.playback_position = event.playback_position;
            // シーク時は即座に表示を更新
            if (this.is_showing_original_broadcast_time === true) {
                this.time = this.formatTime(this.getOriginalBroadcastTime());
            }
        };
        this.playerStore.event_emitter.on('PlaybackPositionChanged', this.playback_position_handler);
    },
    beforeUnmount() {
        clearTimeout(this.update_time_timer_id);
        if (this.playback_position_handler !== null) {
            this.playerStore.event_emitter.off('PlaybackPositionChanged', this.playback_position_handler);
            this.playback_position_handler = null;
        }
    },
});

</script>
<style lang="scss" scoped>

.watch-header {
    display: flex;
    align-items: center;
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 82px;
    padding-left: calc(68px + 30px);
    padding-right: 30px;
    background: linear-gradient(to bottom, #000000cf, transparent);
    transition: opacity 0.3s, visibility 0.3s;
    opacity: 0;
    visibility: hidden;
    z-index: 5;

    @include tablet-vertical {
        height: 66px;
        padding-left: 16px;
        padding-right: 16px;
    }
    @include smartphone-horizontal {
        padding-left: calc(68px + 16px);
        padding-right: 16px;
    }
    @include smartphone-horizontal {
        height: 66px;
        padding-left: calc(0px + 16px);
    }
    @include smartphone-vertical {
        height: 50px;
        padding-left: 16px;
        padding-right: 16px;
    }

    &.watch-header--video {
        .watch-header__program-time {
            font-size: 13px;
            @include smartphone-vertical {
                display: none;
            }
        }
    }

    .watch-header__back-icon {
        display: none;
        border: none;
        background: transparent;
        cursor: pointer;
        touch-action: manipulation;
        @include tablet-vertical {
            display: flex;
            position: relative !important;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
            width: 40px;
            height: 40px;
            left: -8px;
            padding: 6px;
            margin-right: -3px;
            border-radius: 50%;
            color: rgb(var(--v-theme-text));
        }
        @include smartphone-horizontal {
            display: flex;
            position: relative !important;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
            width: 36px;
            height: 36px;
            left: -8px;
            padding: 6px;
            margin-right: -3px;
            border-radius: 50%;
            color: rgb(var(--v-theme-text));
        }
        @include smartphone-vertical {
            display: flex;
            position: relative !important;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
            width: 36px;
            height: 36px;
            left: -8px;
            padding: 6px;
            margin-right: -6px;
            border-radius: 50%;
            color: rgb(var(--v-theme-text));
        }
    }

    .watch-header__broadcaster {
        display: inline-block;
        flex-shrink: 0;
        --ch-sprite-width: 64;
        --ch-sprite-height: 36;
        --ch-sprite-border-radius: 5;
        width: calc(var(--ch-sprite-width) * 1px);
        height: calc(var(--ch-sprite-height) * 1px);
        border-radius: calc(var(--ch-sprite-border-radius) * 1px);
        margin-right: 18px;
        border-radius: 5px;
        background: linear-gradient(150deg, rgb(var(--v-theme-gray)), rgb(var(--v-theme-background-lighten-2)));
        object-fit: cover;
        user-select: none;

        @include tablet-vertical {
            --ch-sprite-width: 48;
            --ch-sprite-height: 28;
            --ch-sprite-border-radius: 4;
            margin-right: 12px;
        }
        @include smartphone-horizontal {
            --ch-sprite-width: 36;
            --ch-sprite-height: 28;
            --ch-sprite-border-radius: 4;
            margin-right: 12px;
        }
        @include smartphone-vertical {
            display: none;
            margin-right: 0px;
        }
    }

    .watch-header__program-title {
        font-size: 18px;
        font-weight: bold;
        font-feature-settings: "palt" 1;  // 文字詰め
        letter-spacing: 0.05em;  // 字間を少し空ける
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;

        @include tablet-vertical {
            font-size: 16px;
        }
        @include smartphone-horizontal {
            font-size: 16px;
        }
        @include smartphone-vertical {
            font-size: 14px;
        }
    }

    .watch-header__program-time {
        flex-shrink: 0;
        margin-left: 16px;
        font-size: 15px;
        font-weight: 500;

        @include smartphone-horizontal {
            margin-left: 8px;
            font-size: 14px;
        }
        @include smartphone-vertical {
            margin-left: 8px;
            font-size: 13px;
        }
    }

    .watch-header__now {
        display: flex;
        align-items: center;
        flex-shrink: 0;
        margin-left: 16px;
        font-size: 13px;
        font-weight: 500;

        @include smartphone-horizontal {
            margin-left: 8px;
        }
        @include smartphone-vertical {
            display: none;
        }

        .watch-header__timeshift-icon {
            flex-shrink: 0;
            margin-right: 4px;
            opacity: 0.8;
        }
    }

    // ミニプレイヤーへ縮小するボタン
    .watch-header__minimize {
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        width: 40px;
        height: 40px;
        margin-right: 4px;
        border: none;
        border-radius: 50%;
        background: transparent;
        color: rgb(var(--v-theme-text));
        cursor: pointer;
        transition: background-color 0.15s ease;

        &:hover {
            background: rgba(255, 255, 255, 0.12);
        }

        // モバイル・タブレット縦画面では左端の折りたたみボタンを使うため、右側の重複ボタンを隠す
        @include tablet-vertical {
            display: none;
        }
        @include smartphone-horizontal {
            display: none;
        }
        @include smartphone-vertical {
            display: none;
        }
        // Document Picture-in-Picture ウインドウでは非表示
        @media all and (display-mode: picture-in-picture) {
            display: none;
        }
    }

    // テレビ操作メニュー (Cast) の起動ボタン
    // ホーム画面のヘッダー右上と同じ位置 (時刻表示の隣) に置き、視聴画面からでもテレビへ再生を引き継げるようにする
    .watch-header__cast {
        flex-shrink: 0;
        margin-right: 6px;

        @include smartphone-horizontal {
            margin-right: 2px;
        }
        // スマホ縦画面はヘッダーの高さが 50px しかないため、ボタンを縮小する
        @include smartphone-vertical {
            width: 36px !important;
            height: 36px !important;
            margin-right: 0px;
        }
    }
}

</style>
