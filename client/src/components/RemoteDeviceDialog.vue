<template>
    <v-menu v-model="isOpen"
        :target="menuAnchorTarget" :location="isSmartphoneVertical ? 'bottom center' : 'bottom end'"
        :content-class="isSmartphoneVertical ? 'remote-device-menu-overlay--mobile-sheet' : undefined"
        :close-on-content-click="false"
        :persistent="isPinned" no-click-animation
        :offset="isSmartphoneVertical ? 0 : 8" transition="fade-transition">
        <v-list class="remote-device-menu" density="compact" elevation="8" bg-color="background-lighten-1">
            <div class="remote-device-menu__header">
                <span class="remote-device-menu__title">テレビで再生</span>
                <div class="remote-device-menu__header-actions">
                    <v-btn icon size="small" variant="text" :color="isPinned ? 'primary' : undefined"
                        :aria-label="isPinned ? 'テレビ操作メニューの固定を解除' : 'テレビ操作メニューを固定'" @click="togglePinned">
                        <Icon :icon="isPinned ? 'fluent:pin-20-filled' : 'fluent:pin-20-regular'" width="20px" />
                    </v-btn>
                    <v-btn icon size="small" variant="text" aria-label="テレビ一覧を更新" :loading="isLoading" @click="refreshDevices()">
                        <Icon icon="fluent:arrow-clockwise-20-regular" width="21px" />
                    </v-btn>
                </div>
            </div>

            <v-progress-linear v-if="isLoading" color="primary" indeterminate />
            <template v-else-if="devices.length > 0">
                <v-list-item v-for="device in devices" :key="device.device_id"
                    class="remote-device-menu__device-item" rounded="lg"
                    :active="device.device_id === selectedDeviceId"
                    color="primary" :disabled="isHandoffInProgress" @click="selectDevice(device)">
                    <template #prepend>
                        <Icon icon="fluent:tv-20-regular" width="23px" class="mr-3" />
                    </template>
                    <v-list-item-title>{{ device.device_name }}</v-list-item-title>
                    <v-list-item-subtitle>オンライン</v-list-item-subtitle>
                    <template #append>
                        <!-- テレビへの移し替え (ハンドオフ) が進行中のときは、二度押しと迷いを防ぐため経過を出す -->
                        <Icon v-if="device.device_id === selectedDeviceId" icon="fluent:checkmark-20-filled" width="21px" />
                        <Icon v-else-if="isHandoffInProgress && device.device_id === handoffInProgressDeviceId"
                            icon="line-md:loading-twotone-loop" width="19px" />
                    </template>
                </v-list-item>
            </template>
            <!-- 取得の失敗と「1台もない」を区別する。失敗のまま0件と同じ文言にすると、テレビが壊れたと誤解される -->
            <template v-else-if="isDeviceListUnavailable">
                <v-list-item lines="two" rounded="lg">
                    <template #prepend>
                        <Icon icon="fluent:cloud-off-20-regular" width="23px" class="mr-3" />
                    </template>
                    <v-list-item-title>テレビ一覧を更新できませんでした</v-list-item-title>
                    <v-list-item-subtitle>通信状況を確認してから、右上の更新ボタンでもう一度お試しください</v-list-item-subtitle>
                </v-list-item>
            </template>
            <v-list-item v-else lines="two" rounded="lg">
                <template #prepend>
                    <Icon icon="fluent:tv-off-20-regular" width="23px" class="mr-3" />
                </template>
                <v-list-item-title>オンラインのテレビがありません</v-list-item-title>
                <v-list-item-subtitle>Komorebi を起動してペアリングしてください</v-list-item-subtitle>
            </v-list-item>

            <template v-if="selectedDevice !== null">
                <v-divider class="remote-device-menu__divider" />
                <div v-if="canExplicitHandoff" class="remote-device-menu__handoff-banner">
                    <v-btn
                        block
                        size="small"
                        variant="tonal"
                        color="primary"
                        :loading="isHandoffInProgress"
                        :disabled="isHandoffInProgress"
                        @click="handoffToSelectedDevice"
                    >
                        <Icon icon="material-symbols:cast-rounded" width="18px" class="mr-2" />
                        再生中の番組を {{ selectedDevice.device_name }} へ送る
                    </v-btn>
                </div>
                <div class="remote-device-menu__playback-stage">
                    <div class="remote-device-menu__now-playing">
                        <button class="remote-device-menu__artwork" type="button" aria-label="N〇K除外モードを操作"
                            :disabled="temporaryNHKHideFeedback === 'Waiting'" @click="onArtworkClick">
                            <img v-if="resolvedArtworkUrl && selectedPlaybackState.content_type !== 'Input' && !hasArtworkError"
                                :src="resolvedArtworkUrl" alt="" @error="hasArtworkError = true" />
                            <Icon v-else-if="selectedPlaybackState.content_type === 'Input'"
                                icon="fluent:arrow-enter-20-regular" width="22px"
                                class="remote-device-menu__artwork-placeholder remote-device-menu__artwork-placeholder--input" />
                            <Icon v-else-if="selectedPlaybackState.content_type === 'JellyfinAudio'"
                                icon="fluent:music-note-2-20-regular" width="22px"
                                class="remote-device-menu__artwork-placeholder" />
                            <Icon v-else icon="fluent:tv-20-regular" width="22px" class="remote-device-menu__artwork-placeholder" />
                        </button>
                        <div class="remote-device-menu__media-info"
                            :class="{'remote-device-menu__media-info--link': currentSeriesId !== null}"
                            :role="currentSeriesId !== null ? 'button' : undefined"
                            :tabindex="currentSeriesId !== null ? 0 : undefined"
                            @click="onMediaInfoClick"
                            @keydown.enter.prevent="onMediaInfoClick"
                            @keydown.space.prevent="onMediaInfoClick">
                            <div class="remote-device-menu__section-title">
                                {{ nowPlayingSectionLabel }}
                            </div>
                            <div v-if="nowPlayingTitle" class="remote-device-menu__media-title">
                                {{ nowPlayingTitle }}
                            </div>
                            <div v-if="nowPlayingSubtitle" class="remote-device-menu__media-subtitle">
                                {{ nowPlayingSubtitle }}
                            </div>
                        </div>
                    </div>
                    <div class="remote-device-menu__nhk-exclusion-feedback" :class="{'remote-device-menu__nhk-exclusion-feedback--filled': temporaryNHKHideFeedback !== 'Idle'}" aria-live="polite">
                        <template v-if="temporaryNHKHideFeedback !== 'Idle'">
                            <span>{{ temporaryNHKHideFeedbackMessage }}</span>
                            <v-btn v-if="temporaryNHKHideCanRetry" size="x-small" variant="text" color="primary"
                                @click="retryTemporaryNHKHide">
                                {{ temporaryNHKHideFeedback === 'Unsupported' ? '状態を更新' : '再試行' }}
                            </v-btn>
                        </template>
                    </div>
                    <template v-if="isMediaPlaybackActive">
                        <div v-if="isSeekBarAvailable" class="remote-device-menu__seek-bar" :style="{'--remote-cm-track': cmTrackGradient}">
                            <v-slider :model-value="seekBarPositionSeconds" :min="0" :max="totalDurationSeconds" :step="1"
                                color="primary" hide-details density="compact" aria-label="再生位置"
                                @start="onSeekBarScrubStart" @update:model-value="onSeekBarScrubUpdate" @end="onSeekBarScrubEnd" />
                            <div class="remote-device-menu__seek-bar-times">
                                <span>{{ formatPlaybackTime(seekBarPositionSeconds) }}</span>
                                <span>{{ selectedPlaybackState.is_chase_playback === true ? '録画中' : formatPlaybackTime(totalDurationSeconds) }}</span>
                            </div>
                        </div>
                        <div class="remote-device-menu__controls">
                            <v-btn v-if="isTrackSkipMode" icon size="small" variant="text"
                                :disabled="selectedPlaybackState.has_previous === false"
                                aria-label="前の曲へ" @click="sendControl({type: 'PreviousTrack'})">
                                <Icon icon="fluent:previous-20-filled" width="20px" />
                            </v-btn>
                            <v-btn v-else icon size="small" variant="text" :disabled="canSeek === false || hasChapters === false"
                                aria-label="前のチャプターへ" @click="sendControl({type: 'SkipChapter', direction: 'Previous'})">
                                <Icon icon="fluent:previous-20-filled" width="20px" />
                            </v-btn>
                            <v-btn icon size="small" variant="text" :disabled="canSeek === false" aria-label="10秒戻る"
                                @click="sendControl({type: 'SeekRelative', delta_seconds: -10})">
                                <Icon icon="fluent:arrow-counterclockwise-20-regular" width="22px" />
                            </v-btn>
                            <v-btn icon size="small" variant="text" :aria-label="selectedPlaybackState.is_playing ? '一時停止' : '再生'"
                                @click="sendControl({type: selectedPlaybackState.is_playing ? 'Pause' : 'Play'})">
                                <Icon :icon="selectedPlaybackState.is_playing ? 'fluent:pause-20-filled' : 'fluent:play-20-filled'" width="24px" />
                            </v-btn>
                            <v-btn icon size="small" variant="text" :disabled="canSeek === false" aria-label="10秒進む"
                                @click="sendControl({type: 'SeekRelative', delta_seconds: 10})">
                                <Icon icon="fluent:arrow-clockwise-20-regular" width="22px" />
                            </v-btn>
                            <v-btn v-if="isTrackSkipMode" icon size="small" variant="text"
                                :disabled="selectedPlaybackState.has_next === false"
                                aria-label="次の曲へ" @click="sendControl({type: 'NextTrack'})">
                                <Icon icon="fluent:next-20-filled" width="20px" />
                            </v-btn>
                            <v-btn v-else icon size="small" variant="text" :disabled="canSeek === false || hasChapters === false"
                                aria-label="次のチャプターへ" @click="sendControl({type: 'SkipChapter', direction: 'Next'})">
                                <Icon icon="fluent:next-20-filled" width="20px" />
                            </v-btn>
                            <v-btn icon size="small" variant="text" aria-label="停止" @click="sendControl({type: 'Stop'})">
                                <Icon icon="fluent:stop-20-filled" width="22px" />
                            </v-btn>
                        </div>
                        <div v-if="isVideoPlaybackActive" class="remote-device-menu__playback-options">
                            <v-btn size="x-small" variant="tonal" class="remote-device-menu__option-btn"
                                :aria-label="`音声切替 (${audioModeLabel})`"
                                @click="sendControl({type: 'CycleAudioTrack'})">
                                <Icon icon="fluent:person-voice-20-regular" width="15px" class="mr-1" />
                                {{ audioModeLabel }}
                            </v-btn>
                            <v-btn size="x-small"
                                :variant="isSubtitleEnabled ? 'tonal' : 'outlined'"
                                :color="isSubtitleEnabled ? 'primary' : undefined"
                                class="remote-device-menu__option-btn"
                                :aria-pressed="isSubtitleEnabled"
                                aria-label="字幕を切り替え"
                                @click="sendControl({type: 'ToggleSubtitle'})">
                                <Icon icon="fluent:subtitles-20-regular" width="15px" class="mr-1" />
                                字幕
                            </v-btn>
                            <v-btn v-if="subtitleLanguages.length >= 2 && isSubtitleEnabled"
                                size="x-small" variant="outlined" class="remote-device-menu__option-btn"
                                aria-label="字幕言語を切り替え"
                                @click="sendControl({type: 'CycleSubtitleLanguage'})">
                                {{ currentSubtitleLanguageLabel }}
                            </v-btn>
                            <v-menu v-if="canChangeSpeed" location="bottom center" :close-on-content-click="true">
                                <template #activator="{ props: menuProps }">
                                    <v-btn v-bind="menuProps" size="x-small"
                                        :variant="currentPlaybackRate !== 1 ? 'tonal' : 'outlined'"
                                        :color="currentPlaybackRate !== 1 ? 'primary' : undefined"
                                        class="remote-device-menu__option-btn"
                                        aria-label="再生速度を変更">
                                        <Icon icon="fluent:top-speed-20-regular" width="15px" class="mr-1" />
                                        {{ currentPlaybackRate }}x
                                    </v-btn>
                                </template>
                                <v-list density="compact" bg-color="background-lighten-2" class="remote-device-menu__speed-list">
                                    <v-list-item v-for="speed in PLAYBACK_SPEED_OPTIONS" :key="speed"
                                        :active="currentPlaybackRate === speed" color="primary"
                                        @click="sendControl({type: 'SetPlaybackSpeed', speed})">
                                        <v-list-item-title>{{ speed }}x</v-list-item-title>
                                    </v-list-item>
                                </v-list>
                            </v-menu>
                            <v-btn v-if="canToggleLCrop" size="x-small"
                                :variant="isLCropEnabled ? 'tonal' : 'outlined'"
                                :color="isLCropEnabled ? 'primary' : undefined"
                                class="remote-device-menu__option-btn"
                                :aria-pressed="isLCropEnabled"
                                aria-label="L字クロップを切り替え"
                                @click="sendControl({type: 'ToggleLCrop'})">
                                <Icon icon="fluent:crop-20-regular" width="15px" class="mr-1" />
                                L字
                            </v-btn>
                            <v-btn v-if="canToggleComment" size="x-small"
                                :variant="isCommentEnabled ? 'tonal' : 'outlined'"
                                :color="isCommentEnabled ? 'primary' : undefined"
                                class="remote-device-menu__option-btn"
                                :aria-pressed="isCommentEnabled"
                                aria-label="実況コメントを切り替え"
                                @click="sendControl({type: 'ToggleComment'})">
                                <Icon icon="fluent:chat-20-regular" width="15px" class="mr-1" />
                                実況
                            </v-btn>
                            <v-btn v-if="canTakeCapture" size="x-small"
                                variant="outlined"
                                class="remote-device-menu__option-btn"
                                aria-label="画面をキャプチャ"
                                @click="sendControl({type: 'TakeCapture'})">
                                <Icon icon="fluent:camera-20-regular" width="15px" class="mr-1" />
                                キャプチャ
                            </v-btn>
                            <v-btn v-if="canToggleScreenOff" size="x-small"
                                :variant="isScreenOff ? 'tonal' : 'outlined'"
                                :color="isScreenOff ? 'primary' : undefined"
                                class="remote-device-menu__option-btn"
                                :aria-pressed="isScreenOff"
                                aria-label="画面オフを切り替え"
                                @click="sendControl({type: 'ToggleScreenOff'})">
                                <Icon icon="fluent:weather-moon-20-regular" width="15px" class="mr-1" />
                                画面オフ
                            </v-btn>
                            <v-menu v-if="canSetSleepTimer" location="bottom center" :close-on-content-click="true">
                                <template #activator="{ props: menuProps }">
                                    <v-btn v-bind="menuProps" size="x-small"
                                        :variant="isSleepTimerActive ? 'tonal' : 'outlined'"
                                        :color="isSleepTimerActive ? 'primary' : undefined"
                                        class="remote-device-menu__option-btn"
                                        aria-label="スリープタイマーを設定">
                                        <Icon icon="fluent:timer-20-regular" width="15px" class="mr-1" />
                                        {{ sleepTimerButtonLabel }}
                                    </v-btn>
                                </template>
                                <v-list density="compact" bg-color="background-lighten-2" class="remote-device-menu__speed-list">
                                    <v-list-item v-for="preset in SLEEP_TIMER_PRESETS" :key="preset.key"
                                        :active="isSleepTimerPresetActive(preset)" color="primary"
                                        @click="selectSleepTimer(preset)">
                                        <v-list-item-title>{{ preset.label }}</v-list-item-title>
                                    </v-list-item>
                                </v-list>
                            </v-menu>
                        </div>
                        <div v-if="selectedPlaybackState.content_type === 'JellyfinAudio'" class="remote-device-menu__playback-options">
                            <v-btn size="x-small"
                                :variant="isKaraokeEnabled ? 'tonal' : 'outlined'"
                                :color="isKaraokeEnabled ? 'primary' : undefined"
                                class="remote-device-menu__option-btn"
                                :aria-pressed="isKaraokeEnabled"
                                aria-label="カラオケモードを切り替え"
                                @click="sendControl({type: 'ToggleKaraoke'})">
                                <Icon icon="fluent:mic-20-regular" width="15px" class="mr-1" />
                                カラオケ
                            </v-btn>
                            <v-btn v-if="canToggleScreenOff" size="x-small"
                                :variant="isScreenOff ? 'tonal' : 'outlined'"
                                :color="isScreenOff ? 'primary' : undefined"
                                class="remote-device-menu__option-btn"
                                :aria-pressed="isScreenOff"
                                aria-label="画面オフを切り替え"
                                @click="sendControl({type: 'ToggleScreenOff'})">
                                <Icon icon="fluent:weather-moon-20-regular" width="15px" class="mr-1" />
                                画面オフ
                            </v-btn>
                            <v-menu v-if="canSetSleepTimer" location="bottom center" :close-on-content-click="true">
                                <template #activator="{ props: menuProps }">
                                    <v-btn v-bind="menuProps" size="x-small"
                                        :variant="isSleepTimerActive ? 'tonal' : 'outlined'"
                                        :color="isSleepTimerActive ? 'primary' : undefined"
                                        class="remote-device-menu__option-btn"
                                        aria-label="スリープタイマーを設定">
                                        <Icon icon="fluent:timer-20-regular" width="15px" class="mr-1" />
                                        {{ sleepTimerButtonLabel }}
                                    </v-btn>
                                </template>
                                <v-list density="compact" bg-color="background-lighten-2" class="remote-device-menu__speed-list">
                                    <v-list-item v-for="preset in SLEEP_TIMER_PRESETS" :key="preset.key"
                                        :active="isSleepTimerPresetActive(preset)" color="primary"
                                        @click="selectSleepTimer(preset)">
                                        <v-list-item-title>{{ preset.label }}</v-list-item-title>
                                    </v-list-item>
                                </v-list>
                            </v-menu>
                        </div>
                        <div v-if="isDataBroadcastingSectionVisible" class="remote-device-menu__data-broadcast">
                            <div class="remote-device-menu__data-broadcast-bar">
                                <button type="button" class="remote-device-menu__data-broadcast-toggle"
                                    :aria-expanded="isDataBroadcastingExpanded"
                                    @click="isDataBroadcastingExpanded = !isDataBroadcastingExpanded">
                                    <span class="remote-device-menu__data-broadcast-toggle-left">
                                        <span>データ放送</span>
                                        <span v-if="isDataBroadcastingActive" class="remote-device-menu__data-broadcast-badge">
                                            表示中
                                        </span>
                                    </span>
                                    <Icon icon="fluent:chevron-down-20-regular" width="16px"
                                        class="remote-device-menu__data-broadcast-chevron"
                                        :class="{'remote-device-menu__data-broadcast-chevron--expanded': isDataBroadcastingExpanded}" />
                                </button>
                                <v-btn size="small" :variant="isDataBroadcastingActive ? 'flat' : 'tonal'" color="primary"
                                    class="remote-device-menu__data-broadcast-d-btn"
                                    :disabled="isDataBroadcastingAvailable === false"
                                    aria-label="dボタン"
                                    @click="sendControl({type: 'DataBroadcastKey', key: 'data'})">
                                    d
                                </v-btn>
                            </div>
                            <v-expand-transition>
                                <div v-show="isDataBroadcastingExpanded" class="remote-device-menu__data-broadcast-panel">
                                    <div class="remote-device-menu__color-keys">
                                        <v-btn v-for="colorKey in DATA_BROADCAST_COLOR_KEYS" :key="colorKey.key"
                                            size="x-small" variant="tonal"
                                            class="remote-device-menu__color-key"
                                            :class="`remote-device-menu__color-key--${colorKey.key}`"
                                            :disabled="isDataBroadcastingAvailable === false"
                                            :aria-label="`${colorKey.label}ボタン`"
                                            @click="sendControl({type: 'DataBroadcastKey', key: colorKey.key})">
                                            {{ colorKey.label }}
                                        </v-btn>
                                    </div>
                                    <div class="remote-device-menu__dpad-row">
                                        <div class="remote-device-menu__dpad" tabindex="0" aria-label="データ放送の方向キー"
                                            @keydown="onDataBroadcastKeydown">
                                            <span class="remote-device-menu__dpad-spacer" />
                                            <v-btn icon size="x-small" variant="tonal" aria-label="上"
                                                :disabled="isDataBroadcastingAvailable === false"
                                                @click="sendControl({type: 'DataBroadcastKey', key: 'up'})">
                                                <Icon icon="fluent:chevron-up-20-filled" width="18px" />
                                            </v-btn>
                                            <span class="remote-device-menu__dpad-spacer" />
                                            <v-btn icon size="x-small" variant="tonal" aria-label="左"
                                                :disabled="isDataBroadcastingAvailable === false"
                                                @click="sendControl({type: 'DataBroadcastKey', key: 'left'})">
                                                <Icon icon="fluent:chevron-left-20-filled" width="18px" />
                                            </v-btn>
                                            <v-btn size="x-small" variant="tonal" color="primary"
                                                class="remote-device-menu__dpad-enter" aria-label="決定"
                                                :disabled="isDataBroadcastingAvailable === false"
                                                @click="sendControl({type: 'DataBroadcastKey', key: 'enter'})">
                                                決定
                                            </v-btn>
                                            <v-btn icon size="x-small" variant="tonal" aria-label="右"
                                                :disabled="isDataBroadcastingAvailable === false"
                                                @click="sendControl({type: 'DataBroadcastKey', key: 'right'})">
                                                <Icon icon="fluent:chevron-right-20-filled" width="18px" />
                                            </v-btn>
                                            <span class="remote-device-menu__dpad-spacer" />
                                            <v-btn icon size="x-small" variant="tonal" aria-label="下"
                                                :disabled="isDataBroadcastingAvailable === false"
                                                @click="sendControl({type: 'DataBroadcastKey', key: 'down'})">
                                                <Icon icon="fluent:chevron-down-20-filled" width="18px" />
                                            </v-btn>
                                            <span class="remote-device-menu__dpad-spacer" />
                                        </div>
                                        <v-btn size="small" variant="outlined" class="remote-device-menu__dpad-back"
                                            aria-label="戻る"
                                            :disabled="isDataBroadcastingAvailable === false"
                                            @click="sendControl({type: 'DataBroadcastKey', key: 'back'})">
                                            <Icon icon="fluent:arrow-reply-20-regular" width="16px" class="mr-1" />
                                            戻る
                                        </v-btn>
                                    </div>
                                    <div v-if="isDataBroadcastingAvailable === false" class="remote-device-menu__hint">
                                        この番組ではデータ放送を利用できません。
                                    </div>
                                </div>
                            </v-expand-transition>
                        </div>
                        <div v-if="isCMSkipSectionVisible" class="remote-device-menu__cm-skip" :class="{'remote-device-menu__cm-skip--disabled': cmSkipMode === null}">
                            <div class="remote-device-menu__cm-skip-bar">
                                <button type="button" class="remote-device-menu__cm-skip-toggle"
                                    :disabled="cmSkipMode === null"
                                    :aria-expanded="cmSkipMode !== null && isCMSkipExpanded"
                                    @click="toggleCMSkipExpanded">
                                    <span class="remote-device-menu__cm-skip-toggle-left">
                                        <span>CM スキップ</span>
                                        <span v-if="cmSkipModeLabel" class="remote-device-menu__cm-skip-badge">
                                            {{ cmSkipModeLabel }}
                                        </span>
                                    </span>
                                    <Icon icon="fluent:chevron-down-20-regular" width="16px"
                                        class="remote-device-menu__cm-skip-chevron"
                                        :class="{'remote-device-menu__cm-skip-chevron--expanded': cmSkipMode !== null && isCMSkipExpanded}" />
                                </button>
                                <v-btn size="small" variant="tonal" color="primary" class="remote-device-menu__cm-skip-action"
                                    :disabled="cmSkipMode === null || currentCMSection === null"
                                    @click="sendControl({type: 'SkipCM'})">
                                    本編へ
                                </v-btn>
                            </div>
                            <v-expand-transition>
                                <div v-show="cmSkipMode !== null && isCMSkipExpanded" class="remote-device-menu__cm-skip-panel">
                                    <v-btn-toggle :model-value="cmSkipMode" density="compact" variant="outlined" divided
                                        color="primary" mandatory class="remote-device-menu__cm-skip-modes"
                                        @update:model-value="onCMSkipModeSelect">
                                        <v-btn v-for="item in CM_SKIP_MODE_LABELS" :key="item.mode" :value="item.mode" size="small">
                                            {{ item.label }}
                                        </v-btn>
                                    </v-btn-toggle>
                                    <div v-if="hasChapters === false" class="remote-device-menu__hint">
                                        この録画には CM 区間の判定結果がありません。
                                    </div>
                                </div>
                            </v-expand-transition>
                        </div>
                    </template>
                </div>
            </template>

            <template v-if="selectedDevice !== null">
                <v-divider class="remote-device-menu__divider" />
                <div class="remote-device-menu__volume">
                    <template v-if="isDirectVolumeMode">
                        <div class="remote-device-menu__volume-row">
                            <span class="remote-device-menu__volume-label">音量</span>
                            <span class="remote-device-menu__volume-percent">
                                {{ selectedPlaybackState.is_muted === true ? 'ミュート' : `${displayVolumeLevel}%` }}
                            </span>
                        </div>
                        <div class="remote-device-menu__volume-slider-row">
                            <v-btn icon size="small" density="comfortable" variant="text"
                                class="remote-device-menu__volume-mute"
                                :color="selectedPlaybackState.is_muted === true ? 'primary' : undefined"
                                :disabled="selectedPlaybackState.can_adjust_volume === false"
                                :aria-label="selectedPlaybackState.is_muted === true ? 'ミュートを解除する' : 'ミュートを切り替える'"
                                @click="sendControl({type: 'VolumeMute'})">
                                <Icon :icon="selectedPlaybackState.is_muted === true || displayVolumeLevel === 0 ? 'fluent:speaker-mute-20-filled' : 'fluent:speaker-2-20-filled'" width="19px" />
                            </v-btn>
                            <v-slider :model-value="displayVolumeLevel" :min="0" :max="100" :step="1"
                                color="primary" hide-details density="compact"
                                class="remote-device-menu__volume-slider"
                                :disabled="selectedPlaybackState.can_adjust_volume === false"
                                aria-label="音量"
                                @start="onVolumeScrubStart"
                                @update:model-value="onVolumeScrubUpdate"
                                @end="onVolumeScrubEnd" />
                        </div>
                    </template>
                    <div v-else class="remote-device-menu__volume-row">
                        <span class="remote-device-menu__volume-label">音量</span>
                        <div class="remote-device-menu__volume-groups">
                            <v-btn icon size="small" density="comfortable" variant="text"
                                class="remote-device-menu__volume-mute"
                                :color="selectedPlaybackState.is_muted === true ? 'primary' : undefined"
                                :disabled="selectedPlaybackState.can_adjust_volume === false" aria-label="ミュートを切り替える"
                                @click="sendControl({type: 'VolumeMute'})">
                                <Icon icon="fluent:speaker-mute-20-filled" width="19px" />
                            </v-btn>
                            <div class="remote-device-menu__volume-stepper">
                                <v-btn icon size="small" density="comfortable" variant="text"
                                    :disabled="selectedPlaybackState.can_adjust_volume === false" aria-label="音量を下げる"
                                    @click="sendControl({type: 'VolumeDown'})">
                                    <Icon icon="fluent:subtract-20-filled" width="17px" />
                                </v-btn>
                                <span class="remote-device-menu__volume-divider" aria-hidden="true" />
                                <v-btn icon size="small" density="comfortable" variant="text"
                                    :disabled="selectedPlaybackState.can_adjust_volume === false" aria-label="音量を上げる"
                                    @click="sendControl({type: 'VolumeUp'})">
                                    <Icon icon="fluent:add-20-filled" width="17px" />
                                </v-btn>
                            </div>
                        </div>
                    </div>
                    <div v-if="selectedPlaybackState.can_adjust_volume === false" class="remote-device-menu__volume-unavailable">
                        テレビが固定音量として報告しています。テレビまたはオーディオ機器側で音量を操作してください。
                    </div>
                </div>

                <template v-if="canSelectSource">
                    <v-divider class="remote-device-menu__divider" />
                    <div class="remote-device-menu__sources">
                        <button type="button" class="remote-device-menu__sources-toggle"
                            :aria-expanded="isInputSourcesExpanded"
                            @click="isInputSourcesExpanded = !isInputSourcesExpanded">
                            <span class="remote-device-menu__sources-toggle-left">
                                <Icon icon="fluent:arrow-swap-20-regular" width="18px" />
                                <span>入力切替</span>
                            </span>
                            <span class="remote-device-menu__sources-toggle-right">
                                <Icon v-if="sourcePending" icon="line-md:loading-twotone-loop" width="16px"
                                    class="remote-device-menu__sources-spinner" />
                                <span v-else-if="selectedInputSource !== null" class="remote-device-menu__sources-current">
                                    {{ selectedInputSource.label }}
                                </span>
                                <Icon icon="fluent:chevron-down-20-regular" width="18px"
                                    class="remote-device-menu__sources-chevron"
                                    :class="{'remote-device-menu__sources-chevron--expanded': isInputSourcesExpanded}" />
                            </span>
                        </button>
                        <v-expand-transition>
                            <div v-show="isInputSourcesExpanded" class="remote-device-menu__sources-panel">
                                <div class="remote-device-menu__sources-grid">
                                    <template v-for="source in inputSources" :key="source.id">
                                        <button type="button" class="remote-device-menu__source-tile"
                                            :class="{
                                                'remote-device-menu__source-tile--selected': source.selected,
                                                'remote-device-menu__source-tile--connected': source.connection_state === 'Connected',
                                                'remote-device-menu__source-tile--disconnected': source.connection_state === 'Disconnected',
                                                'remote-device-menu__source-tile--full-row': isKomorebiFullRowSource(source),
                                            }"
                                            :disabled="!source.selectable || sourcePending"
                                            :aria-pressed="source.selected"
                                            @click="selectSource(source.id)">
                                            <template v-if="isKomorebiFullRowSource(source)">
                                                <span class="remote-device-menu__source-tile-inline-left">
                                                    <Icon icon="fluent:tv-20-regular" width="16px" class="remote-device-menu__source-tile-app-icon" />
                                                    <span class="remote-device-menu__source-tile-label">{{ source.label }}</span>
                                                </span>
                                                <span class="remote-device-menu__source-tile-inline-right">
                                                    <span class="remote-device-menu__source-tile-state">{{ sourceStateLabel(source) }}</span>
                                                    <Icon v-if="source.selected" icon="fluent:checkmark-16-filled" width="14px"
                                                        class="remote-device-menu__source-tile-check" />
                                                    <span v-else class="remote-device-menu__source-tile-dot" aria-hidden="true" />
                                                </span>
                                            </template>
                                            <template v-else>
                                                <div class="remote-device-menu__source-tile-header">
                                                    <span class="remote-device-menu__source-tile-label-wrap">
                                                        <Icon v-if="isKomorebiSelfSource(source)" icon="fluent:tv-20-regular" width="15px"
                                                            class="remote-device-menu__source-tile-app-icon" />
                                                        <span class="remote-device-menu__source-tile-label">{{ source.label }}</span>
                                                    </span>
                                                    <Icon v-if="source.selected" icon="fluent:checkmark-16-filled" width="14px"
                                                        class="remote-device-menu__source-tile-check" />
                                                    <span v-else class="remote-device-menu__source-tile-dot" aria-hidden="true" />
                                                </div>
                                                <div class="remote-device-menu__source-tile-state">
                                                    {{ sourceStateLabel(source) }}
                                                </div>
                                            </template>
                                        </button>
                                        <div v-if="selectedPlaybackState.input_signal?.source_id === source.id"
                                            class="remote-device-menu__source-signal">
                                            {{ source.label }}: {{ selectedPlaybackState.input_signal.status }}{{ selectedPlaybackState.input_signal.reason ? ` (${selectedPlaybackState.input_signal.reason})` : '' }}
                                        </div>
                                        <div v-if="source.channels.length > 0" class="remote-device-menu__source-channels">
                                            <button v-for="channel in source.channels" :key="channel.id" type="button"
                                                class="remote-device-menu__source-channel-chip"
                                                :disabled="sourcePending"
                                                @click="selectSource(channel.id)">
                                                {{ channel.label }}
                                            </button>
                                        </div>
                                    </template>
                                </div>
                            </div>
                        </v-expand-transition>
                        <div v-if="sourceFeedback" class="remote-device-menu__source-feedback"
                            :class="{'remote-device-menu__source-feedback--error': sourceFeedbackIsError}"
                            aria-live="polite">
                            {{ sourceFeedback }}
                        </div>
                    </div>
                </template>
            </template>

            <template v-if="selectedDeviceId !== null">
                <v-divider class="remote-device-menu__divider" />
                <v-list-item class="remote-device-menu__disconnect" rounded="lg" title="接続を解除" @click="disconnect">
                    <template #prepend>
                        <Icon icon="fluent:link-dismiss-20-regular" width="22px" class="mr-3" />
                    </template>
                </v-list-item>
            </template>
        </v-list>
    </v-menu>

    <!-- Cast 接続中かつブラウザ側でローカル再生していないときに表示する YouTube スタイルの Cast ミニカード -->
    <div
        v-if="showCastMiniPlayer"
        class="cast-mini-player"
        :class="{
            'cast-mini-player--menu-open': isOpen,
            'cast-mini-player--dragging': isCastDragging,
            'cast-mini-player--settling': isCastSettling,
        }"
        :style="castMiniGestureStyle"
        @pointerdown="onCastMiniPointerDown"
        @pointermove="onCastMiniPointerMove"
        @pointerup="onCastMiniPointerEnd"
        @pointercancel="onCastMiniPointerCancel"
        @click.capture="onCastMiniClickCapture"
    >
        <div v-if="isSeekBarAvailable" class="cast-mini-player__mobile-progress" aria-hidden="true">
            <div class="cast-mini-player__progress-fill" :style="{ width: `${castProgressPercent}%` }"></div>
        </div>

        <div class="cast-mini-player__header">
            <div class="cast-mini-player__device" @click="toggleRemoteMenu">
                <Icon icon="material-symbols:cast-connected-rounded" width="16px" class="cast-mini-player__cast-icon" />
                <span class="cast-mini-player__device-name">{{ selectedDeviceName ?? 'テレビ' }}</span>
                <span class="cast-mini-player__status-badge">{{ castMiniStatusLabel }}</span>
            </div>
            <div class="cast-mini-player__header-actions">
                <button
                    type="button"
                    class="cast-mini-player__icon-btn"
                    :class="{ 'cast-mini-player__icon-btn--active': isOpen }"
                    aria-label="テレビのリモコンを開く"
                    :title="isOpen ? 'リモコンを閉じる' : 'リモコンを開く'"
                    @click.stop="toggleRemoteMenu"
                >
                    <Icon icon="material-symbols:remote-gen" width="18px" />
                </button>
                <button
                    type="button"
                    class="cast-mini-player__icon-btn"
                    aria-label="テレビとの接続を解除"
                    title="接続を解除"
                    @click.stop="disconnect"
                >
                    <Icon icon="fluent:dismiss-20-filled" width="17px" />
                </button>
            </div>
        </div>

        <div class="cast-mini-player__body" @click="toggleRemoteMenu">
            <div class="cast-mini-player__artwork">
                <img v-if="resolvedArtworkUrl && selectedPlaybackState.content_type !== 'Input' && !hasArtworkError"
                    :src="resolvedArtworkUrl" alt="" @error="hasArtworkError = true" />
                <Icon v-else-if="selectedPlaybackState.content_type === 'Input'"
                    icon="fluent:arrow-enter-20-regular" width="20px" class="cast-mini-player__artwork-icon cast-mini-player__artwork-icon--primary" />
                <Icon v-else-if="selectedPlaybackState.content_type === 'JellyfinAudio'"
                    icon="fluent:music-note-2-20-regular" width="20px" class="cast-mini-player__artwork-icon" />
                <Icon v-else icon="material-symbols:cast-connected-rounded" width="20px" class="cast-mini-player__artwork-icon cast-mini-player__artwork-icon--primary" />
            </div>

            <div class="cast-mini-player__meta">
                <div class="cast-mini-player__title">{{ castMiniTitle }}</div>
                <div class="cast-mini-player__subtitle">{{ castMiniSubtitle }}</div>
            </div>

            <div class="cast-mini-player__controls" @click.stop>
                <button
                    v-if="isMediaPlaybackActive && isTrackSkipMode"
                    type="button"
                    class="cast-mini-player__ctrl-btn cast-mini-player__ctrl-btn--desktop-only"
                    :disabled="selectedPlaybackState.has_previous === false"
                    aria-label="テレビで前の曲へ"
                    @click="sendControl({type: 'PreviousTrack'})"
                >
                    <Icon icon="fluent:previous-20-filled" width="17px" />
                </button>
                <button
                    v-else-if="isMediaPlaybackActive && canSeek"
                    type="button"
                    class="cast-mini-player__ctrl-btn cast-mini-player__ctrl-btn--desktop-only"
                    aria-label="テレビを10秒戻す"
                    @click="sendControl({type: 'SeekRelative', delta_seconds: -10})"
                >
                    <Icon icon="fluent:skip-back-10-20-regular" width="18px" />
                </button>
                <button
                    v-if="isMediaPlaybackActive"
                    type="button"
                    class="cast-mini-player__ctrl-btn cast-mini-player__ctrl-btn--primary"
                    :aria-label="selectedPlaybackState.is_playing ? 'テレビを一時停止' : 'テレビの再生を再開'"
                    @click="sendControl({type: selectedPlaybackState.is_playing ? 'Pause' : 'Play'})"
                >
                    <Icon :icon="selectedPlaybackState.is_playing ? 'fluent:pause-20-filled' : 'fluent:play-20-filled'" width="20px" />
                </button>
                <button
                    v-if="isMediaPlaybackActive && isTrackSkipMode"
                    type="button"
                    class="cast-mini-player__ctrl-btn cast-mini-player__ctrl-btn--desktop-only"
                    :disabled="selectedPlaybackState.has_next === false"
                    aria-label="テレビで次の曲へ"
                    @click="sendControl({type: 'NextTrack'})"
                >
                    <Icon icon="fluent:next-20-filled" width="17px" />
                </button>
                <button
                    v-else-if="isMediaPlaybackActive && canSeek"
                    type="button"
                    class="cast-mini-player__ctrl-btn cast-mini-player__ctrl-btn--desktop-only"
                    aria-label="テレビを10秒進める"
                    @click="sendControl({type: 'SeekRelative', delta_seconds: 10})"
                >
                    <Icon icon="fluent:skip-forward-10-20-regular" width="18px" />
                </button>
                <button
                    type="button"
                    class="cast-mini-player__ctrl-btn cast-mini-player__ctrl-btn--mobile-only"
                    aria-label="テレビとの接続を解除"
                    @click="disconnect"
                >
                    <Icon icon="fluent:dismiss-20-filled" width="19px" />
                </button>
            </div>
        </div>

        <div v-if="isSeekBarAvailable" class="cast-mini-player__progress" aria-hidden="true">
            <div class="cast-mini-player__progress-fill" :style="{ width: `${castProgressPercent}%` }"></div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import RemoteControl, {
    KOMOREBI_SELF_SOURCE_ID,
    type IRemoteArtworkMessage,
    type IRemoteDevice,
    type IRemoteDeviceSubscription,
    type IRemoteInputSource,
    type IRemotePlaybackState,
    type RemoteCMSkipMode,
    type RemoteCommand,
    type RemoteDataBroadcastKey,
    type RemoteSleepTimerMode,
} from '@/services/RemoteControl';
import {
    remoteDeviceActivatorElement,
    remoteDeviceMenuOpenRequest,
    selectedRemoteDeviceName,
    syncRemoteDeviceActivator,
} from '@/services/RemoteControlUI';
import { handoffCurrentPlaybackToDevice } from '@/services/RemoteHandoff';
import {
    TemporaryNHKHideAcknowledgement,
    TemporaryNHKHideGesture,
    type TemporaryNHKHideFeedback,
} from '@/services/RemoteNHKExclusion';
import Series from '@/services/Series';
import usePlayerStore from '@/stores/PlayerStore';
import useSettingsStore from '@/stores/SettingsStore';
import {
    computeReleaseVelocityY,
    isSwipeIgnoredTarget,
    prefersReducedMotion,
    rubberband,
    shouldCommitVerticalSwipe,
    type SwipeSample,
} from '@/utils/VerticalSwipeGesture';

