<template>
    <div class="mini-player-info" @click="expand">
        <div class="mini-player-info__mobile-progress" aria-hidden="true">
            <div class="mini-player-info__mobile-progress-fill" :style="{ width: `${progressPercent}%` }"></div>
        </div>

        <div v-if="playback_mode === 'Live'" class="mini-player-info__broadcaster">
            <div
                class="ch-sprite"
                :class="{ 'channel-logo--iptv': channelsStore.channel.current.type === 'IPTV' }"
                :chid="channelsStore.channel.current.id"
            >
                <img loading="lazy" :src="`${Utils.api_base_url}/channels/${channelsStore.channel.current.id}/logo`">
            </div>
        </div>

        <div class="mini-player-info__text">
            <div class="mini-player-info__title" v-html="decoratedTitle"></div>
            <div class="mini-player-info__subtitle">
                <template v-if="playback_mode === 'Live'">
                    <span class="mini-player-info__live-dot" aria-hidden="true"></span>
                    <span class="mini-player-info__subtitle-text">{{ liveSubtitle }}</span>
                </template>
                <template v-else>
                    <span class="mini-player-info__subtitle-text">{{ videoSubtitle }}</span>
                </template>
            </div>
        </div>

        <div class="mini-player-info__mobile-actions" @click.stop>
            <button
                v-if="!(playback_mode === 'Live' && channelsStore.channel.current.is_datachannel === true)"
                type="button"
                v-ripple
                class="mini-player-info__action-btn"
                :aria-label="playerStore.is_video_paused ? '再生' : '一時停止'"
                @click="togglePlayPause"
            >
                <Icon :icon="playerStore.is_video_paused ? 'fluent:play-20-filled' : 'fluent:pause-20-filled'" width="20px" />
            </button>
            <button
                type="button"
                v-ripple
                class="mini-player-info__action-btn"
                aria-label="ミニプレイヤーを閉じる"
                @click="close"
            >
                <Icon icon="fluent:dismiss-20-filled" width="20px" />
            </button>
        </div>
    </div>
</template>
<script lang="ts" setup>

import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

import playbackSession from '@/services/player/PlaybackSessionController';
import useChannelsStore from '@/stores/ChannelsStore';
import usePlayerStore from '@/stores/PlayerStore';
import Utils, { ProgramUtils } from '@/utils';

const props = defineProps<{
    playback_mode: 'Live' | 'Video';
}>();

const channelsStore = useChannelsStore();
const playerStore = usePlayerStore();

const live_progress_tick = ref(0);
let live_progress_timer_id: number | null = null;

onMounted(() => {
    live_progress_timer_id = window.setInterval(() => {
        live_progress_tick.value += 1;
    }, 15 * 1000);
});

onBeforeUnmount(() => {
    if (live_progress_timer_id !== null) {
        window.clearInterval(live_progress_timer_id);
        live_progress_timer_id = null;
    }
});

const formatSeconds = (seconds: number): string => {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) {
        return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${minutes}:${String(secs).padStart(2, '0')}`;
};

const decoratedTitle = computed(() => {
    if (props.playback_mode === 'Live') {
        return ProgramUtils.decorateProgramInfo(
            channelsStore.channel.current.program_present,
            'title',
            channelsStore.channel.current.has_paid_program,
        );
    }
    return ProgramUtils.decorateProgramInfo(playerStore.recorded_program, 'title');
});

const liveSubtitle = computed(() => {
    const channel = channelsStore.channel.current;
    const prefix = channel.type !== 'IPTV' && channel.channel_number ? `Ch: ${channel.channel_number} ` : '';
    const time = ProgramUtils.getProgramTime(channel.program_present, true);
    return time ? `${prefix}${channel.name} · ${time}` : `${prefix}${channel.name}`;
});

const effectiveVideoDuration = computed(() => {
    return playerStore.video_duration > 0
        ? playerStore.video_duration
        : playerStore.recorded_program.recorded_video.duration;
});

const videoSubtitle = computed(() => {
    const position = formatSeconds(playerStore.video_playback_position);
    const duration = playerStore.recorded_program.recorded_video.status === 'Recording'
        ? '録画中'
        : formatSeconds(effectiveVideoDuration.value);
    const channel_name = playerStore.recorded_program.channel?.name;
    const offline_suffix = playerStore.is_offline_playback ? ' · オフライン' : '';
    return channel_name
        ? `${position} / ${duration} · ${channel_name}${offline_suffix}`
        : `${position} / ${duration}${offline_suffix}`;
});

const progressPercent = computed(() => {
    if (props.playback_mode === 'Live') {
        void live_progress_tick.value;
        return ProgramUtils.getProgramProgress(channelsStore.channel.current.program_present);
    }
    const duration = effectiveVideoDuration.value;
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    return Math.min(100, Math.max(0, (playerStore.video_playback_position / duration) * 100));
});

const expand = () => playbackSession.expand();
const close = () => playbackSession.stop();
const togglePlayPause = () => playbackSession.togglePlayPause();

</script>
<style lang="scss" scoped>

.mini-player-info {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    padding: 9px 12px 10px;
    background: rgb(var(--v-theme-background-lighten-1));
    color: rgb(var(--v-theme-text));
    cursor: pointer;
    user-select: none;
    transition: background-color 0.15s ease;

    &:hover {
        background: rgb(var(--v-theme-background-lighten-2));
    }

    @include smartphone-vertical {
        flex: 1;
        height: 56px;
        gap: 6px;
        padding: 0 6px 0 10px;
    }

    &__mobile-progress {
        display: none;
        @include smartphone-vertical {
            display: block;
            position: fixed;
            left: 0;
            right: 0;
            bottom: calc(56px + env(safe-area-inset-bottom) + 54px);
            height: 2px;
            background: rgba(255, 255, 255, 0.14);
            pointer-events: none;
            z-index: 10;
        }
    }

    &__mobile-progress-fill {
        height: 100%;
        background: rgb(var(--v-theme-primary));
        transition: width 0.25s linear;
    }

    &__broadcaster {
        flex-shrink: 0;
        --ch-sprite-width: 38;
        --ch-sprite-height: 22;
        --ch-sprite-border-radius: 3;
        width: calc(var(--ch-sprite-width) * 1px);
        height: calc(var(--ch-sprite-height) * 1px);
        border-radius: calc(var(--ch-sprite-border-radius) * 1px);
        background: linear-gradient(150deg, rgb(var(--v-theme-gray)), rgb(var(--v-theme-background-lighten-2)));
        overflow: hidden;

        @include smartphone-vertical {
            display: none;
        }
    }

    &__text {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    &__title {
        font-size: 13.5px;
        font-weight: 700;
        line-height: 1.3;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;

        @include smartphone-vertical {
            font-size: 13px;
        }
        @include smartphone-vertical-short {
            font-size: 12.5px;
        }
    }

    &__subtitle {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 11.5px;
        line-height: 1.25;
    }

    &__live-dot {
        flex-shrink: 0;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #ff4d6d;
    }

    &__subtitle-text {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    &__mobile-actions {
        display: none;
        flex-shrink: 0;
        align-items: center;
        gap: 2px;

        @include smartphone-vertical {
            display: flex;
        }
    }

    &__action-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 38px;
        height: 38px;
        border: none;
        border-radius: 50%;
        background: transparent;
        color: rgb(var(--v-theme-text));
        cursor: pointer;

        &:active {
            background: rgba(255, 255, 255, 0.1);
        }
    }
}

</style>
