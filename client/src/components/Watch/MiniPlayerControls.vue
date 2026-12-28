<template>
    <div
        class="mini-player-controls"
        :class="{
            'mini-player-controls--visible': is_controls_visible || playerStore.is_video_paused,
        }"
        @click.stop="onBackdropClick"
    >
        <div class="mini-player-controls__top">
            <button
                type="button"
                v-ripple
                class="mini-player-controls__icon-btn"
                v-ftooltip.bottom="'プレイヤーを拡大 (I)'"
                aria-label="プレイヤーを拡大"
                @click.stop="expand"
            >
                <Icon icon="fluent:arrow-maximize-20-regular" width="18px" />
            </button>
            <button
                type="button"
                v-ripple
                class="mini-player-controls__icon-btn"
                v-ftooltip.bottom="'ミニプレイヤーを閉じる'"
                aria-label="ミニプレイヤーを閉じる"
                @click.stop="close"
            >
                <Icon icon="fluent:dismiss-20-filled" width="18px" />
            </button>
        </div>

        <div class="mini-player-controls__center">
            <template v-if="playback_mode === 'Live'">
                <button
                    type="button"
                    v-ripple
                    class="mini-player-controls__icon-btn mini-player-controls__icon-btn--medium"
                    :aria-label="settingsStore.settings.tv_channel_up_down_buttons_reverse ? '次のチャンネル' : '前のチャンネル'"
                    v-ftooltip.top="settingsStore.settings.tv_channel_up_down_buttons_reverse ? '次のチャンネル' : '前のチャンネル'"
                    @click.stop="switchChannel('previous')"
                >
                    <Icon icon="fluent:previous-20-filled" width="20px" />
                </button>
                <button
                    v-if="channelsStore.channel.current.is_datachannel !== true"
                    type="button"
                    v-ripple
                    class="mini-player-controls__icon-btn mini-player-controls__icon-btn--primary"
                    :aria-label="playerStore.is_video_paused ? '再生' : '一時停止'"
                    @click.stop="togglePlayPause"
                >
                    <Icon :icon="playerStore.is_video_paused ? 'fluent:play-24-filled' : 'fluent:pause-24-filled'" width="26px" />
                </button>
                <button
                    type="button"
                    v-ripple
                    class="mini-player-controls__icon-btn mini-player-controls__icon-btn--medium"
                    :aria-label="settingsStore.settings.tv_channel_up_down_buttons_reverse ? '前のチャンネル' : '次のチャンネル'"
                    v-ftooltip.top="settingsStore.settings.tv_channel_up_down_buttons_reverse ? '前のチャンネル' : '次のチャンネル'"
                    @click.stop="switchChannel('next')"
                >
                    <Icon icon="fluent:next-20-filled" width="20px" />
                </button>
            </template>
            <template v-else>
                <button
                    type="button"
                    v-ripple
                    class="mini-player-controls__icon-btn mini-player-controls__icon-btn--medium"
                    aria-label="10秒戻す"
                    v-ftooltip.top="'10秒戻す'"
                    @click.stop="seekRelative(-10)"
                >
                    <Icon icon="fluent:skip-back-10-20-regular" width="21px" />
                </button>
                <button
                    type="button"
                    v-ripple
                    class="mini-player-controls__icon-btn mini-player-controls__icon-btn--primary"
                    :aria-label="playerStore.is_video_paused ? '再生' : '一時停止'"
                    @click.stop="togglePlayPause"
                >
                    <Icon :icon="playerStore.is_video_paused ? 'fluent:play-24-filled' : 'fluent:pause-24-filled'" width="26px" />
                </button>
                <button
                    type="button"
                    v-ripple
                    class="mini-player-controls__icon-btn mini-player-controls__icon-btn--medium"
                    aria-label="10秒進む"
                    v-ftooltip.top="'10秒進む'"
                    @click.stop="seekRelative(10)"
                >
                    <Icon icon="fluent:skip-forward-10-20-regular" width="21px" />
                </button>
            </template>
        </div>

        <div class="mini-player-controls__bottom">
            <button
                v-if="playback_mode === 'Live' && channelsStore.channel.current.is_datachannel !== true"
                type="button"
                v-ripple
                class="mini-player-controls__live-pill"
                v-ftooltip.top="'ライブに同期'"
                @click.stop="syncLive"
            >
                <span class="mini-player-controls__live-dot"></span>
                <span>LIVE</span>
            </button>
            <div v-else></div>
            <div class="mini-player-controls__bottom-right">
                <button
                    type="button"
                    v-ripple
                    class="mini-player-controls__icon-btn"
                    :class="{ 'mini-player-controls__icon-btn--accent': settingsStore.settings.selected_remote_device_id !== null }"
                    :aria-label="castButtonLabel"
                    v-ftooltip.top="castButtonLabel"
                    @click.stop="castToDevice"
                >
                    <Icon
                        :icon="settingsStore.settings.selected_remote_device_id !== null ? 'material-symbols:cast-connected-rounded' : 'material-symbols:cast-rounded'"
                        width="18px"
                    />
                </button>
                <button
                    type="button"
                    v-ripple
                    class="mini-player-controls__icon-btn"
                    :aria-label="playerStore.is_video_muted ? 'ミュート解除' : 'ミュート'"
                    v-ftooltip.top="playerStore.is_video_muted ? 'ミュート解除' : 'ミュート'"
                    @click.stop="toggleMute"
                >
                    <Icon
                        :icon="playerStore.is_video_muted ? 'fluent:speaker-mute-20-filled' : 'fluent:speaker-2-20-filled'"
                        width="18px"
                    />
                </button>
            </div>
        </div>

        <div class="mini-player-controls__progress" aria-hidden="true">
            <div class="mini-player-controls__progress-fill" :style="{ width: `${progressPercent}%` }"></div>
        </div>
    </div>