// 再生位置を補間するための更新間隔。テレビ側の State 送信は 5 秒周期なので、
// この間隔で基点からの経過時間を足し込んで進捗バーを滑らかに進める
const PLAYBACK_POSITION_INTERPOLATION_INTERVAL_MS = 500;
// シーク要求を送ってからテレビ側が新しい位置を報告するまで、楽観的に表示を保持する上限
const PENDING_SEEK_TIMEOUT_MS = 5000;
// シーク先と報告された位置がこの秒数以内なら、要求が反映されたとみなして楽観的表示をやめる。
// TS のキーフレーム単位でしか着地できないため、完全一致では待ち続けてしまう
const PENDING_SEEK_SETTLED_TOLERANCE_SECONDS = 5;
const PENDING_VOLUME_TIMEOUT_MS = 2500;
const TEMPORARY_NHK_HIDE_ACKNOWLEDGEMENT_TIMEOUT_MS = 10_000;
// アートワークは 5 連タップで N〇K 除外モードを起動するため、単押しでのシリーズ遷移は短い待機を挟んで競合を避ける
const ARTWORK_SINGLE_TAP_NAVIGATION_DELAY_MS = 320;

function inputConnectionLabel(state: string): string {
    switch (state) {
        case 'Connected': return '接続中';
        case 'Standby': return '待機中';
        case 'Disconnected': return '未接続';
        default: return '接続状態不明';
    }
}

