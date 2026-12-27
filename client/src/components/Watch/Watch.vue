<template>
    <div
        class="route-container watch-shell-container"
        :class="{
            'watch-shell-container--expanded': playerStore.is_expanded,
            'watch-shell-container--mini': playerStore.is_mini,
            'watch-shell-container--hidden-for-pip': playerStore.is_mini && playerStore.is_document_pip,
            'watch-shell-container--dragging': is_gesture_dragging,
            'watch-shell-container--settling': is_gesture_settling,
        }"
        :style="shellGestureStyle"
        @pointerdown="onMiniPointerDown"
        @pointermove="onMiniPointerMove"
        @pointerup="onMiniPointerEnd"
        @pointercancel="onMiniPointerCancel"
        @click.capture="onShellClickCapture"
    >
        <main class="watch-container" :class="{
                'watch-container--expanded': playerStore.is_expanded,
                'watch-container--mini': playerStore.is_mini,
                'watch-container--control-display': playerStore.is_control_display,
                'watch-container--panel-display': Utils.isSmartphoneVertical() || Utils.isTabletVertical() ? true :
                    playerStore.is_data_broadcasting_display ? playerStore.is_data_broadcasting_panel_display :
                        playerStore.is_panel_display,
                'watch-container--fullscreen': playerStore.is_fullscreen,
                'watch-container--document-pip': playerStore.is_document_pip,
                'watch-container--video': playback_mode === 'Video',
            }">
            <WatchNavigation />
            <div class="watch-content"
                 @pointerdown="onExpandedPointerDown"
                 @pointermove="onExpandedPointerMove"
                 @pointerup="onExpandedPointerEnd"
                 @pointercancel="onExpandedPointerCancel"
                 @mousemove="onWatchContentEvent($event)"
                 @touchmove="onWatchContentEvent($event)"
                 @click="onWatchContentEvent($event)">
                <WatchHeader :playback_mode="playback_mode" />
                <WatchPlayer :playback_mode="playback_mode" />
                <MiniPlayerControls v-if="playerStore.is_mini" :playback_mode="playback_mode" />
            </div>
            <MiniPlayerInfoBar v-if="playerStore.is_mini" :playback_mode="playback_mode" />
            <WatchPanel :playback_mode="playback_mode" :style="panelGestureStyle" />
        </main>
        <KeyboardShortcutList :playback_mode="playback_mode" />
        <LShapedScreenCropSettings />
    </div>
</template>
<script lang="ts">

import { mapStores } from 'pinia';
import { defineComponent, PropType } from 'vue';

import WatchHeader from '@/components/Watch/Header.vue';
import KeyboardShortcutList from '@/components/Watch/KeyboardShortcutList.vue';
import LShapedScreenCropSettings from '@/components/Watch/LShapedScreenCropSettings.vue';
import MiniPlayerControls from '@/components/Watch/MiniPlayerControls.vue';
import MiniPlayerInfoBar from '@/components/Watch/MiniPlayerInfoBar.vue';
import WatchNavigation from '@/components/Watch/Navigation.vue';
import WatchPanel from '@/components/Watch/Panel.vue';
import WatchPlayer from '@/components/Watch/Player.vue';
import playbackSession from '@/services/player/PlaybackSessionController';
import usePlayerStore from '@/stores/PlayerStore';
import useSettingsStore from '@/stores/SettingsStore';
import Utils from '@/utils';
import {
    computeReleaseVelocityY,
    isSwipeIgnoredTarget,
    prefersReducedMotion,
    rubberband,
    shouldCommitVerticalSwipe,
    type SwipeSample,
} from '@/utils/VerticalSwipeGesture';

interface ActiveSwipeState {
    mode: 'expanded' | 'mini';
    pointerId: number;
    startX: number;
    startY: number;
    committed: boolean;
    samples: SwipeSample[];
    captureTarget: HTMLElement | null;
}

