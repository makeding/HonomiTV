<template>
    <div class="mini-player-info" @click="expand">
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
            <div v-if="playback_mode === 'Video'" class="mini-player-info__subtitle">
                <span class="mini-player-info__subtitle-text">{{ videoSubtitle }}</span>
            </div>
        </div>

        <div class="mini-player-info__actions" @click.stop>
            <button
                v-if="!(playback_mode === 'Live' && channelsStore.channel.current.is_datachannel === true)"
                type="button"
                v-ripple
                class="mini-player-info__action-btn"
                :aria-label="playerStore.is_video_paused ? '再生' : '一時停止'"
                @click="togglePlayPause"
            >
                <Icon :icon="playerStore.is_video_paused ? 'fluent:play-24-filled' : 'fluent:pause-24-filled'" width="22px" />
            </button>
            <button
                type="button"
                v-ripple
                class="mini-player-info__action-btn"
                aria-label="ミニプレイヤーを閉じる"
                @click="close"
            >
                <Icon icon="fluent:dismiss-24-regular" width="22px" />
            </button>
        </div>
    </div>
</template>
<script lang="ts" setup>

import { computed } from 'vue';

import playbackSession from '@/services/player/PlaybackSessionController';
import useChannelsStore from '@/stores/ChannelsStore';
import usePlayerStore from '@/stores/PlayerStore';
import Utils, { ProgramUtils } from '@/utils';

const props = defineProps<{
    playback_mode: 'Live' | 'Video';
}>();

const channelsStore = useChannelsStore();
const playerStore = usePlayerStore();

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

const expand = () => playbackSession.expand();
const close = () => playbackSession.stop();
const togglePlayPause = () => playbackSession.togglePlayPause();

</script>
<style lang="scss" scoped>

.mini-player-info {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    min-height: 58px;
    padding: 10px 8px 10px 12px;
    background: rgb(var(--v-theme-background-lighten-1));
    color: rgb(var(--v-theme-text));
    cursor: pointer;
    user-select: none;
    transition: background-color 0.15s ease;

    @media (hover: hover) and (pointer: fine) {
        &:hover {
            background: rgb(var(--v-theme-background-lighten-2));
        }
    }

    &__broadcaster {
        flex-shrink: 0;
        --ch-sprite-width: 48;
        --ch-sprite-height: 28;
        --ch-sprite-border-radius: 5;
        width: calc(var(--ch-sprite-width) * 1px);
        height: calc(var(--ch-sprite-height) * 1px);
        border-radius: calc(var(--ch-sprite-border-radius) * 1px);
        background: linear-gradient(150deg, rgb(var(--v-theme-gray)), rgb(var(--v-theme-background-lighten-2)));
        overflow: hidden;

        @include smartphone-vertical-short {
            --ch-sprite-width: 42;
            --ch-sprite-height: 24;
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
        font-size: 14px;
        font-weight: 600;
        line-height: 1.35;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;

        @include smartphone-vertical-short {
            font-size: 13px;
        }
    }

    &__subtitle {
        display: flex;
        align-items: center;
        min-width: 0;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 11.5px;
        line-height: 1.25;
        font-variant-numeric: tabular-nums;
    }

    &__subtitle-text {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    &__actions {
        display: flex;
        flex-shrink: 0;
        align-items: center;
        gap: 2px;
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
        touch-action: manipulation;
        transition: background-color 0.15s ease, transform 0.1s ease;

        @media (hover: hover) and (pointer: fine) {
            &:hover {
                background: rgba(255, 255, 255, 0.1);
            }
        }
        &:active {
            transform: scale(0.92);
            background: rgba(255, 255, 255, 0.14);
        }
    }
}

</style>