const CM_SKIP_MODE_LABELS: {mode: RemoteCMSkipMode; label: string;}[] = [
    {mode: 'Off', label: 'オフ'},
    {mode: 'Manual', label: '手動'},
    {mode: 'Auto', label: '自動'},
];

const PLAYBACK_SPEED_OPTIONS = [0.8, 1.0, 1.25, 1.5, 1.75, 2.0] as const;

interface ISleepTimerPreset {
    key: string;
    mode: RemoteSleepTimerMode;
    minutes?: number;
    label: string;
}

const SLEEP_TIMER_PRESETS: ISleepTimerPreset[] = [
    {key: 'off', mode: 'Off', label: 'オフ'},
    {key: '15m', mode: 'Minutes', minutes: 15, label: '15分'},
    {key: '30m', mode: 'Minutes', minutes: 30, label: '30分'},
    {key: '60m', mode: 'Minutes', minutes: 60, label: '60分'},
    {key: '90m', mode: 'Minutes', minutes: 90, label: '90分'},
    {key: 'eop', mode: 'EndOfProgram', label: '番組終了時'},
];

const DATA_BROADCAST_COLOR_KEYS: {key: Extract<RemoteDataBroadcastKey, 'blue' | 'red' | 'green' | 'yellow'>; label: string;}[] = [
    {key: 'blue', label: '青'},
    {key: 'red', label: '赤'},
    {key: 'green', label: '緑'},
    {key: 'yellow', label: '黄'},
];