</template>
<script lang="ts" setup>

import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import playbackSession from '@/services/player/PlaybackSessionController';
import { requestRemoteDeviceMenuOpen, selectedRemoteDeviceName } from '@/services/RemoteControlUI';
import { handoffCurrentPlaybackToDevice } from '@/services/RemoteHandoff';
import useChannelsStore from '@/stores/ChannelsStore';
import usePlayerStore from '@/stores/PlayerStore';
import useSettingsStore from '@/stores/SettingsStore';
import Utils, { ProgramUtils } from '@/utils';

const props = defineProps<{
    playback_mode: 'Live' | 'Video';
}>();

const channelsStore = useChannelsStore();
const playerStore = usePlayerStore();
const settingsStore = useSettingsStore();
const route = useRoute();
const router = useRouter();

const is_controls_visible = ref(false);
let hide_timer_id: number | null = null;
const live_progress_tick = ref(0);
let live_progress_timer_id: number | null = null;

onMounted(() => {
    live_progress_timer_id = window.setInterval(() => {
        live_progress_tick.value += 1;
    }, 15 * 1000);
});

onBeforeUnmount(() => {
    if (hide_timer_id !== null) {
        window.clearTimeout(hide_timer_id);
        hide_timer_id = null;
    }
    if (live_progress_timer_id !== null) {
        window.clearInterval(live_progress_timer_id);
        live_progress_timer_id = null;
    }
});

const progressPercent = computed(() => {
    if (props.playback_mode === 'Live') {
        void live_progress_tick.value;
        return ProgramUtils.getProgramProgress(channelsStore.channel.current.program_present);
    }
    const duration = playerStore.video_duration > 0
        ? playerStore.video_duration
        : playerStore.recorded_program.recorded_video.duration;
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    const ratio = (playerStore.video_playback_position / duration) * 100;
    return Math.min(100, Math.max(0, ratio));
});

const clearHideTimer = () => {
    if (hide_timer_id !== null) {
        window.clearTimeout(hide_timer_id);
        hide_timer_id = null;
    }
};

const scheduleControlsAutoHide = () => {
    clearHideTimer();
    hide_timer_id = window.setTimeout(() => {
        is_controls_visible.value = false;
        hide_timer_id = null;
    }, 3000);
};

const keepControlsVisibleOnTouch = () => {
    if (Utils.isTouchDevice() && is_controls_visible.value) {
        scheduleControlsAutoHide();
    }
};

const onBackdropClick = () => {
    // タッチデバイスでは上スワイプジェスチャーや拡大ボタンでフル画面へ復元するため、
    // 映像領域のタップは操作オーバーレイの表示/非表示トグルのみに留める
    if (Utils.isTouchDevice()) {
        if (playerStore.is_video_paused) {
            clearHideTimer();
            return;
        }
        if (is_controls_visible.value) {
            clearHideTimer();
            is_controls_visible.value = false;
        } else {
            is_controls_visible.value = true;
            scheduleControlsAutoHide();
        }
        return;
    }
    void expand();
};