// ライブ視聴・ビデオ視聴共通の視聴画面
export default defineComponent({
    name: 'Watch',
    components: {
        KeyboardShortcutList,
        LShapedScreenCropSettings,
        MiniPlayerControls,
        MiniPlayerInfoBar,
        WatchHeader,
        WatchNavigation,
        WatchPanel,
        WatchPlayer,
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
            // 縦スワイプによる縮小/展開/終了ジェスチャーの描画状態
            gesture_offset_y: 0,
            gesture_opacity: 1,
            is_gesture_dragging: false,
            is_gesture_settling: false,
            active_swipe: null as ActiveSwipeState | null,
            suppress_next_click: false,
            settle_timer_id: null as number | null,
        };
    },
    computed: {
        ...mapStores(usePlayerStore, useSettingsStore),

        shellGestureStyle(): Record<string, string> {
            if (this.gesture_offset_y === 0 && this.gesture_opacity === 1) {
                return {};
            }
            if (prefersReducedMotion()) {
                return this.gesture_opacity < 1 ? { opacity: String(this.gesture_opacity) } : {};
            }
            if (this.playerStore.is_expanded && this.gesture_offset_y > 0) {
                const progress = Math.min(1, this.gesture_offset_y / 280);
                const scale = 1 - progress * 0.08;
                const radius = Math.round(progress * 18);
                return {
                    transform: `translate3d(0, ${this.gesture_offset_y}px, 0) scale(${scale})`,
                    transformOrigin: 'center top',
                    borderRadius: `${radius}px`,
                };
            }
            return {
                transform: `translate3d(0, ${this.gesture_offset_y}px, 0)`,
                opacity: String(this.gesture_opacity),
            };
        },

        panelGestureStyle(): Record<string, string> {
            if (!this.playerStore.is_expanded || this.gesture_offset_y <= 0 || prefersReducedMotion()) {
                return {};
            }
            const progress = Math.min(1, this.gesture_offset_y / 220);
            return {
                opacity: String(Math.max(0.25, 1 - progress * 0.75)),
            };
        },
    },
    watch: {
        // 前回視聴画面を開いた際にパネルが表示されていたかどうかを随時保存する
        'playerStore.is_panel_display': {
            handler() {
                this.settingsStore.settings.showed_panel_last_time = this.playerStore.is_panel_display;
            }
        },
        // Virtual Keyboard API の制御はフル視聴画面表示中のみ有効化し、ミニプレイヤー中の通常画面の入力を妨げない
        'playerStore.is_expanded': {
            immediate: true,
            handler(is_expanded: boolean) {
                this.resetGestureVisuals(false);
                if ('virtualKeyboard' in navigator) {
                    navigator.virtualKeyboard.overlaysContent = is_expanded;
                    if (is_expanded === false) {
                        this.playerStore.is_virtual_keyboard_display = false;
                    }
                }
            }
        },
    },
    // 開始時に実行
    created() {

        // Virtual Keyboard API に対応している場合は、仮想キーボードの開閉を検知する
        if ('virtualKeyboard' in navigator) {
            navigator.virtualKeyboard.ongeometrychange = (event) => {
                if (!this.playerStore.is_expanded ||
                    (event.target.boundingRect.width === 0 && event.target.boundingRect.height === 0)) {
                    this.playerStore.is_virtual_keyboard_display = false;
                } else {
                    this.playerStore.is_virtual_keyboard_display = true;
                }
            };
        }
    },
    // 終了前に実行
    beforeUnmount() {
        if (this.settle_timer_id !== null) {
            window.clearTimeout(this.settle_timer_id);
            this.settle_timer_id = null;
        }
        // 仮想キーボード周りの操作をブラウザに戻す
        if ('virtualKeyboard' in navigator) {
            navigator.virtualKeyboard.overlaysContent = false;
            navigator.virtualKeyboard.ongeometrychange = null;
        }
    },
    methods: {
        onWatchContentEvent(event: Event): void {
            if (this.playerStore.is_mini || this.is_gesture_dragging) return;
            this.playerStore.event_emitter.emit('SetControlDisplayTimer', {
                event,
                is_player_region_event: true,
            });
        },

        onShellClickCapture(event: MouseEvent): void {
            if (this.suppress_next_click) {
                this.suppress_next_click = false;
                event.preventDefault();
                event.stopPropagation();
            }
        },

        resetGestureVisuals(animate: boolean): void {
            if (this.settle_timer_id !== null) {
                window.clearTimeout(this.settle_timer_id);
                this.settle_timer_id = null;
            }
            this.active_swipe = null;
            this.is_gesture_dragging = false;
            this.is_gesture_settling = animate;
            this.gesture_offset_y = 0;
            this.gesture_opacity = 1;
            if (animate) {
                this.settle_timer_id = window.setTimeout(() => {
                    this.is_gesture_settling = false;
                    this.settle_timer_id = null;
                }, 260);
            }
        },

        onExpandedPointerDown(event: PointerEvent): void {
            if (!this.playerStore.is_expanded) return;
            if (this.playerStore.is_fullscreen || this.playerStore.is_document_pip ||
                this.playerStore.is_data_broadcasting_display || this.playerStore.is_player_setting_panel_open) {
                return;
            }
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            const extraIgnored = event.pointerType === 'mouse'
                ? '.watch-header, .dplayer-controller, .watch-player__button'
                : '.watch-player__button';
            if (isSwipeIgnoredTarget(event.target, extraIgnored)) return;

            this.is_gesture_settling = false;
            this.active_swipe = {
                mode: 'expanded',
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                committed: false,
                samples: [{ y: event.clientY, time: event.timeStamp }],
                captureTarget: event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
            };
        },

        onExpandedPointerMove(event: PointerEvent): void {
            const swipe = this.active_swipe;
            if (swipe === null || swipe.mode !== 'expanded' || swipe.pointerId !== event.pointerId) return;

            const dx = event.clientX - swipe.startX;
            const dy = event.clientY - swipe.startY;
            if (!swipe.committed) {
                if (Math.abs(dx) > 12 && Math.abs(dx) >= Math.abs(dy)) {
                    // 横方向のスワイプ/シーク操作は邪魔しない
                    this.active_swipe = null;
                    return;
                }
                if (dy > 10 && dy > Math.abs(dx) * 1.2) {
                    swipe.committed = true;
                    this.is_gesture_dragging = true;
                    try {
                        swipe.captureTarget?.setPointerCapture(event.pointerId);
                    } catch {
                        // 一部環境で setPointerCapture が例外になっても継続する
                    }
                } else {
                    return;
                }
            }

            swipe.samples.push({ y: event.clientY, time: event.timeStamp });
            if (swipe.samples.length > 8) swipe.samples.shift();

            // 下方向は 1:1 追従し、開始点より上に引き戻した場合は 0 に留める
            this.gesture_offset_y = Math.max(0, dy);
        },

        onExpandedPointerEnd(event: PointerEvent): void {
            const swipe = this.active_swipe;
            if (swipe === null || swipe.mode !== 'expanded' || swipe.pointerId !== event.pointerId) return;

            if (!swipe.committed) {
                this.active_swipe = null;
                return;
            }

            this.suppress_next_click = true;
            window.setTimeout(() => { this.suppress_next_click = false; }, 120);

            const velocityY = computeReleaseVelocityY(swipe.samples);
            const offsetY = event.clientY - swipe.startY;
            const shouldMinimize = shouldCommitVerticalSwipe({
                offsetY,
                velocityY,
                direction: 'down',
                distanceThreshold: 84,
                velocityThreshold: 380,
                projectedThreshold: 130,
            });

            if (shouldMinimize) {
                this.resetGestureVisuals(false);
                void playbackSession.minimizeAndNavigate();
            } else {
                this.resetGestureVisuals(true);
            }
        },

        onExpandedPointerCancel(event: PointerEvent): void {
            const swipe = this.active_swipe;
            if (swipe === null || swipe.mode !== 'expanded' || swipe.pointerId !== event.pointerId) return;
            this.resetGestureVisuals(true);
        },

        onMiniPointerDown(event: PointerEvent): void {
            if (!this.playerStore.is_mini) return;
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            if (isSwipeIgnoredTarget(event.target)) return;

            this.is_gesture_settling = false;
            this.active_swipe = {
                mode: 'mini',
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                committed: false,
                samples: [{ y: event.clientY, time: event.timeStamp }],
                captureTarget: event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
            };
        },

        onMiniPointerMove(event: PointerEvent): void {
            const swipe = this.active_swipe;
            if (swipe === null || swipe.mode !== 'mini' || swipe.pointerId !== event.pointerId) return;

            const dx = event.clientX - swipe.startX;
            const dy = event.clientY - swipe.startY;
            if (!swipe.committed) {
                if (Math.abs(dx) > 12 && Math.abs(dx) >= Math.abs(dy)) {
                    this.active_swipe = null;
                    return;
                }
                if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.15) {
                    swipe.committed = true;
                    this.is_gesture_dragging = true;
                    try {
                        swipe.captureTarget?.setPointerCapture(event.pointerId);
                    } catch {
                        // ignore
                    }
                } else {
                    return;
                }
            }

            swipe.samples.push({ y: event.clientY, time: event.timeStamp });
            if (swipe.samples.length > 8) swipe.samples.shift();

            if (dy < 0) {
                // 上スワイプ (展開): 柔らかいラバーバンドで引き上げ感を出す
                this.gesture_offset_y = -rubberband(-dy, 160);
                this.gesture_opacity = 1;
            } else {
                // 下スワイプ (閉じる): 1:1 追従 + フェードアウトで終了方向を予告する
                this.gesture_offset_y = dy;
                this.gesture_opacity = Math.max(0.2, 1 - dy / 110);
            }
        },

        onMiniPointerEnd(event: PointerEvent): void {
            const swipe = this.active_swipe;
            if (swipe === null || swipe.mode !== 'mini' || swipe.pointerId !== event.pointerId) return;

            if (!swipe.committed) {
                this.active_swipe = null;
                return;
            }

            this.suppress_next_click = true;
            window.setTimeout(() => { this.suppress_next_click = false; }, 120);

            const velocityY = computeReleaseVelocityY(swipe.samples);
            const offsetY = event.clientY - swipe.startY;

            const shouldExpand = shouldCommitVerticalSwipe({
                offsetY,
                velocityY,
                direction: 'up',
                distanceThreshold: 40,
                velocityThreshold: 340,
                projectedThreshold: 80,
            });
            const shouldClose = shouldCommitVerticalSwipe({
                offsetY,
                velocityY,
                direction: 'down',
                distanceThreshold: 42,
                velocityThreshold: 340,
                projectedThreshold: 80,
            });

            if (shouldExpand) {
                this.resetGestureVisuals(false);
                void playbackSession.expand();
            } else if (shouldClose) {
                this.resetGestureVisuals(false);
                void playbackSession.stop();
            } else {
                this.resetGestureVisuals(true);
            }
        },

        onMiniPointerCancel(event: PointerEvent): void {
            const swipe = this.active_swipe;
            if (swipe === null || swipe.mode !== 'mini' || swipe.pointerId !== event.pointerId) return;
            this.resetGestureVisuals(true);
        },
    },
});