const settingsStore = useSettingsStore();
const playerStore = usePlayerStore();
const route = useRoute();
const router = useRouter();
const isOpen = ref(false);
const isLoading = ref(false);
const isCMSkipExpanded = ref(false);
const isDataBroadcastingExpanded = ref(false);
const isInputSourcesExpanded = ref(false);
const sourcePending = ref(false);
const sourceFeedback = ref('');
const sourceFeedbackIsError = ref(false);
let sourceCommandId: string | null = null;
let sourceTimeout: number | null = null;

const devices = ref<IRemoteDevice[]>([]);
// テレビ一覧の取得に失敗していることを、0 台と区別するために保持する
const isDeviceListUnavailable = ref(false);
// テレビへの移し替え (ハンドオフ) の進行中。項目の無効化と経過の表示に使う
const isHandoffInProgress = ref(false);
const handoffInProgressDeviceId = ref<string | null>(null);
const selectedDeviceId = computed(() => settingsStore.settings.selected_remote_device_id);
const isPinned = computed(() => settingsStore.settings.remote_control_menu_pinned);
const selectedDevice = computed(() => devices.value.find((device) => device.device_id === selectedDeviceId.value) ?? null);
const selectedDeviceName = computed(() => selectedDevice.value?.device_name ?? null);
// ブラウザ側でローカル再生しておらずテレビへ接続中なら、右下 (スマホ縦は底栏上) に Cast ミニカードを表示する
const showCastMiniPlayer = computed(() => selectedDeviceId.value !== null && playerStore.is_watching === false);
const isSubscriptionActive = computed(() => isOpen.value || showCastMiniPlayer.value);
// ブラウザ側で視聴中 (特にミニプレイヤー中) に、選択済みテレビへ明示的に投屏できるアクションを出す
const canExplicitHandoff = computed(() => selectedDevice.value !== null && playerStore.is_watching === true);
const selectedPlaybackState = computed<IRemotePlaybackState>(() => {
    return selectedDevice.value?.state as unknown as IRemotePlaybackState ?? {
        content_type: 'Idle',
        supports_nhk_exclusion: false,
        nhk_exclusion_mode: 'OFF',
        nhk_exclusion_expires_at: null,
        nhk_exclusion_command_result: null,
    };
});

const inputSources = computed(() => selectedPlaybackState.value.input_sources ?? []);
const canSelectSource = computed(() =>
    selectedPlaybackState.value.capabilities?.commands.includes('SelectSource') === true &&
    inputSources.value.length > 0,
);
const selectedInputSource = computed(() => inputSources.value.find((source) => source.selected) ?? null);
const externalInputSourceCount = computed(() =>
    inputSources.value.filter((source) => !isKomorebiSelfSource(source)).length,
);

function isKomorebiSelfSource(source: IRemoteInputSource): boolean {
    return source.type === 'App' || source.id === KOMOREBI_SELF_SOURCE_ID;
}

function isKomorebiFullRowSource(source: IRemoteInputSource): boolean {
    return isKomorebiSelfSource(source) && externalInputSourceCount.value % 2 === 0;
}

function sourceStateLabel(source: IRemoteInputSource): string {
    if (!isKomorebiSelfSource(source)) return inputConnectionLabel(source.connection_state);
    if (!source.selected) return '戻る';
    switch (selectedPlaybackState.value.content_type) {
        case 'Live': return 'ライブ再生中';
        case 'Recorded': return '録画再生中';
        case 'Smb': return 'SMB 再生中';
        case 'Jellyfin': return 'Jellyfin 再生中';
        case 'JellyfinAudio': return '音楽再生中';
        default: return '表示中';
    }
}

function inputSignalSummary(signal: IRemotePlaybackState['input_signal']): string {
    if (signal === undefined) return '';
    switch (signal.status) {
        case 'Available': return '映像信号を受信中';
        case 'Loading': return '信号を検出しています…';
        case 'NoSignal':
        case 'Unavailable': return '信号がありません';
        case 'Error': return '入力の接続エラー';
        default: return signal.status;
    }
}

const isVideoPlaybackActive = computed(() =>
    selectedPlaybackState.value.content_type === 'Live' ||
    selectedPlaybackState.value.content_type === 'Recorded' ||
    selectedPlaybackState.value.content_type === 'Smb' ||
    selectedPlaybackState.value.content_type === 'Jellyfin',
);

const isMediaPlaybackActive = computed(() =>
    isVideoPlaybackActive.value ||
    selectedPlaybackState.value.content_type === 'JellyfinAudio',
);

const isTrackSkipMode = computed(() =>
    selectedPlaybackState.value.content_type === 'JellyfinAudio' ||
    selectedPlaybackState.value.content_type === 'Jellyfin',
);

const isCMSkipSectionVisible = computed(() =>
    !isTrackSkipMode.value,
);

const hasArtworkError = ref(false);
const artworkDataByKey = ref<Record<string, string>>({});
const requestedArtworkKeys = new Set<string>();

function artworkCacheKey(deviceId: string, artworkHash: string): string {
    return `${deviceId}:${artworkHash}`;
}

const resolvedArtworkUrl = computed(() => {
    const state = selectedPlaybackState.value;
    const deviceId = selectedDeviceId.value;
    if (deviceId !== null && state.artwork_hash) {
        return artworkDataByKey.value[artworkCacheKey(deviceId, state.artwork_hash)] ?? null;
    }
    return state.artwork_url ?? null;
});

function requestSelectedArtworkIfNeeded(): void {
    const deviceId = selectedDeviceId.value;
    const artworkHash = selectedPlaybackState.value.artwork_hash;
    if (isSubscriptionActive.value === false || deviceId === null || !artworkHash) return;
    const key = artworkCacheKey(deviceId, artworkHash);
    if (key in artworkDataByKey.value || requestedArtworkKeys.has(key)) return;
    if (deviceSubscription === null) return;
    requestedArtworkKeys.add(key);
    deviceSubscription.requestArtwork(deviceId, artworkHash);
}

const nowPlayingSectionLabel = computed(() => {
    switch (selectedPlaybackState.value.content_type) {
        case 'Idle': return '待機中';
        case 'Input': return '外部入力を表示中';
        case 'Live': return 'ライブ再生中';
        case 'Smb': return 'SMB 動画を再生中';
        case 'Jellyfin': return 'Jellyfin 動画を再生中';
        case 'JellyfinAudio': return 'Jellyfin 音楽を再生中';
        default: return '録画番組を再生中';
    }
});

const audioModeLabel = computed(() =>
    selectedPlaybackState.value.audio_mode === 'SUB' ? '副音声' : '主音声',
);
const isSubtitleEnabled = computed(() => selectedPlaybackState.value.is_subtitle_enabled === true);
const isKaraokeEnabled = computed(() => selectedPlaybackState.value.is_karaoke_enabled === true);
const isLCropEnabled = computed(() => selectedPlaybackState.value.is_l_crop_enabled === true);
const canToggleLCrop = computed(() =>
    selectedPlaybackState.value.capabilities?.commands.includes('ToggleLCrop') === true &&
    selectedPlaybackState.value.content_type !== 'JellyfinAudio',
);
const isCommentEnabled = computed(() => selectedPlaybackState.value.is_comment_enabled === true);
const canToggleComment = computed(() =>
    selectedPlaybackState.value.capabilities?.commands.includes('ToggleComment') === true &&
    (selectedPlaybackState.value.content_type === 'Live' || selectedPlaybackState.value.content_type === 'Recorded'),
);
const canTakeCapture = computed(() =>
    selectedPlaybackState.value.capabilities?.commands.includes('TakeCapture') === true &&
    (selectedPlaybackState.value.content_type === 'Live' || selectedPlaybackState.value.content_type === 'Recorded'),
);
const isScreenOff = computed(() => selectedPlaybackState.value.is_screen_off === true);
const canToggleScreenOff = computed(() =>
    selectedPlaybackState.value.capabilities?.commands.includes('ToggleScreenOff') === true &&
    isMediaPlaybackActive.value === true,
);
const sleepTimerMode = computed<RemoteSleepTimerMode>(() => selectedPlaybackState.value.sleep_timer_mode ?? 'Off');
const isSleepTimerActive = computed(() => sleepTimerMode.value !== 'Off');
const canSetSleepTimer = computed(() =>
    selectedPlaybackState.value.capabilities?.commands.includes('SetSleepTimer') === true,
);
const sleepTimerButtonLabel = computed(() => {
    if (sleepTimerMode.value === 'EndOfProgram') return '番組終了時';
    if (sleepTimerMode.value === 'Minutes') {
        const remainingSeconds = selectedPlaybackState.value.sleep_timer_remaining_seconds ?? 0;
        const minutes = Math.max(1, Math.ceil(remainingSeconds / 60));
        return `${minutes}分`;
    }
    return 'スリープ';
});

function isSleepTimerPresetActive(preset: ISleepTimerPreset): boolean {
    if (preset.mode !== sleepTimerMode.value) return false;
    if (preset.mode !== 'Minutes') return true;
    const remainingSeconds = selectedPlaybackState.value.sleep_timer_remaining_seconds ?? 0;
    const remainingMinutes = Math.max(1, Math.ceil(remainingSeconds / 60));
    return preset.minutes === remainingMinutes;
}

function selectSleepTimer(preset: ISleepTimerPreset): void {
    if (preset.mode === 'Minutes') {
        void sendControl({type: 'SetSleepTimer', mode: 'Minutes', minutes: preset.minutes});
    } else {
        void sendControl({type: 'SetSleepTimer', mode: preset.mode});
    }
}
const subtitleLanguages = computed(() => selectedPlaybackState.value.subtitle_languages ?? []);
const currentSubtitleLanguageLabel = computed(() => {
    const id = selectedPlaybackState.value.subtitle_language_id ?? 1;
    const found = subtitleLanguages.value.find((lang) => lang.id === id);
    return found?.display_name || `第${id}言語`;
});
const currentPlaybackRate = computed(() => selectedPlaybackState.value.playback_rate ?? 1.0);
const canChangeSpeed = computed(() =>
    selectedPlaybackState.value.can_change_speed === true ||
    selectedPlaybackState.value.content_type === 'Recorded' ||
    selectedPlaybackState.value.content_type === 'Smb',
);
const isDataBroadcastingAvailable = computed(() => selectedPlaybackState.value.is_data_broadcasting_available);
const isDataBroadcastingActive = computed(() => selectedPlaybackState.value.is_data_broadcasting_active === true);
const isDataBroadcastingSectionVisible = computed(() =>
    selectedPlaybackState.value.content_type === 'Live' ||
    selectedPlaybackState.value.is_data_broadcasting_available === true,
);

const nowPlayingTitle = computed(() => {
    if (selectedPlaybackState.value.title) return selectedPlaybackState.value.title;
    if (selectedPlaybackState.value.content_type === 'Input') return selectedInputSource.value?.label ?? '';
    return '';
});

const nowPlayingSubtitle = computed(() => {
    if (selectedPlaybackState.value.content_type === 'Input') {
        return inputSignalSummary(selectedPlaybackState.value.input_signal);
    }
    return selectedPlaybackState.value.subtitle ?? '';
});

const cmSkipModeLabel = computed(() => {
    const mode = cmSkipMode.value;
    if (mode === null) return '';
    return CM_SKIP_MODE_LABELS.find((item) => item.mode === mode)?.label ?? '';
});