const expand = () => playbackSession.expand();
const close = () => playbackSession.stop();
const togglePlayPause = () => {
    keepControlsVisibleOnTouch();
    playbackSession.togglePlayPause();
};
const toggleMute = () => {
    keepControlsVisibleOnTouch();
    playbackSession.toggleMute();
};
const seekRelative = (seconds: number) => {
    keepControlsVisibleOnTouch();
    playbackSession.seekRelative(seconds);
};
const syncLive = () => {
    keepControlsVisibleOnTouch();
    playbackSession.syncLive();
};

const castButtonLabel = computed(() => {
    if (settingsStore.settings.selected_remote_device_id !== null) {
        return selectedRemoteDeviceName.value
            ? `${selectedRemoteDeviceName.value} へ再生を送る`
            : '接続中のテレビへ再生を送る';
    }
    return 'テレビで再生';
});

const castToDevice = () => {
    keepControlsVisibleOnTouch();
    const device_id = settingsStore.settings.selected_remote_device_id;
    if (device_id !== null) {
        void handoffCurrentPlaybackToDevice(device_id, route, router);
        return;
    }
    requestRemoteDeviceMenuOpen();
};

const switchChannel = (direction: 'previous' | 'next') => {
    keepControlsVisibleOnTouch();
    const reversed = settingsStore.settings.tv_channel_up_down_buttons_reverse;
    const target_channel = direction === 'previous'
        ? (reversed ? channelsStore.channel.next : channelsStore.channel.previous)
        : (reversed ? channelsStore.channel.previous : channelsStore.channel.next);
    void playbackSession.switchLiveChannel(target_channel.display_channel_id, { zapping: true });
};

</script>
<style lang="scss" scoped>

.mini-player-controls {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 8px;
    background: linear-gradient(
        to bottom,
        rgba(0, 0, 0, 0.62) 0%,
        rgba(0, 0, 0, 0.16) 35%,
        rgba(0, 0, 0, 0.16) 65%,
        rgba(0, 0, 0, 0.68) 100%
    );
    opacity: 0;
    transition: opacity 0.18s ease;
    z-index: 12;
    cursor: pointer;

    @media (hover: hover) and (pointer: fine) {
        &:hover {
            opacity: 1;
        }
    }

    &:focus-within,
    &--visible {
        opacity: 1;
    }

    // タッチデバイスで操作オーバーレイが非表示の間は、見えないボタンへの誤タップを防ぐ
    @media (hover: none), (pointer: coarse) {
        &:not(.mini-player-controls--visible):not(:focus-within) {
            .mini-player-controls__top,
            .mini-player-controls__center,
            .mini-player-controls__bottom {
                pointer-events: none;
            }
        }
    }

    &__top,
    &__bottom {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
    }

    &__bottom-right {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    &__center {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 14px;
    }

    &__icon-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 30px;
        height: 30px;
        border: none;
        border-radius: 50%;
        background: rgba(18, 16, 20, 0.64);
        color: #ffffff;
        cursor: pointer;
        transition: background-color 0.15s ease, transform 0.12s ease;

        &:hover {
            background: rgba(18, 16, 20, 0.88);
        }
        &:active {
            transform: scale(0.94);
        }

        &--medium {
            width: 34px;
            height: 34px;
        }

        &--primary {
            width: 44px;
            height: 44px;
            background: rgba(18, 16, 20, 0.78);
        }

        &--accent {
            color: rgb(var(--v-theme-primary));
        }

        @media (pointer: coarse) {
            width: 38px;
            height: 38px;

            &--medium {
                width: 40px;
                height: 40px;
            }

            &--primary {
                width: 46px;
                height: 46px;
            }
        }
    }

    &__live-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 22px;
        padding: 0 8px;
        border: none;
        border-radius: 999px;
        background: rgba(18, 16, 20, 0.72);
        color: #ffffff;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.04em;
        cursor: pointer;
        transition: background-color 0.15s ease;

        @media (pointer: coarse) {
            height: 28px;
            padding: 0 10px;
        }

        &:hover {
            background: rgba(18, 16, 20, 0.92);
        }
    }

    &__live-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #ff4d6d;
    }

    &__progress {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 3px;
        background: rgba(255, 255, 255, 0.22);
        pointer-events: none;
    }

    &__progress-fill {
        height: 100%;
        background: rgb(var(--v-theme-primary));
        transition: width 0.25s linear;
    }
}

</style>