</script>
<style lang="scss">

// 上書きしたいスタイル

// コントロール表示時
.watch-container.watch-container--control-display {
    .watch-player__dplayer {
        .dplayer-controller-mask, .dplayer-controller {
            opacity: 1 !important;
            visibility: visible !important;
            .dplayer-comment-box {
                left: calc(68px + 20px);
                @include tablet-vertical {
                    left: calc(0px + 16px);
                }
                @include smartphone-horizontal {
                    left: calc(0px + 16px);
                }
                @include smartphone-vertical {
                    left: calc(0px + 16px);
                }
            }
        }
        .dplayer-notice {
            left: calc(68px + 30px);
            bottom: 62px;
            @include tablet-vertical {
                left: calc(0px + 16px);
                bottom: 62px !important;
            }
            @include smartphone-horizontal {
                left: calc(0px + 16px);
            }
            @include smartphone-vertical {
                left: calc(0px + 16px);
                bottom: 62px !important;
            }
        }
        .dplayer-info-panel {
            top: 82px;
            left: calc(68px + 30px);
            @include tablet-horizontal {
                left: calc(0px + 16px);
            }
            @include smartphone-horizontal {
                left: calc(0px + 16px);
            }
            @include smartphone-vertical {
                left: calc(0px + 16px);
            }
        }
        .dplayer-comment-setting-box {
            left: calc(68px + 20px);
            @include tablet-vertical {
                left: calc(0px + 16px);
            }
            @include smartphone-horizontal {
                left: calc(0px + 16px);
            }
            @include smartphone-vertical {
                left: calc(0px + 16px);
            }
        }
        .dplayer-mobile .dplayer-mobile-icon-wrap {
            opacity: 0.7 !important;
            visibility: visible !important;
        }
    }
}