function toggleCMSkipExpanded(): void {
    if (cmSkipMode.value === null) return;
    isCMSkipExpanded.value = !isCMSkipExpanded.value;
}

function resetSourceSelection(): void {
    if (sourceTimeout !== null) {
        window.clearTimeout(sourceTimeout);
        sourceTimeout = null;
    }
    sourceCommandId = null;
    sourcePending.value = false;
    sourceFeedback.value = '';
    sourceFeedbackIsError.value = false;
    isCMSkipExpanded.value = false;
    isInputSourcesExpanded.value = false;
}

async function selectSource(sourceId: string): Promise<void> {
    if (selectedDeviceId.value === null || sourcePending.value === true) return;
    if (sourceTimeout !== null) {
        window.clearTimeout(sourceTimeout);
        sourceTimeout = null;
    }
    const deviceId = selectedDeviceId.value;
    sourcePending.value = true;
    sourceFeedback.value = '入力を切り替えています…';
    sourceFeedbackIsError.value = false;
    const commandId = await RemoteControl.selectSource(deviceId, sourceId);
    if (selectedDeviceId.value !== deviceId || isOpen.value === false) return;
    sourceCommandId = commandId;
    if (sourceCommandId === null) {
        sourcePending.value = false;
        sourceFeedbackIsError.value = true;
        sourceFeedback.value = '送信できませんでした。接続を確認して再試行してください。';
    } else {
        applySourceResult(selectedPlaybackState.value.source_command_result);
        if (sourcePending.value) {
            sourceTimeout = window.setTimeout(() => {
                sourceCommandId = null;
                sourcePending.value = false;
                sourceFeedbackIsError.value = true;
                sourceFeedback.value = 'テレビから応答がありません。接続を確認して再試行してください。';
                sourceTimeout = null;
            }, 10_000);
        }
    }
}

function applySourceResult(result: IRemotePlaybackState['source_command_result']): void {
    if (result?.command_id !== sourceCommandId || sourceCommandId === null) return;
    sourcePending.value = false;
    if (sourceTimeout !== null) window.clearTimeout(sourceTimeout);
    sourceTimeout = null;
    sourceFeedbackIsError.value = result.status !== 'Applied';
    sourceFeedback.value = result.status === 'Applied'
        ? ''
        : `入力を切り替えられませんでした (${result.error_code ?? '不明'})。入力を確認して再試行してください。`;
    sourceCommandId = null;
}
watch(() => selectedPlaybackState.value.source_command_result, applySourceResult);

// ***** N〇K 除外モード *****

// 五連続クリックとテレビからの実行結果を、選択中のテレビのメニュー寿命だけ保持する。
const temporaryNHKHideGesture = new TemporaryNHKHideGesture();
const temporaryNHKHideAcknowledgement = new TemporaryNHKHideAcknowledgement();
const temporaryNHKHideFeedback = ref<TemporaryNHKHideFeedback | 'Unsupported' | 'Offline'>('Idle');
const temporaryNHKHideErrorCode = ref<string | null>(null);
let temporaryNHKHideAcknowledgementTimer: number | null = null;
let temporaryNHKHideRequestSequence = 0;

const temporaryNHKHideFeedbackMessage = computed(() => {
    switch (temporaryNHKHideFeedback.value) {
        case 'Waiting':
            return 'テレビで N〇K除外モードを切り替えています。';
        case 'Applied':
            return selectedPlaybackState.value.nhk_exclusion_mode === 'ON'
                ? 'N〇K除外モードは ON のままです。'
                : 'N〇K除外モードを一時的に有効にしました。';
        case 'Failed':
            return temporaryNHKHideErrorCode.value === null
                ? 'テレビで N〇K除外モードを有効にできませんでした。'
                : `テレビで N〇K除外モードを有効にできませんでした（${temporaryNHKHideErrorCode.value}）。`;
        case 'Unconfirmed':
            return 'テレビから N〇K除外モードの結果を確認できませんでした。';
        case 'Unsupported':
            return 'このテレビは N〇K除外モードに対応していません。';
        case 'Offline':
            return '選択したテレビはオフラインです。テレビの接続を確認してください。';
        default:
            return '';
    }
});

const temporaryNHKHideCanRetry = computed(() => (
    temporaryNHKHideFeedback.value === 'Failed' ||
    temporaryNHKHideFeedback.value === 'Unconfirmed' ||
    temporaryNHKHideFeedback.value === 'Unsupported' ||
    temporaryNHKHideFeedback.value === 'Offline'
));

// ***** 進捗バー *****

// 補間の基点。テレビから届いた再生位置と、それを受け取ったブラウザ側の時刻を対にして保持する。
// 時刻の比較をブラウザ内で完結させることで、テレビとブラウザの時計のズレを気にせずに済む
const playbackPositionAnchor = ref<{state_sequence: number; position_seconds: number; measured_at: number;} | null>(null);
// 補間を再計算させるためだけの時計。PLAYBACK_POSITION_INTERPOLATION_INTERVAL_MS ごとに進む
const interpolationClock = ref(0);
// ドラッグ中はテレビからの報告を無視し、つまみを指に追従させる
const isScrubbing = ref(false);
const scrubPositionSeconds = ref(0);
// シーク要求の送信直後は、テレビが新しい位置を報告するまで要求した位置を表示し続ける。
// そうしないと補間が古い位置から進み続け、つまみが一度戻ってから飛ぶように見えてしまう
const pendingSeek = ref<{position_seconds: number; requested_at: number;} | null>(null);
let interpolationTimer: number | null = null;

const totalDurationSeconds = computed(() => selectedPlaybackState.value.duration_seconds ?? 0);
const chapters = computed(() => selectedPlaybackState.value.chapters ?? []);
const hasChapters = computed(() => chapters.value.length > 0);
const cmSkipMode = computed(() => selectedPlaybackState.value.cm_skip_mode ?? null);
const canSeek = computed(() => selectedPlaybackState.value.can_seek === true);
const isSeekBarAvailable = computed(() => canSeek.value === true && totalDurationSeconds.value > 0);

/** 補間を効かせた、いま表示すべき再生位置 */
const interpolatedPositionSeconds = computed(() => {
    const state = selectedPlaybackState.value;
    const anchor = playbackPositionAnchor.value;
    if (anchor === null) return state.position_seconds ?? 0;
    // 一時停止中は位置が進まないので基点をそのまま使う
    if (state.is_playing !== true) return anchor.position_seconds;
    // interpolationClock を参照することで、タイマーが進むたびにこの computed が再評価される
    const elapsedSeconds = Math.max(0, (interpolationClock.value - anchor.measured_at) / 1000);
    return anchor.position_seconds + (elapsedSeconds * (state.playback_rate ?? 1));
});

/** 進捗バーのつまみの位置。ドラッグ中とシーク要求中はそちらを優先する */
const seekBarPositionSeconds = computed(() => {
    if (isScrubbing.value === true) return scrubPositionSeconds.value;
    if (pendingSeek.value !== null) return pendingSeek.value.position_seconds;
    const duration = totalDurationSeconds.value;
    return Math.min(Math.max(interpolatedPositionSeconds.value, 0), duration > 0 ? duration : Number.MAX_SAFE_INTEGER);
});

/** つまみがいま CM 区間の中にあるか。CM スキップボタンの有効・無効はこれで決まる */
const currentCMSection = computed(() => {
    const position = seekBarPositionSeconds.value;
    return chapters.value.find((chapter) =>
        chapter.is_cm && position >= chapter.start_seconds && position < chapter.end_seconds) ?? null;
});

/**
 * CM 区間を進捗バーのトラックへ塗り分けるための linear-gradient。
 *
 * Vuetify の v-slider はトラックを分割できないため、トラックの background-image として重ねている。
 * オーバーレイ要素を重ねる方式と違い、トラックの実寸を自前で計算せずに済む。
 */
const cmTrackGradient = computed<string>(() => {
    const duration = totalDurationSeconds.value;
    const cmSections = chapters.value.filter((chapter) => chapter.is_cm);
    if (duration <= 0 || cmSections.length === 0) return 'none';
    const colorStops: string[] = [];
    let cursorPercent = 0;
    // 区間は開始時刻順に並んでいる前提だが、念のため並べ替えてから重ならないように詰めていく
    for (const section of [...cmSections].sort((a, b) => a.start_seconds - b.start_seconds)) {
        const startPercent = Math.min(Math.max((section.start_seconds / duration) * 100, 0), 100);
        const endPercent = Math.min(Math.max((section.end_seconds / duration) * 100, 0), 100);
        if (endPercent <= Math.max(startPercent, cursorPercent)) continue;
        const clampedStart = Math.max(startPercent, cursorPercent);
        colorStops.push(`transparent ${cursorPercent}%`, `transparent ${clampedStart}%`);
        colorStops.push(`rgb(var(--v-theme-error)) ${clampedStart}%`, `rgb(var(--v-theme-error)) ${endPercent}%`);
        cursorPercent = endPercent;
    }
    if (colorStops.length === 0) return 'none';
    colorStops.push(`transparent ${cursorPercent}%`, 'transparent 100%');
    return `linear-gradient(to right, ${colorStops.join(', ')})`;
});

/** 再生位置と長さの表示。1 時間以上の録画では h:mm:ss、それ未満は m:ss にする */
function formatPlaybackTime(seconds: number): string {
    const totalSeconds = Math.max(0, Math.floor(seconds));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const remainingSeconds = totalSeconds % 60;
    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
}

function onCMSkipModeSelect(mode: RemoteCMSkipMode | null | undefined): void {
    // mandatory を付けていても選択解除が飛んでくる経路があるため、未選択はそのまま無視する。
    // 同じモードを選び直したときも送らない (テレビ側でトーストが無駄に出るため)
    if (mode === null || mode === undefined || mode === cmSkipMode.value) return;
    void sendControl({type: 'SetCMSkipMode', mode});
}

const castProgressPercent = computed(() => {
    const duration = totalDurationSeconds.value;
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    return Math.min(100, Math.max(0, (seekBarPositionSeconds.value / duration) * 100));
});

const castMiniStatusLabel = computed(() => {
    if (selectedDevice.value === null) return 'オフライン';
    return nowPlayingSectionLabel.value;
});

const castMiniTitle = computed(() => {
    if (selectedDevice.value === null) return 'テレビとの接続を待っています…';
    if (nowPlayingTitle.value) return nowPlayingTitle.value;
    return '番組を選ぶとテレビで再生されます';
});

const castMiniSubtitle = computed(() => {
    if (selectedDevice.value === null) return '接続を確認してください';
    if (isSeekBarAvailable.value) {
        const timeText = `${formatPlaybackTime(seekBarPositionSeconds.value)} / ${
            selectedPlaybackState.value.is_chase_playback === true ? '録画中' : formatPlaybackTime(totalDurationSeconds.value)
        }`;
        return nowPlayingSubtitle.value ? `${timeText} · ${nowPlayingSubtitle.value}` : timeText;
    }
    if (nowPlayingSubtitle.value) return nowPlayingSubtitle.value;
    return selectedDeviceName.value ? `${selectedDeviceName.value} に接続中` : nowPlayingSectionLabel.value;
});

function toggleRemoteMenu(): void {
    if (isOpen.value) {
        isOpen.value = false;
        return;
    }
    if (
        remoteDeviceActivatorElement.value === null ||
        remoteDeviceActivatorElement.value.isConnected === false ||
        remoteDeviceActivatorElement.value.getClientRects().length === 0
    ) {
        syncRemoteDeviceActivator();
    }
    if (remoteDeviceActivatorElement.value !== null) {
        isOpen.value = true;
    }
}

// Cast ミニカードの上下スワイプ (上: リモコンを開く / 下: 接続を解除)
const castDragOffsetY = ref(0);
const castDragOpacity = ref(1);
const isCastDragging = ref(false);
const isCastSettling = ref(false);
let castSwipeState: {
    pointerId: number;
    startX: number;
    startY: number;
    committed: boolean;
    samples: SwipeSample[];
    captureTarget: HTMLElement | null;
} | null = null;
let castSuppressNextClick = false;
let castSettleTimer: number | null = null;

const castMiniGestureStyle = computed((): Record<string, string> => {
    if (castDragOffsetY.value === 0 && castDragOpacity.value === 1) return {};
    if (prefersReducedMotion()) {
        return castDragOpacity.value < 1 ? { opacity: String(castDragOpacity.value) } : {};
    }
    return {
        transform: `translate3d(0, ${castDragOffsetY.value}px, 0)`,
        opacity: String(castDragOpacity.value),
    };
});

function resetCastGesture(animate: boolean): void {
    if (castSettleTimer !== null) {
        window.clearTimeout(castSettleTimer);
        castSettleTimer = null;
    }
    castSwipeState = null;
    isCastDragging.value = false;
    isCastSettling.value = animate;
    castDragOffsetY.value = 0;
    castDragOpacity.value = 1;
    if (animate) {
        castSettleTimer = window.setTimeout(() => {
            isCastSettling.value = false;
            castSettleTimer = null;
        }, 240);
    }
}

function onCastMiniClickCapture(event: MouseEvent): void {
    if (castSuppressNextClick) {
        castSuppressNextClick = false;
        event.preventDefault();
        event.stopPropagation();
    }
}

function onCastMiniPointerDown(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (isSwipeIgnoredTarget(event.target)) return;
    isCastSettling.value = false;
    castSwipeState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        committed: false,
        samples: [{ y: event.clientY, time: event.timeStamp }],
        captureTarget: event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
    };
}

