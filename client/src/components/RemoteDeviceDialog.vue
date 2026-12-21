<template>
    <v-menu v-model="isOpen"
        :target="remoteDeviceActivatorElement ?? undefined" location="bottom end" :close-on-content-click="false"
        :persistent="isPinned" no-click-animation
        :offset="8" transition="fade-transition">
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
                    <div class="remote-device-menu__volume-row">
                        <span class="remote-device-menu__volume-label">音量</span>
                        <div class="remote-device-menu__volume-groups">
                            <v-btn icon size="small" density="comfortable" variant="text"
                                class="remote-device-menu__volume-mute"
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
} from '@/services/RemoteControl';
import {
    remoteDeviceActivatorElement,
    remoteDeviceMenuOpenRequest,
    selectedRemoteDeviceName,
} from '@/services/RemoteControlUI';
import { handoffCurrentPlaybackToDevice } from '@/services/RemoteHandoff';
import {
    TemporaryNHKHideAcknowledgement,
    TemporaryNHKHideGesture,
    type TemporaryNHKHideFeedback,
} from '@/services/RemoteNHKExclusion';
import Series from '@/services/Series';
import useSettingsStore from '@/stores/SettingsStore';

// 再生位置を補間するための更新間隔。テレビ側の State 送信は 5 秒周期なので、
// この間隔で基点からの経過時間を足し込んで進捗バーを滑らかに進める
const PLAYBACK_POSITION_INTERPOLATION_INTERVAL_MS = 250;
// シーク要求を送ってからテレビ側が新しい位置を報告するまで、楽観的に表示を保持する上限
const PENDING_SEEK_TIMEOUT_MS = 5000;
// シーク先と報告された位置がこの秒数以内なら、要求が反映されたとみなして楽観的表示をやめる。
// TS のキーフレーム単位でしか着地できないため、完全一致では待ち続けてしまう
const PENDING_SEEK_SETTLED_TOLERANCE_SECONDS = 5;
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

const DATA_BROADCAST_COLOR_KEYS: {key: Extract<RemoteDataBroadcastKey, 'blue' | 'red' | 'green' | 'yellow'>; label: string;}[] = [
    {key: 'blue', label: '青'},
    {key: 'red', label: '赤'},
    {key: 'green', label: '緑'},
    {key: 'yellow', label: '黄'},
];

const settingsStore = useSettingsStore();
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
    if (isOpen.value === false || deviceId === null || !artworkHash) return;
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
        if (isOpen.value === true && remoteDeviceActivatorElement.value !== null) {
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
    isHandoffInProgress.value = true;
    handoffInProgressDeviceId.value = device.device_id;
    settingsStore.settings.selected_remote_device_id = device.device_id;
    // 視聴画面 (TV Watch / Videos Watch) でブラウザが再生中の場合は、テレビの選択をそのまま
    // 「いま見ているものをテレビへ移す」動作 (ハンドオフ) にする。視聴画面以外では従来どおり、
    // 操作対象のテレビを選ぶだけの動作になる。
    // 送信に成功したら視聴画面から一覧ページへ遷移するため、それに合わせてメニューを閉じる
    void handoffCurrentPlaybackToDevice(device.device_id, route, router)
        .then((result) => {
            if (result === 'Success') isOpen.value = false;
        })
        .catch(() => undefined)
        .finally(() => {
            // 失敗または遷移しなかった場合は押せるように戻す (成功時は isOpen の監視で閉じている)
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

function stopPlaybackPositionInterpolation(): void {
    if (interpolationTimer !== null) {
        window.clearInterval(interpolationTimer);
        interpolationTimer = null;
    }
    playbackPositionAnchor.value = null;
    pendingSeek.value = null;
    isScrubbing.value = false;
}

function startPlaybackPositionInterpolation(): void {
    stopPlaybackPositionInterpolation();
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
    resetTemporaryNHKHide();
    resetSourceSelection();
    disconnectDeviceSubscription();
    stopPlaybackPositionInterpolation();
});

watch(selectedDeviceName, (deviceName) => {
    selectedRemoteDeviceName.value = deviceName;
}, {immediate: true});

// 投影ボタンから isOpen を直接変更した場合も含め、メニューの実際の開閉状態へ購読寿命を一致させる。
watch(isOpen, (visible) => {
    if (visible) {
        connectDeviceSubscription();
        // 初回表示では WebSocket の参加と同時に現在のスナップショットも取得し、手動更新を不要にする。
        void refreshDevices();
        // 進捗バーの補間もメニューが開いている間だけ動かす。閉じている間は誰も見ていない
        startPlaybackPositionInterpolation();
    } else {
        resetTemporaryNHKHide();
        resetSourceSelection();
        disconnectDeviceSubscription();
        stopPlaybackPositionInterpolation();
    }
});

watch(remoteDeviceMenuOpenRequest, () => {
    if (remoteDeviceActivatorElement.value !== null) isOpen.value = true;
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

    &__disconnect {
        color: rgb(var(--v-theme-text-darken-1));
    }
}
</style>