// コントロール非表示時
.watch-container:not(.watch-container--control-display) {
    .watch-player__dplayer {
        .dplayer-danmaku {
            max-height: 100% !important;
            aspect-ratio: 16 / 9 !important;
        }
        .dplayer-notice {
            bottom: 20px !important;
        }
    }
}

// 非フルスクリーン時
.watch-container:not(.watch-container--fullscreen) {
    .watch-player__dplayer.dplayer-mobile {
        .dplayer-setting-box {
            @include smartphone-vertical {
                // スマホ縦画面かつ非フルスクリーン時のみ、設定パネルを画面下部にオーバーレイ配置
                position: fixed;
                left: 0px !important;
                right: 0px !important;
                bottom: env(safe-area-inset-bottom) !important;  // iPhone X 以降の Home Indicator の高さ分
                width: 100% !important;
                height: 100% !important;
                background: rgb(var(--v-theme-background));
                transform: translateY(40%) !important;
                z-index: 100 !important;
            }
            &.dplayer-setting-box-open {
                transform: translateY(0%) !important;
            }
        }
    }
}
// フルスクリーン時
.watch-container.watch-container--fullscreen {
    .watch-player__dplayer {
        .dplayer-controller {
            padding-left: 20px !important;
        }
        &.dplayer-mobile .dplayer-controller {
            padding-left: 30px !important;
            @include tablet-vertical {
                padding-left: 16px !important;
            }
            @include smartphone-horizontal {
                padding-left: 16px !important;
            }
            @include smartphone-vertical {
                padding-left: 16px !important;
            }
        }
        .dplayer-comment-box, .dplayer-comment-setting-box {
            left: 20px !important;
            @include tablet-vertical {
                left: 16px !important;
            }
            @include smartphone-horizontal {
                left: 16px !important;
            }
            @include smartphone-vertical {
                left: 16px !important;
            }
        }
    }
    .watch-header__back-icon {
        display: none !important;
    }
}