function onCastMiniPointerMove(event: PointerEvent): void {
    if (castSwipeState === null || castSwipeState.pointerId !== event.pointerId) return;
    const dx = event.clientX - castSwipeState.startX;
    const dy = event.clientY - castSwipeState.startY;
    if (!castSwipeState.committed) {
        if (Math.abs(dx) > 12 && Math.abs(dx) >= Math.abs(dy)) {
            castSwipeState = null;
            return;
        }
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.15) {
            castSwipeState.committed = true;
            isCastDragging.value = true;
            try {
                castSwipeState.captureTarget?.setPointerCapture(event.pointerId);
            } catch {
                // ignore
            }
        } else {
            return;
        }
    }
    castSwipeState.samples.push({ y: event.clientY, time: event.timeStamp });
    if (castSwipeState.samples.length > 8) castSwipeState.samples.shift();

    if (dy < 0) {
        castDragOffsetY.value = -rubberband(-dy, 140);
        castDragOpacity.value = 1;
    } else {
        castDragOffsetY.value = dy;
        castDragOpacity.value = Math.max(0.2, 1 - dy / 110);
    }
}

function onCastMiniPointerEnd(event: PointerEvent): void {
    if (castSwipeState === null || castSwipeState.pointerId !== event.pointerId) return;
    if (!castSwipeState.committed) {
        castSwipeState = null;
        return;
    }
    castSuppressNextClick = true;
    window.setTimeout(() => { castSuppressNextClick = false; }, 120);

    const velocityY = computeReleaseVelocityY(castSwipeState.samples);
    const offsetY = event.clientY - castSwipeState.startY;
    const shouldOpenRemote = shouldCommitVerticalSwipe({
        offsetY,
        velocityY,
        direction: 'up',
        distanceThreshold: 36,
        velocityThreshold: 320,
        projectedThreshold: 72,
    });
    const shouldDisconnect = shouldCommitVerticalSwipe({
        offsetY,
        velocityY,
        direction: 'down',
        distanceThreshold: 42,
        velocityThreshold: 340,
        projectedThreshold: 80,
    });

    if (shouldOpenRemote) {
        resetCastGesture(true);
        if (!isOpen.value) toggleRemoteMenu();
    } else if (shouldDisconnect) {
        resetCastGesture(false);
        disconnect();
    } else {
        resetCastGesture(true);
    }
}

function onCastMiniPointerCancel(event: PointerEvent): void {
    if (castSwipeState === null || castSwipeState.pointerId !== event.pointerId) return;
    resetCastGesture(true);
}

const currentSeriesId = computed(() => selectedPlaybackState.value.series_id ?? null);
const isSeriesNavigationInProgress = ref(false);
let artworkSingleTapTimer: number | null = null;

function clearArtworkSingleTapTimer(): void {
    if (artworkSingleTapTimer !== null) {
        window.clearTimeout(artworkSingleTapTimer);
        artworkSingleTapTimer = null;
    }
}

async function navigateToCurrentSeries(): Promise<void> {
    const seriesId = currentSeriesId.value;
    if (seriesId === null || isSeriesNavigationInProgress.value === true) return;
    isSeriesNavigationInProgress.value = true;
    try {
        const onAirResponse = await Series.fetchOnAirSeriesList();
        const currentSeason = onAirResponse?.seasons.find(
            (season) => season.season_id === onAirResponse.current_season_id,
        );
        const isCurrentSeasonSeries = currentSeason?.series_list.some((item) => item.id === seriesId) === true;
        const targetPath = isCurrentSeasonSeries ? `/series/on-air/${seriesId}` : `/series/${seriesId}`;
        await router.push(targetPath);
        if (isPinned.value === false) isOpen.value = false;
    } finally {
        isSeriesNavigationInProgress.value = false;
    }
}

function onMediaInfoClick(): void {
    if (currentSeriesId.value === null) return;
    clearArtworkSingleTapTimer();
    void navigateToCurrentSeries();
}

function clearTemporaryNHKHideAcknowledgementTimer(): void {
    if (temporaryNHKHideAcknowledgementTimer !== null) {
        window.clearTimeout(temporaryNHKHideAcknowledgementTimer);
        temporaryNHKHideAcknowledgementTimer = null;
    }
}

function resetTemporaryNHKHide(): void {
    clearArtworkSingleTapTimer();
    temporaryNHKHideRequestSequence += 1;
    temporaryNHKHideGesture.reset();
    temporaryNHKHideAcknowledgement.reset();
    clearTemporaryNHKHideAcknowledgementTimer();
    temporaryNHKHideFeedback.value = 'Idle';
    temporaryNHKHideErrorCode.value = null;
}

async function requestTemporaryNHKHide(): Promise<void> {
    // コマンドを送る時点で同じ五連続クリックを次の要求へ持ち越さない。
    temporaryNHKHideGesture.reset();
    if (temporaryNHKHideFeedback.value === 'Waiting' || selectedDeviceId.value === null) return;
    if (selectedPlaybackState.value.supports_nhk_exclusion !== true) {
        temporaryNHKHideFeedback.value = 'Unsupported';
        return;
    }

    temporaryNHKHideFeedback.value = 'Waiting';
    temporaryNHKHideErrorCode.value = null;
    const deviceId = selectedDeviceId.value;
    const requestSequence = ++temporaryNHKHideRequestSequence;
    const submission = await RemoteControl.sendTemporaryNHKHideCommand(deviceId);
    // 閉じたメニューや切り替え済みテレビに、遅れて届いた HTTP の結果を表示・登録しない。
    if (requestSequence !== temporaryNHKHideRequestSequence || selectedDeviceId.value !== deviceId || isOpen.value === false) return;
    if (submission.type === 'Offline') {
        temporaryNHKHideFeedback.value = 'Offline';
        return;
    }
    if (submission.type === 'Failed') {
        temporaryNHKHideFeedback.value = 'Failed';
        return;
    }

    // HTTP の受理では成功にせず、同じ command_id を含むテレビの State だけを待つ。
    temporaryNHKHideAcknowledgement.begin(submission.command_id);
    const existingResult = temporaryNHKHideAcknowledgement.consume(selectedPlaybackState.value);
    if (existingResult !== null) {
        temporaryNHKHideFeedback.value = existingResult;
        temporaryNHKHideErrorCode.value = selectedPlaybackState.value.nhk_exclusion_command_result?.error_code ?? null;
        return;
    }
    temporaryNHKHideAcknowledgementTimer = window.setTimeout(() => {
        if (requestSequence !== temporaryNHKHideRequestSequence) return;
        if (temporaryNHKHideAcknowledgement.expire()) {
            temporaryNHKHideFeedback.value = 'Unconfirmed';
        }
        temporaryNHKHideAcknowledgementTimer = null;
    }, TEMPORARY_NHK_HIDE_ACKNOWLEDGEMENT_TIMEOUT_MS);
}

function onArtworkClick(): void {
    clearArtworkSingleTapTimer();
    if (temporaryNHKHideGesture.registerTap(window.performance.now())) {
        void requestTemporaryNHKHide();
        return;
    }
    if (currentSeriesId.value !== null && temporaryNHKHideGesture.count === 1) {
        artworkSingleTapTimer = window.setTimeout(() => {
            artworkSingleTapTimer = null;
            temporaryNHKHideGesture.reset();
            void navigateToCurrentSeries();
        }, ARTWORK_SINGLE_TAP_NAVIGATION_DELAY_MS);
    }
}

function retryTemporaryNHKHide(): void {
    if (temporaryNHKHideFeedback.value === 'Unsupported') {
        void refreshDevices();
        return;
    }
    void requestTemporaryNHKHide();
}

const isDirectVolumeMode = computed(() =>
    selectedPlaybackState.value.volume_control_mode === 'Direct' &&
    selectedPlaybackState.value.capabilities?.commands.includes('SetVolume') === true,
);
const isVolumeScrubbing = ref(false);
const scrubVolumeLevel = ref(0);
const pendingVolume = ref<{volume: number; requested_at: number;} | null>(null);
let pendingVolumeTimer: number | null = null;

const displayVolumeLevel = computed(() => {
    if (isVolumeScrubbing.value === true) return Math.round(Math.min(Math.max(scrubVolumeLevel.value, 0), 100));
    if (pendingVolume.value !== null) return pendingVolume.value.volume;
    const reported = selectedPlaybackState.value.volume_level ?? 0;
    return Math.round(Math.min(Math.max(reported, 0), 100));
});

function resetVolumeScrubState(): void {
    if (pendingVolumeTimer !== null) {
        window.clearTimeout(pendingVolumeTimer);
        pendingVolumeTimer = null;
    }
    pendingVolume.value = null;
    isVolumeScrubbing.value = false;
}

function onVolumeScrubStart(): void {
    isVolumeScrubbing.value = true;
    scrubVolumeLevel.value = displayVolumeLevel.value;
}

function onVolumeScrubUpdate(volume: number): void {
    scrubVolumeLevel.value = Math.round(Math.min(Math.max(volume, 0), 100));
}

async function onVolumeScrubEnd(volume: number): Promise<void> {
    const targetVolume = Math.round(Math.min(Math.max(volume, 0), 100));
    isVolumeScrubbing.value = false;
    if (pendingVolumeTimer !== null) window.clearTimeout(pendingVolumeTimer);
    pendingVolume.value = {volume: targetVolume, requested_at: window.performance.now()};
    pendingVolumeTimer = window.setTimeout(() => {
        pendingVolume.value = null;
        pendingVolumeTimer = null;
    }, PENDING_VOLUME_TIMEOUT_MS);
    const succeeded = await sendControl({type: 'SetVolume', volume: targetVolume});
    if (succeeded === false) resetVolumeScrubState();
}

function onSeekBarScrubStart(): void {
    isScrubbing.value = true;
    scrubPositionSeconds.value = seekBarPositionSeconds.value;
}

function onSeekBarScrubUpdate(position: number): void {
    scrubPositionSeconds.value = position;
}

async function onSeekBarScrubEnd(position: number): Promise<void> {
    isScrubbing.value = false;
    // 要求が反映されるまでの見た目を安定させるため、送信の成否に関わらず先に楽観的な位置を立てる
    pendingSeek.value = {position_seconds: position, requested_at: window.performance.now()};
    const succeeded = await sendControl({type: 'SeekTo', position_seconds: position});
    // 送信自体に失敗したときは楽観的表示を続ける意味がないため、すぐテレビの報告へ戻す
    if (succeeded === false) pendingSeek.value = null;
}

let deviceSubscription: IRemoteDeviceSubscription | null = null;
let reconnectTimer: number | null = null;
let refreshInProgress = false;
let isAwaitingDeviceSnapshot = false;

async function refreshDevices(): Promise<void> {
    if (refreshInProgress === true) return;
    refreshInProgress = true;
    isLoading.value = devices.value.length === 0;
    try {
        const fetchedDevices = await RemoteControl.fetchDevices();
        // 通信失敗時は直前の成功結果を維持し、一瞬だけ「オフライン」に切り替わるのを防ぐ。
        // 失敗は 0 台と区別して、一覧が空のときだけ「更新できない」旨を表示する
        if (fetchedDevices === null) {
            if (devices.value.length === 0) {
                isDeviceListUnavailable.value = true;
            }
            return;
        }
        devices.value = fetchedDevices;
        isDeviceListUnavailable.value = false;
        isAwaitingDeviceSnapshot = false;
    } finally {
        isLoading.value = isAwaitingDeviceSnapshot && devices.value.length === 0;
        refreshInProgress = false;
    }
}

function disconnectDeviceSubscription(): void {
    if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    deviceSubscription?.unsubscribe();
    deviceSubscription = null;
    requestedArtworkKeys.clear();
    isAwaitingDeviceSnapshot = false;
    isLoading.value = false;
}

function connectDeviceSubscription(): void {
    disconnectDeviceSubscription();
    isAwaitingDeviceSnapshot = devices.value.length === 0;
    isLoading.value = devices.value.length === 0;
    deviceSubscription = RemoteControl.subscribeDevices((fetchedDevices) => {
        devices.value = fetchedDevices;
        isAwaitingDeviceSnapshot = false;
        isLoading.value = false;
        requestSelectedArtworkIfNeeded();
    }, () => {
        deviceSubscription = null;
        requestedArtworkKeys.clear();
        // 一時的な切断時だけ3秒後に同じユーザーの部屋へ入り直す。
        if (isSubscriptionActive.value === true && (remoteDeviceActivatorElement.value !== null || showCastMiniPlayer.value)) {
            isLoading.value = isAwaitingDeviceSnapshot && devices.value.length === 0;
            reconnectTimer = window.setTimeout(connectDeviceSubscription, 3_000);
        } else {
            isAwaitingDeviceSnapshot = false;
            isLoading.value = false;
        }
    }, (artwork: IRemoteArtworkMessage) => {
        const key = artworkCacheKey(artwork.device_id, artwork.artwork_hash);
        artworkDataByKey.value = {
            ...artworkDataByKey.value,
            [key]: artwork.artwork_data_url,
        };
        requestedArtworkKeys.delete(key);
        if (
            selectedDeviceId.value === artwork.device_id &&
            selectedPlaybackState.value.artwork_hash === artwork.artwork_hash
        ) {
            hasArtworkError.value = false;
        }
    });
    requestSelectedArtworkIfNeeded();
}