// フルスクリーン時 + コントロール表示時
.watch-container.watch-container--fullscreen.watch-container--control-display {
    .watch-player__dplayer {
        .dplayer-notice, .dplayer-info-panel {
            left: 30px !important;
            @include tablet-vertical {
                left: 16px !important;
            }
            @include smartphone-horizontal {
                left: 16px !important;
            }
            @include smartphone-vertical {
                left: 16px !important;
            }
        }
    }
}

// Document Picture-in-Picture 時
.watch-container.watch-container--document-pip {
    // ナビゲーションを強制表示
    .watch-navigation {
        opacity: 1 !important;
        visibility: visible !important;
    }
}

// ビデオ視聴時 + コントロール表示時のみ適用されるスタイル
.watch-container.watch-container--video.watch-container--control-display {
    .watch-player__dplayer {
        .dplayer-notice {
            bottom: 74px !important;
        }
        &.dplayer-mobile .dplayer-notice {
            bottom: 71px !important;
            @include smartphone-vertical {
                bottom: 50px !important;
            }
        }
    }
}

// ビデオ視聴時 + フルスクリーン時のみ適用されるスタイル
.watch-container.watch-container--video.watch-container--fullscreen {
    .watch-player__dplayer {
        .dplayer-bar-wrap {
            width: calc(100% - (18px * 2)) !important;
        }
        &.dplayer-mobile .dplayer-bar-wrap {
            width: calc(100% - (30px * 2));
            @include tablet-horizontal {
                width: calc(100% - (30px * 2)) !important;
            }
            @include tablet-vertical {
                width: calc(100% - (18px * 2)) !important;
            }
            @include smartphone-horizontal {
                width: calc(100% - (18px * 2)) !important;
            }
            @include smartphone-vertical {
                width: calc(100% - (18px * 2)) !important;
            }
        }
    }
}