function selectDevice(device: IRemoteDevice): void {
    // ハンドオフはネットワーク越しの送信を挟むため、終わるまで項目を押せないようにして進捗を出す
    if (isHandoffInProgress.value === true) return;

    // ミニプレイヤー表示中にテレビを選んだ場合は、テレビ側で再生中の番組を誤って上書きしないよう
    // まず接続・操作対象の切り替えだけ行い、メニュー内の明示ボタンから投屏できるようにする
    if (playerStore.is_mini === true) {
        settingsStore.settings.selected_remote_device_id = device.device_id;
        return;
    }

    // フル視聴画面にいない場合は、操作対象のテレビを選ぶだけで終了する
    const is_on_watch_route = route.name === 'TV Watch' || route.name === 'Videos Watch';
    if (playerStore.is_expanded !== true && is_on_watch_route === false) {
        settingsStore.settings.selected_remote_device_id = device.device_id;
        return;
    }

    // フル視聴画面からテレビを選んだ場合はハンドオフを実行し、成功時のみ選択中のテレビを確定する
    // 失敗・未対応チャンネル時に selected_remote_device_id を汚さないことで、以降のブラウザ操作が誤転送されない
    isHandoffInProgress.value = true;
    handoffInProgressDeviceId.value = device.device_id;
    void handoffCurrentPlaybackToDevice(device.device_id, route, router)
        .then((result) => {
            if (result === 'Success' || result === 'NotWatching') {
                settingsStore.settings.selected_remote_device_id = device.device_id;
            }
            if (result === 'Success') isOpen.value = false;
        })
        .catch(() => undefined)
        .finally(() => {
            if (isHandoffInProgress.value === true) {
                isHandoffInProgress.value = false;
                handoffInProgressDeviceId.value = null;
            }
        });
}

function handoffToSelectedDevice(): void {
    const device = selectedDevice.value;
    if (device === null || isHandoffInProgress.value === true) return;
    isHandoffInProgress.value = true;
    handoffInProgressDeviceId.value = device.device_id;
    void handoffCurrentPlaybackToDevice(device.device_id, route, router)
        .then((result) => {
            if (result === 'Success') isOpen.value = false;
        })
        .catch(() => undefined)
        .finally(() => {
            if (isHandoffInProgress.value === true) {
                isHandoffInProgress.value = false;
                handoffInProgressDeviceId.value = null;
            }
        });
}

function onDataBroadcastKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || isDataBroadcastingAvailable.value === false) return;
    const keys: Record<string, Extract<RemoteDataBroadcastKey, 'up' | 'down' | 'left' | 'right'>> = {
        arrowup: 'up', w: 'up', arrowdown: 'down', s: 'down',
        arrowleft: 'left', a: 'left', arrowright: 'right', d: 'right',
    };
    const key = keys[event.key.toLowerCase()];
    if (key === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    void sendControl({type: 'DataBroadcastKey', key});
}

async function sendControl(command: Exclude<RemoteCommand, {type: 'OpenLive' | 'OpenRecording'}>): Promise<boolean> {
    if (selectedDeviceId.value === null) return false;
    return await RemoteControl.sendCommand(selectedDeviceId.value, command);
}

function disconnect(): void {
    settingsStore.settings.selected_remote_device_id = null;
    isOpen.value = false;
}

function togglePinned(): void {
    settingsStore.settings.remote_control_menu_pinned = !isPinned.value;
}

const isSmartphoneVertical = ref<boolean>(
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(max-width: 600px) and (orientation: portrait)').matches
        : false,
);
const isDocumentHidden = ref<boolean>(typeof document !== 'undefined' ? document.hidden : false);
let smartphoneVerticalMediaQuery: MediaQueryList | null = null;
const onSmartphoneVerticalMediaChange = (event: MediaQueryListEvent): void => {
    isSmartphoneVertical.value = event.matches;
};
const onDocumentVisibilityChange = (): void => {
    isDocumentHidden.value = document.hidden;
    if (!document.hidden) {
        interpolationClock.value = window.performance.now();
    }
};
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    smartphoneVerticalMediaQuery = window.matchMedia('(max-width: 600px) and (orientation: portrait)');
    smartphoneVerticalMediaQuery.addEventListener?.('change', onSmartphoneVerticalMediaChange);
}
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onDocumentVisibilityChange);
}

const menuAnchorTarget = computed(() => {
    // スマホ縦画面ではスクロールアウトする上部ヘッダーへアンカーせず、下部ボトムシート位置に固定表示する
    if (isSmartphoneVertical.value) {
        return undefined;
    }
    return remoteDeviceActivatorElement.value ?? undefined;
});

function stopPlaybackPositionInterpolation(resetState: boolean = true): void {
    if (interpolationTimer !== null) {
        window.clearInterval(interpolationTimer);
        interpolationTimer = null;
    }
    if (resetState) {
        playbackPositionAnchor.value = null;
        pendingSeek.value = null;
        isScrubbing.value = false;
    }
}

function startPlaybackPositionInterpolation(): void {
    if (interpolationTimer !== null) {
        return;
    }
    interpolationClock.value = window.performance.now();
    interpolationTimer = window.setInterval(() => {
        interpolationClock.value = window.performance.now();
        // シーク要求がいつまでも反映されない (テレビ側が拒否した・取りこぼした) 場合に備えて必ず解除する
        const pending = pendingSeek.value;
        if (pending !== null && (interpolationClock.value - pending.requested_at) > PENDING_SEEK_TIMEOUT_MS) {
            pendingSeek.value = null;
        }
    }, PLAYBACK_POSITION_INTERPOLATION_INTERVAL_MS);
}

const shouldRunPlaybackPositionInterpolation = computed(() => {
    if (!isSubscriptionActive.value || isDocumentHidden.value) {
        return false;
    }
    if (pendingSeek.value !== null) {
        return true;
    }
    return isSeekBarAvailable.value && selectedPlaybackState.value.is_playing === true;
});

// テレビから新しい再生状態が届くたびに補間の基点を取り直す。
watch(selectedPlaybackState, (state) => {
    // 同じ State 内の command_id が一致したときだけ、HTTP 配達待ちをテレビでの実行成功・失敗へ遷移させる。
    const acknowledgement = temporaryNHKHideAcknowledgement.consume(state);
    if (acknowledgement !== null) {
        clearTemporaryNHKHideAcknowledgementTimer();
        temporaryNHKHideFeedback.value = acknowledgement;
        temporaryNHKHideErrorCode.value = acknowledgement === 'Failed'
            ? state.nhk_exclusion_command_result?.error_code ?? null
            : null;
    }
    const reportedVolume = state.volume_level;
    if (
        pendingVolume.value !== null &&
        reportedVolume !== undefined &&
        Math.abs(reportedVolume - pendingVolume.value.volume) <= 2
    ) {
        resetVolumeScrubState();
    }
    const positionSeconds = state.position_seconds;
    if (positionSeconds === undefined) {
        playbackPositionAnchor.value = null;
        return;
    }
    // サーバーはデバイスの接続・切断でも同じ state を再ブロードキャストする。
    // state_sequence が変わっていなければ中身は同じなので、基点を取り直すと進捗バーが巻き戻ってしまう
    const stateSequence = state.state_sequence ?? null;
    const anchor = playbackPositionAnchor.value;
    if (stateSequence !== null && anchor !== null && anchor.state_sequence === stateSequence) return;
    playbackPositionAnchor.value = {
        state_sequence: stateSequence ?? -1,
        position_seconds: positionSeconds,
        measured_at: window.performance.now(),
    };
    // 要求した位置の近くまで進んでいれば、シークは反映されたとみなして楽観的表示をやめる
    const pending = pendingSeek.value;
    if (pending !== null && Math.abs(positionSeconds - pending.position_seconds) <= PENDING_SEEK_SETTLED_TOLERANCE_SECONDS) {
        pendingSeek.value = null;
    }
}, {deep: true});

// 選択中のテレビを切り替えたときは、前のテレビの再生位置や入力切替状態を引きずらないようにリセットする。
watch(selectedDeviceId, () => {
    resetTemporaryNHKHide();
    resetSourceSelection();
    resetVolumeScrubState();
    hasArtworkError.value = false;
    playbackPositionAnchor.value = null;
    pendingSeek.value = null;
    isScrubbing.value = false;
});

watch(() => [selectedDeviceId.value, selectedPlaybackState.value.artwork_hash, selectedPlaybackState.value.artwork_url], () => {
    hasArtworkError.value = false;
    requestSelectedArtworkIfNeeded();
});

onBeforeUnmount(() => {
    smartphoneVerticalMediaQuery?.removeEventListener?.('change', onSmartphoneVerticalMediaChange);
    if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
    }
    resetCastGesture(false);
    resetTemporaryNHKHide();
    resetSourceSelection();
    resetVolumeScrubState();
    disconnectDeviceSubscription();
    stopPlaybackPositionInterpolation();
});

watch(selectedDeviceName, (deviceName) => {
    selectedRemoteDeviceName.value = deviceName;
}, {immediate: true});

// メニューが開いている間、または Cast ミニカード表示中のあいだ購読を維持する
watch(isSubscriptionActive, (active) => {
    if (active) {
        connectDeviceSubscription();
        void refreshDevices();
    } else {
        disconnectDeviceSubscription();
        stopPlaybackPositionInterpolation(true);
    }
}, {immediate: true});

// 補間タイマーはシークバー再生中またはシーク反映待ち、かつタブ表示中の間だけ動かす
watch(shouldRunPlaybackPositionInterpolation, (shouldRun) => {
    if (shouldRun) {
        startPlaybackPositionInterpolation();
    } else {
        stopPlaybackPositionInterpolation(false);
    }
}, {immediate: true});

// メニューを閉じたときは一時的な操作 UI (入力切替展開・N〇K 除外フィードバック・音量スクラブ) だけをリセットする
watch(isOpen, (visible) => {
    if (visible) {
        void refreshDevices();
        requestSelectedArtworkIfNeeded();
    } else {
        resetTemporaryNHKHide();
        resetSourceSelection();
        resetVolumeScrubState();
    }
});

watch(remoteDeviceMenuOpenRequest, () => {
    if (isSmartphoneVertical.value || remoteDeviceActivatorElement.value !== null) isOpen.value = true;
});
</script>