// Document Picture-in-Picture 時の「ピクチャー イン ピクチャーを再生しています」のテキスト
.watch-container {
    .playing-in-pip {
        display: flex;
        flex-direction: column;
        gap: 20px;
        align-items: center;
        justify-content: center;
        width: 100%;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 24px;
        padding: 20px;
        @include smartphone-vertical {
            aspect-ratio: 16 / 9;
        }

        &__close-button {
            padding: 12px 16px;
            border-radius: 8px;
            font-size: 15px;
            background: rgb(var(--v-theme-background-lighten-1));
            transition: background-color 0.15s;
            cursor: pointer;

            &:hover {
                background: rgb(var(--v-theme-background-lighten-2));
            }
        }
    }
}

// ミニプレイヤー表示時は DPlayer 標準の操作 UI・通知・背景ロゴを抑制し、専用の軽量オーバーレイを使う
.watch-container.watch-container--mini {
    .watch-player__dplayer {
        height: 100% !important;

        .dplayer-controller,
        .dplayer-controller-mask,
        .dplayer-setting-box,
        .dplayer-comment-box,
        .dplayer-comment-setting-box,
        .dplayer-notice,
        .dplayer-info-panel,
        .dplayer-mobile-icon-wrap,
        .dplayer-bezel {
            display: none !important;
        }
        .dplayer-video-wrap {
            height: 100% !important;
        }
        .dplayer-danmaku {
            max-height: 100% !important;
            aspect-ratio: 16 / 9 !important;
        }
    }
    .watch-player__button,
    .watch-player__dplayer-setting-cover,
    .watch-player__data-status {
        display: none !important;
    }
    .watch-player__background-logo {
        height: 16px !important;
        right: 12px !important;
        bottom: 10px !important;
    }
    .watch-player__buffering {
        width: 30px !important;
        height: 30px !important;
    }
}

</style>
<style lang="scss" scoped>

.watch-shell-container {
    position: fixed;
    overflow: hidden;

    &.watch-shell-container--dragging {
        will-change: transform, opacity;
    }

    &.watch-shell-container--settling {
        transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease, border-radius 0.22s ease;
        @media (prefers-reduced-motion: reduce) {
            transition: opacity 0.16s ease;
        }
    }

    &.watch-shell-container--expanded {
        inset: 0;
        width: 100%;
        height: 100vh !important;
        height: 100dvh !important;
        border-bottom: env(safe-area-inset-bottom) solid rgb(var(--v-theme-background));  // Home Indicator 分浮かせる余白の背景色
        background: rgb(var(--v-theme-black)) !important;
        z-index: 30;
        // タブレット横画面・スマホ横画面のみ Home Indicator 分浮かせる余白の背景色を rgb(var(--v-theme-black)) にする
        // 映像の左右の黒い余白と背景色を合わせる
        @include tablet-horizontal {
            border-bottom: env(safe-area-inset-bottom) solid rgb(var(--v-theme-black));
        }
        @include smartphone-horizontal {
            border-bottom: env(safe-area-inset-bottom) solid rgb(var(--v-theme-black));
        }
    }

    &.watch-shell-container--mini {
        right: 20px;
        bottom: 20px;
        width: 384px;
        height: auto !important;
        border-radius: 12px;
        border-bottom: none !important;
        background: rgb(var(--v-theme-background-lighten-1)) !important;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.08);
        z-index: 40;
        touch-action: none;
        view-transition-name: watch-mini-player;

        @include tablet-vertical {
            right: 14px;
            bottom: 14px;
            width: 320px;
        }
        @include smartphone-horizontal {
            right: 12px;
            bottom: 12px;
            width: 288px;
        }
        @include smartphone-vertical {
            left: 0;
            right: 0;
            bottom: calc(56px + env(safe-area-inset-bottom));
            width: 100%;
            height: 56px !important;
            border-radius: 0;
            box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.35), 0 -1px 0 rgba(255, 255, 255, 0.08);
            z-index: 9;
        }
    }

    &.watch-shell-container--hidden-for-pip {
        display: none !important;
    }
}