<style scoped lang="scss">
.remote-device-menu {
    width: min(320px, calc(100vw - 24px));
    max-height: min(calc(100dvh - 88px), 620px);
    overflow-y: auto;
    padding: 8px;
    border-radius: 10px !important;
    border: 1px solid rgb(var(--v-theme-background-lighten-2));

    :deep(.v-list-item) {
        padding-inline: 10px;
    }

    &__header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        min-height: 40px;
        padding: 2px 4px 6px 10px;
    }

    &__title {
        color: rgb(var(--v-theme-text));
        font-size: 14px;
        font-weight: 600;
    }

    &__header-actions {
        display: flex;
        align-items: center;
        gap: 2px;
    }

    &__device-item {
        margin-bottom: 2px;
    }

    &__divider {
        margin: 6px 4px;
        border-color: rgb(var(--v-theme-background-lighten-2));
        opacity: 1;
    }

    &__section-title {
        margin-bottom: 4px;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 12px;
    }

    &__playback-stage {
        display: flex;
        flex-direction: column;
        justify-content: center;
        min-height: 68px;
    }

    &__now-playing {
        display: flex;
        gap: 12px;
        align-items: center;
        min-height: 64px;
        padding: 4px 10px 6px;
    }

    &__artwork {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 80px;
        height: 45px;
        padding: 0;
        overflow: hidden;
        flex: 0 0 auto;
        border: 1px solid rgb(var(--v-theme-background-lighten-2));
        border-radius: 6px;
        background: rgb(var(--v-theme-background));
        cursor: pointer;
        touch-action: manipulation;

        &:focus-visible {
            outline: 2px solid rgb(var(--v-theme-primary));
            outline-offset: 2px;
        }

        &:disabled {
            cursor: wait;
        }

        img {
            width: 100%;
            height: 100%;
            object-fit: cover;
        }
    }

    &__artwork-placeholder {
        color: rgb(var(--v-theme-text-darken-2));

        &--input {
            color: rgb(var(--v-theme-primary));
        }
    }

    &__media-info {
        min-width: 0;
        flex: 1 1 auto;

        &--link {
            border-radius: 6px;
            cursor: pointer;
            transition: opacity 0.15s ease;

            &:hover {
                opacity: 0.85;
            }

            &:focus-visible {
                outline: 2px solid rgb(var(--v-theme-primary));
                outline-offset: 2px;
            }
        }
    }

    &__nhk-exclusion-feedback {
        display: flex;
        gap: 4px;
        align-items: center;
        // Idle では余白を見えなくし、結果を出すときは 1 行ぶんの高さだけ確保して跳ねにくくする
        min-height: 0;
        padding: 0 10px;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 12px;
        &--filled {
            min-height: 28px;
            padding-bottom: 4px;
        }
    }

    &__media-title,
    &__media-subtitle {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    &__media-title {
        font-size: 14px;
        font-weight: 500;
    }

    &__media-subtitle {
        margin-top: 2px;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 12px;
    }

    &__seek-bar {
        padding: 0 10px;

        // CM 区間はトラック上に重ねた擬似要素へ linear-gradient で描く。
        // v-slider のトラックは分割できず、再生済みを塗る __fill が __background を覆ってしまうため、
        // その両方より後ろ (= 上) に来る ::after へ描いて再生位置に関わらず CM 区間が見えるようにする。
        // 位置指定を __background と揃えているので、トラックの実寸を自前で計算する必要はない。
        :deep(.v-slider-track)::after {
            content: '';
            position: absolute;
            inset-inline-start: 0;
            width: 100%;
            height: var(--v-slider-track-size);
            border-radius: inherit;
            background-image: var(--remote-cm-track);
            pointer-events: none;
        }
    }

    &__seek-bar-times {
        display: flex;
        justify-content: space-between;
        margin-top: -2px;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 11px;
        font-variant-numeric: tabular-nums;
    }

    &__controls {
        display: flex;
        align-items: center;
        justify-content: space-evenly;
        padding: 0 10px 6px;
    }

    &__playback-options {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
        padding: 2px 10px 8px;
    }

    &__option-btn {
        min-width: 0;
        padding: 0 8px;
        font-size: 11px;
        letter-spacing: 0;
        text-transform: none;
    }

    &__speed-list {
        min-width: 88px;
    }

    &__data-broadcast {
        padding: 2px 6px 6px;
    }

    &__data-broadcast-bar {
        display: flex;
        gap: 8px;
        align-items: center;
        justify-content: space-between;
        min-height: 36px;
    }

    &__data-broadcast-toggle {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        min-width: 0;
        min-height: 32px;
        padding: 4px 6px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 0.15s ease;

        &:hover {
            background: rgba(var(--v-theme-text), 0.06);
        }

        &:focus-visible {
            outline: 2px solid rgb(var(--v-theme-primary));
            outline-offset: -2px;
        }
    }

    &__data-broadcast-toggle-left {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }

    &__data-broadcast-badge {
        padding: 1px 7px;
        border-radius: 999px;
        background: rgb(var(--v-theme-primary));
        color: rgb(var(--v-theme-on-primary));
        font-size: 11px;
        font-weight: 500;
    }

    &__data-broadcast-chevron {
        flex-shrink: 0;
        color: rgb(var(--v-theme-text-darken-2));
        transition: transform 0.2s ease;

        &--expanded {
            transform: rotate(180deg);
        }
    }

    &__data-broadcast-d-btn {
        flex-shrink: 0;
        min-width: 40px;
        font-weight: 700;
        text-transform: none;
    }

    &__data-broadcast-panel {
        padding: 6px 6px 4px;
    }

    &__color-keys {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 6px;
        margin-bottom: 8px;
    }

    &__color-key {
        font-weight: 700;

        &--blue {
            color: #60a5fa;
        }

        &--red {
            color: #f87171;
        }

        &--green {
            color: #4ade80;
        }

        &--yellow {
            color: #facc15;
        }
    }

    &__dpad-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
    }

    &__dpad {
        display: grid;
        grid-template-columns: repeat(3, 34px);
        grid-template-rows: repeat(3, 30px);
        gap: 4px;
        align-items: center;
        justify-items: center;
    }

    &__dpad-spacer {
        width: 34px;
        height: 30px;
    }

    &__dpad-enter {
        min-width: 34px;
        padding: 0 4px;
        font-size: 11px;
        font-weight: 600;
    }

    &__dpad-back {
        flex-shrink: 0;
        text-transform: none;
    }

    &__cm-skip {
        padding: 2px 6px 4px;

        &--disabled {
            opacity: 0.48;
        }
    }

    &__cm-skip-bar {
        display: flex;
        gap: 8px;
        align-items: center;
        justify-content: space-between;
        min-height: 36px;
    }

    &__cm-skip-toggle {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        min-width: 0;
        min-height: 32px;
        padding: 4px 6px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 0.15s ease;

        &:hover:not(:disabled) {
            background: rgba(var(--v-theme-text), 0.06);
        }

        &:disabled {
            cursor: default;
        }

        &:focus-visible {
            outline: 2px solid rgb(var(--v-theme-primary));
            outline-offset: -2px;
        }
    }

    &__cm-skip-toggle-left {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }

    &__cm-skip-badge {
        padding: 1px 7px;
        border-radius: 999px;
        background: rgb(var(--v-theme-background-lighten-2));
        color: rgb(var(--v-theme-text));
        font-size: 11px;
        font-weight: 500;
    }

    &__cm-skip-chevron {
        flex-shrink: 0;
        color: rgb(var(--v-theme-text-darken-2));
        transition: transform 0.2s ease;

        &--expanded {
            transform: rotate(180deg);
        }
    }

    &__cm-skip-action {
        flex-shrink: 0;
    }

    &__cm-skip-panel {
        padding: 6px 4px 2px;
    }

    &__cm-skip-modes {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        width: 100%;
        height: 30px;
    }

    &__hint {
        margin-top: 6px;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 11px;
    }

    &__volume {
        padding: 2px 0;
    }

    &__volume-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        min-height: 36px;
        padding: 2px 10px;
    }

    &__volume-label {
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 13px;
        font-weight: 500;
    }

    &__volume-percent {
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 12px;
        font-variant-numeric: tabular-nums;
    }

    &__volume-slider-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0 10px 4px;
    }

    &__volume-slider {
        flex: 1 1 auto;
        min-width: 0;
    }

    &__volume-groups {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    &__volume-mute {
        border: 1px solid rgb(var(--v-theme-background-lighten-2));
        border-radius: 8px !important;
        background: rgb(var(--v-theme-background));
    }

    &__volume-stepper {
        display: flex;
        align-items: center;
        border: 1px solid rgb(var(--v-theme-background-lighten-2));
        border-radius: 8px;
        background: rgb(var(--v-theme-background));
        overflow: hidden;
    }

    &__volume-divider {
        width: 1px;
        height: 16px;
        background: rgb(var(--v-theme-background-lighten-2));
    }

    &__volume-unavailable {
        padding: 4px 10px 4px;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 12px;
        line-height: 1.45;
    }

    &__sources {
        padding: 2px 0;
    }

    &__sources-toggle {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        min-height: 36px;
        padding: 6px 10px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: rgb(var(--v-theme-text));
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 0.15s ease;

        &:hover {
            background: rgba(var(--v-theme-text), 0.06);
        }

        &:focus-visible {
            outline: 2px solid rgb(var(--v-theme-primary));
            outline-offset: -2px;
        }
    }

    &__sources-toggle-left {
        display: flex;
        align-items: center;
        gap: 8px;
        color: rgb(var(--v-theme-text-darken-1));
    }

    &__sources-toggle-right {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }

    &__sources-current {
        max-width: 120px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 2px 8px;
        border-radius: 999px;
        background: rgb(var(--v-theme-background-lighten-2));
        color: rgb(var(--v-theme-text));
        font-size: 11px;
        font-weight: 500;
    }

    &__sources-spinner {
        color: rgb(var(--v-theme-primary));
    }

    &__sources-chevron {
        color: rgb(var(--v-theme-text-darken-2));
        transition: transform 0.2s ease;

        &--expanded {
            transform: rotate(180deg);
        }
    }

    &__sources-panel {
        padding: 6px 10px 4px;
    }

    &__sources-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;
    }

    &__source-tile {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        justify-content: center;
        gap: 3px;
        width: 100%;
        min-height: 52px;
        padding: 8px 10px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: rgb(var(--v-theme-background-lighten-2));
        color: rgb(var(--v-theme-text));
        text-align: left;
        cursor: pointer;
        transition: background-color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;

        &--full-row {
            grid-column: 1 / -1;
            flex-direction: row;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            min-height: 44px;
            padding: 8px 12px;
        }

        &:hover:not(:disabled) {
            background: rgb(var(--v-theme-background-lighten-3));
        }

        &:focus-visible {
            outline: 2px solid rgb(var(--v-theme-primary));
            outline-offset: 1px;
        }

        &:disabled {
            cursor: default;
            opacity: 0.48;
        }

        &--disconnected {
            opacity: 0.58;
        }

        &--selected {
            background: rgba(var(--v-theme-primary), 0.18);
            border-color: rgba(var(--v-theme-primary), 0.7);

            &:hover:not(:disabled) {
                background: rgba(var(--v-theme-primary), 0.24);
            }
        }
    }

    &__source-tile-inline-left,
    &__source-tile-inline-right,
    &__source-tile-label-wrap {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }

    &__source-tile-inline-right {
        flex-shrink: 0;
        gap: 8px;
    }

    &__source-tile-app-icon {
        flex-shrink: 0;
        color: rgb(var(--v-theme-text-darken-1));

        .remote-device-menu__source-tile--selected & {
            color: rgb(var(--v-theme-primary));
        }
    }

    &__source-tile-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        width: 100%;
    }

    &__source-tile-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 13px;
        font-weight: 600;
    }

    &__source-tile-check {
        flex-shrink: 0;
        color: rgb(var(--v-theme-primary));
    }

    &__source-tile-dot {
        flex-shrink: 0;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: rgb(var(--v-theme-text-darken-2));

        .remote-device-menu__source-tile--connected & {
            background: rgb(var(--v-theme-success));
        }
    }

    &__source-tile-state {
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 11px;
        line-height: 1.2;
    }

    &__source-signal {
        grid-column: 1 / -1;
        padding: 2px 4px;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 11px;
    }

    &__source-channels {
        grid-column: 1 / -1;
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        padding: 2px 0 4px;
    }

    &__source-channel-chip {
        padding: 4px 8px;
        border: 1px solid rgb(var(--v-theme-background-lighten-3));
        border-radius: 6px;
        background: rgb(var(--v-theme-background));
        color: rgb(var(--v-theme-text));
        font-size: 11px;
        cursor: pointer;
        transition: background-color 0.15s ease;

        &:hover:not(:disabled) {
            background: rgb(var(--v-theme-background-lighten-2));
        }

        &:disabled {
            cursor: default;
            opacity: 0.5;
        }
    }

    &__source-feedback {
        padding: 4px 10px 2px;
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 11px;
        line-height: 1.4;

        &--error {
            color: rgb(var(--v-theme-error-lighten-1));
        }
    }

    &__handoff-banner {
        padding: 4px 6px 6px;
    }

    &__disconnect {
        color: rgb(var(--v-theme-text-darken-1));
    }
}

.cast-mini-player {
    position: fixed;
    right: 20px;
    bottom: 20px;
    width: 356px;
    border-radius: 14px;
    background: rgb(var(--v-theme-background-lighten-1));
    color: rgb(var(--v-theme-text));
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.08);
    overflow: hidden;
    z-index: 1019;
    user-select: none;
    touch-action: none;
    view-transition-name: watch-mini-player;

    &--dragging {
        will-change: transform, opacity;
    }

    &--settling {
        transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
        @media (prefers-reduced-motion: reduce) {
            transition: opacity 0.16s ease;
        }
    }

    @include tablet-vertical {
        right: 14px;
        bottom: 14px;
        width: 320px;
    }

    @include smartphone-horizontal {
        right: 12px;
        bottom: 12px;
        width: 296px;
    }

    @include smartphone-vertical {
        left: 10px;
        right: 10px;
        bottom: calc(56px + env(safe-area-inset-bottom) + 10px);
        width: calc(100% - 20px);
        max-width: 420px;
        margin-left: auto;
        height: auto;
        border-radius: 14px;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.08);
        z-index: 1019;
    }

    &__header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 6px 8px 5px 12px;
        background: rgba(var(--v-theme-primary), 0.12);
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }

    &__device {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1;
        cursor: pointer;
    }

    &__cast-icon {
        flex-shrink: 0;
        color: rgb(var(--v-theme-primary));
    }

    &__device-name {
        font-size: 12px;
        font-weight: 700;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    &__status-badge {
        flex-shrink: 0;
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 10.5px;
        font-weight: 600;
    }

    &__header-actions {
        display: flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
    }

    &__icon-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border: none;
        border-radius: 50%;
        background: transparent;
        color: rgb(var(--v-theme-text-darken-1));
        cursor: pointer;
        transition: background-color 0.15s ease, color 0.15s ease;

        &:hover {
            background: rgba(255, 255, 255, 0.1);
            color: rgb(var(--v-theme-text));
        }

        &--active {
            color: rgb(var(--v-theme-primary));
            background: rgba(var(--v-theme-primary), 0.16);
        }
    }

    &__body {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 9px 10px 10px 12px;
        cursor: pointer;
        transition: background-color 0.15s ease;

        &:hover {
            background: rgb(var(--v-theme-background-lighten-2));
        }

        @include smartphone-vertical {
            height: 56px;
            gap: 8px;
            padding: 0 6px 0 10px;
        }
    }

    &__artwork {
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        width: 68px;
        height: 38px;
        border-radius: 6px;
        background: rgb(var(--v-theme-background));
        border: 1px solid rgba(255, 255, 255, 0.06);
        overflow: hidden;

        @include smartphone-vertical {
            width: 56px;
            height: 36px;
        }

        img {
            width: 100%;
            height: 100%;
            object-fit: cover;
        }
    }

    &__artwork-icon {
        color: rgb(var(--v-theme-text-darken-1));

        &--primary {
            color: rgb(var(--v-theme-primary));
        }
    }

    &__meta {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    &__title {
        font-size: 13px;
        font-weight: 700;
        line-height: 1.3;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    &__subtitle {
        color: rgb(var(--v-theme-text-darken-1));
        font-size: 11.5px;
        line-height: 1.25;
        font-variant-numeric: tabular-nums;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    &__controls {
        display: flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
    }

    &__ctrl-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        border: none;
        border-radius: 50%;
        background: transparent;
        color: rgb(var(--v-theme-text));
        cursor: pointer;
        transition: background-color 0.15s ease;

        &:hover:not(:disabled) {
            background: rgba(255, 255, 255, 0.1);
        }

        &:disabled {
            opacity: 0.4;
            cursor: default;
        }

        &--primary {
            width: 36px;
            height: 36px;
            background: rgba(255, 255, 255, 0.08);

            @include smartphone-vertical {
                background: transparent;
            }
        }

        &--desktop-only {
            @include smartphone-vertical {
                display: none;
            }
        }

        &--mobile-only {
            display: none;
        }
    }

    &__progress {
        height: 3px;
        background: rgba(255, 255, 255, 0.16);
    }

    &__mobile-progress {
        display: none;
    }

    &__progress-fill {
        height: 100%;
        background: rgb(var(--v-theme-primary));
        transition: width 0.25s linear;
    }
}
</style>
<style lang="scss">
// スマホ縦画面ではスクロールで画面外へ出た上部ヘッダーではなく、片手で届く下部シート位置へ固定表示する
.remote-device-menu-overlay--mobile-sheet {
    position: fixed !important;
    top: auto !important;
    left: 10px !important;
    right: 10px !important;
    bottom: calc(56px + env(safe-area-inset-bottom) + 10px) !important;
    width: calc(100vw - 20px) !important;
    max-width: 420px !important;
    margin: 0 auto !important;
    transform: none !important;

    .remote-device-menu {
        width: 100% !important;
        max-height: min(76dvh, 620px) !important;
        border-radius: 16px !important;
    }
}
</style>