.watch-container {
    display: flex;
    width: calc(100% + 352px);  // パネルの幅分はみ出す
    height: 100%;
    transition: width 0.4s cubic-bezier(0.26, 0.68, 0.55, 0.99);
    @include tablet-vertical {
        flex-direction: column;
        width: 100%;
    }
    @include smartphone-horizontal {
        width: calc(100% + 310px); // パネルの幅分はみ出す
    }
    @include smartphone-vertical {
        flex-direction: column;
        width: 100%;
    }

    // コントロール表示時
    &.watch-container--control-display {
        .watch-content {
            cursor: auto !important;
        }
        .watch-navigation, .watch-header {
            opacity: 1 !important;
            visibility: visible !important;
        }
        // :deep() で子コンポーネントにも CSS が効くようにする
        // ref: https://qiita.com/buntafujikawa/items/b1703a2a4344fd326fe0
        .watch-player :deep() {
            .watch-player__button {
                opacity: 1 !important;
                visibility: visible !important;
            }
        }
    }

    // パネル表示時
    &.watch-container--panel-display {
        width: 100%;  // 画面幅に収めるように

        // パネルアイコンをハイライト
        .switch-button-panel .switch-button-icon {
            color: rgb(var(--v-theme-primary));
        }

        // タッチデバイスのみ、content-visibility: visible で明示的にパネルを描画する
        .watch-panel {
            @media (hover: none) {
                content-visibility: auto;
            }
        }
    }
    @include tablet-vertical {
        width: 100%;
        .watch-panel {
            @media (hover: none) {
                content-visibility: auto;
            }
        }
    }
    @include smartphone-vertical {
        width: 100%;
        .watch-panel {
            @media (hover: none) {
                content-visibility: auto;
            }
        }
    }

    // フルスクリーン時
    &.watch-container--fullscreen {

        // ナビゲーションを非表示
        .watch-navigation {
            display: none;
        }
        // ナビゲーションの分の余白を削除
        .watch-content {
            .watch-header {
                padding-left: 30px;
                @include tablet-vertical {
                    padding-left: 16px;
                }
                @include smartphone-horizontal {
                    padding-left: 16px;
                }
                @include smartphone-horizontal {
                    padding-left: 16px;
                }
            }
        }
    }

    .watch-content {
        display: flex;
        position: relative;
        width: 100%;
        cursor: none;
        // 映像領域の上での縦ドラッグをミニプレイヤー縮小ジェスチャーに割り当て、横方向はシークバー等に残す
        touch-action: pan-x;
        @include smartphone-vertical {
            z-index: 5;  // スマホ縦画面のみ、シークバーのつまみを少しはみ出るように配置する
        }
    }

    // ミニプレイヤー表示時はナビゲーション・ヘッダー・右パネルを非表示にし、
    // 同じ .watch-player DOM をそのまま右下カード (スマホ縦画面では下部バー) として配置する
    &.watch-container--mini {
        flex-direction: column;
        width: 100% !important;
        height: auto !important;
        transition: none;

        .watch-navigation,
        .watch-header,
        .watch-panel {
            display: none !important;
        }

        .watch-content {
            width: 100%;
            aspect-ratio: 16 / 9;
            flex-shrink: 0;
            background: #000000;
            cursor: pointer !important;
            overflow: hidden;
        }

        @include smartphone-vertical {
            flex-direction: row !important;
            align-items: center;
            height: 56px !important;

            .watch-content {
                width: 100px;
                height: 56px;
                aspect-ratio: 16 / 9;
                z-index: auto;
            }
        }
        @include smartphone-vertical-short {
            .watch-content {
                width: 88px;
                height: 56px;
            }
        }
    }
}

</style>
