<template>
    <div class="route-container">
        <HeaderBar>
            <template #timetable-banner>
                <div ref="bannerTarget" class="timetable-banner-target"></div>
            </template>
            <!-- PC 版では HeaderBar 内に番組表コントロールを配置 -->
            <template #timetable-controls v-if="!isCompactControls">
                <div class="timetable-controls">
                    <!-- チャンネル種別セレクター -->
                    <v-select class="timetable-controls__channel-type" variant="outlined" density="compact" hide-details
                        :items="channelTypeItems" :model-value="selectedChannelTypeDisplay"
                        @update:model-value="onChannelTypeChange">
                    </v-select>
                    <!-- 日付セレクター -->
                    <div class="timetable-controls__date">
                        <v-btn variant="flat" icon size="small" :disabled="!canGoPreviousDatePreservingTime"
                            @click="goToPreviousDatePreservingTime">
                            <Icon icon="fluent:chevron-left-20-regular" width="20px" />
                        </v-btn>
                        <v-menu v-model="isDateMenuOpen" :close-on-content-click="false">
                            <template #activator="{ props }">
                                <v-btn variant="flat" class="timetable-controls__date-button" v-bind="props">
                                    {{ formattedSelectedDate }}
                                </v-btn>
                            </template>
                            <v-date-picker :model-value="selectedDateForPicker" color="primary"
                                :min="datePickerMinDate" :max="datePickerMaxDate"
                                :allowed-dates="isDateSelectable"
                                @update:model-value="onDatePickerChange">
                            </v-date-picker>
                        </v-menu>
                        <v-btn variant="flat" icon size="small" :disabled="!canGoNextDatePreservingTime"
                            @click="goToNextDatePreservingTime">
                            <Icon icon="fluent:chevron-right-20-regular" width="20px" />
                        </v-btn>
                    </div>
                    <!-- 時間セレクター -->
                    <v-select class="timetable-controls__time" variant="outlined" density="compact" hide-details
                        :items="timeItems" v-model="selectedTimeDisplay"
                        @update:model-value="onTimeChange">
                    </v-select>
                    <!-- 現在時刻に戻るボタン -->
                    <v-btn variant="flat" class="timetable-controls__now-button" icon
                        @click="goToCurrentTime"
                        v-ftooltip.bottom="'現在時刻に移動'">
                        <Icon icon="fluent:clock-20-regular" width="22px" />
                    </v-btn>
                    <!-- 設定ボタン -->
                    <v-btn variant="flat" class="timetable-controls__settings-button" icon
                        @click="isSettingsDialogOpen = true"
                        v-ftooltip.bottom="'番組表の表示設定'">
                        <Icon icon="fluent:settings-20-regular" width="22px" />
                    </v-btn>
                </div>
            </template>
        </HeaderBar>
        <main>
            <Navigation :icon-only="isNavigationIconOnly" />
            <div class="timetable-container" :class="{'timetable-container--loading': timetableStore.is_loading}">
                <v-progress-linear
                    v-if="timetableStore.is_loading"
                    class="timetable-loading-bar"
                    color="primary"
                    height="3"
                    indeterminate
                />
                <SPHeaderBar />
                <v-alert v-if="selectedChannelTypeDisplay === 'ネット' && timetableStore.source_errors.IPTV !== null"
                    class="mx-4 mt-3" type="error" variant="tonal" density="compact">
                    ネットテレビの番組表を取得できませんでした。{{ timetableStore.source_errors.IPTV }}
                    <template #append><v-btn size="small" variant="text" @click="timetableStore.fetchTimeTableData()">再試行</v-btn></template>
                </v-alert>
                <!-- スマホ/タブレット用コントロールバー -->
                <div class="timetable-controls-mobile" v-if="isCompactControls">
                    <div class="timetable-controls-mobile__inner">
                        <v-select class="timetable-controls-mobile__channel-type" variant="outlined" density="compact" hide-details
                            :items="channelTypeItems" :model-value="selectedChannelTypeDisplay"
                            @update:model-value="onChannelTypeChange">
                        </v-select>
                        <div class="timetable-controls-mobile__date">
                            <v-menu v-model="isDateMenuOpen" :close-on-content-click="false">
                                <template #activator="{ props }">
                                    <v-btn variant="flat" class="timetable-controls-mobile__date-button" size="small" v-bind="props">
                                        {{ formattedSelectedDate }}
                                    </v-btn>
                                </template>
                                <v-date-picker :model-value="selectedDateForPicker" color="primary"
                                    :min="datePickerMinDate" :max="datePickerMaxDate"
                                    :allowed-dates="isDateSelectable"
                                    @update:model-value="onDatePickerChange">
                                </v-date-picker>
                            </v-menu>
                        </div>
                        <v-select class="timetable-controls-mobile__time" variant="outlined" density="compact" hide-details
                            :items="timeItems" v-model="selectedTimeDisplay"
                            @update:model-value="onTimeChange">
                        </v-select>
                        <v-btn variant="flat" class="timetable-controls-mobile__now-button" icon size="small" @click="goToCurrentTime">
                            <Icon icon="fluent:clock-20-regular" width="18px" />
                        </v-btn>
                        <v-btn variant="flat" class="timetable-controls-mobile__settings-button" icon size="small"
                            @click="isSettingsDialogOpen = true">
                            <Icon icon="fluent:settings-20-regular" width="18px" />
                        </v-btn>
                    </div>
                </div>
                <GGuideCarousel :banner-target="bannerTarget" :channels="timetableStore.channels_data"
                    :enabled="settingsStore.settings.timetable_show_gguide"
                    :paused="isDrawerOpen || isNetworkProgramDialogOpen || isSettingsDialogOpen"
                    @loaded="gguideAssets = $event" @select-program="onSelectGGuideProgram"
                    @overlay-visible="isGGuideOverlayVisible = $event">
                    <!-- テレビの Gガイド同様、放送案内も番組表内に表示する。 -->
                    <!-- 番組表グリッド -->
                    <TimeTableGrid
                        ref="timetableGridRef"
                        :channels="timetableStore.channels_data"
                        :hasGGuideOverlay="isGGuideOverlayVisible"
                        :is36HourDisplay="timetableStore.is_36hour_display"
                        :canGoPreviousDay="canGoPreviousDay"
                        :canGoNextDay="canGoNextDay"
                        @time-slot-change="onTimeSlotChange"
                        @date-display-offset-change="onDateDisplayOffsetChange"
                        @show-program-detail="onShowProgramDetail"
                        @quick-reserve="onQuickReserve"
                        @go-to-next-day="goToNextDay"
                        @go-to-previous-day="goToPreviousDay"
                    />
                </GGuideCarousel>
            </div>
        </main>
        <!-- 番組表設定ダイアログ -->
        <TimeTableSettingsDialog v-model:isOpen="isSettingsDialogOpen" />
        <v-dialog v-model="isNetworkProgramDialogOpen" max-width="640">
            <v-card v-if="networkProgram !== null">
                <v-card-title class="d-flex justify-center pt-6 font-weight-bold">
                    <span v-html="ProgramUtils.decorateProgramInfo(networkProgram, 'title')"></span>
                </v-card-title>
                <v-card-text class="pt-2 pb-0 px-6">
                    <div class="text-text-darken-1 mb-3">{{ networkProgramChannel?.name }}・{{ networkProgramTimeText }}</div>
                    <div class="pb-4" v-html="ProgramUtils.decorateProgramInfo(networkProgram, 'description')"></div>
                    <v-alert type="info" variant="tonal" density="compact">
                        ネットテレビでは録画予約や録画の管理を利用できません。録画予約は放送波 (地デジ・BS・CS) のチャンネルでのみ利用できます。
                    </v-alert>
                </v-card-text>
                <v-card-actions class="pt-4 px-6 pb-6">
                    <v-spacer />
                    <v-btn variant="text" color="text" @click="isNetworkProgramDialogOpen = false">
                        <Icon icon="fluent:dismiss-16-filled" width="16px" /><span class="ml-1">閉じる</span>
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
        <!-- 番組詳細ドロワー (予約詳細ドロワーを流用) -->
        <ReservationDetailDrawer
            v-model="isDrawerOpen"
            :reservation="drawerReservation"
            :program="drawerProgram"
            :channel="drawerChannel"
            :isPastProgram="isDrawerProgramPast"
            :gguide-image="settingsStore.settings.timetable_show_gguide ? drawerGGuideImage : null"
            @added="onReservationAdded"
            @updated="onReservationUpdated"
            @deleted="onReservationDeleted"
        />
    </div>
</template>
<script lang="ts" setup>

import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import type { Dayjs } from 'dayjs';

import GGuideCarousel from '@/components/GGuideCarousel.vue';
import HeaderBar from '@/components/HeaderBar.vue';
import Navigation from '@/components/Navigation.vue';
import ReservationDetailDrawer from '@/components/Reservations/ReservationDetailDrawer.vue';
import TimeTableSettingsDialog from '@/components/Settings/TimeTableSettings.vue';
import SPHeaderBar from '@/components/SPHeaderBar.vue';
import TimeTableGrid from '@/components/TimeTable/TimeTableGrid.vue';
import Message from '@/message';
import { IChannel, ChannelTypePretty } from '@/services/Channels';
import { IGGuideCollectionAsset, IProgram, ITimeTableProgram } from '@/services/Programs';
import Reservations, { IReservation, IRecordSettings, IRecordSettingsDefault } from '@/services/Reservations';
import useServerSettingsStore from '@/stores/ServerSettingsStore';
import useSettingsStore from '@/stores/SettingsStore';
import useTimeTableStore, { CHANNEL_TYPE_DISPLAY_ORDER } from '@/stores/TimeTableStore';
import Utils, { dayjs, dayjsOriginal, ProgramUtils } from '@/utils';
import { channelTypePrettyToHash, extractDrawerSubTab, hashToChannelTypePretty } from '@/utils/TabHashUtils';


// ストア
const route = useRoute();
const router = useRouter();
const timetableStore = useTimeTableStore();

// コンポーネント参照
const timetableGridRef = ref<InstanceType<typeof TimeTableGrid> | null>(null);
const bannerTarget = ref<HTMLElement | null>(null);
const gguideAssets = ref<IGGuideCollectionAsset[]>([]);
const drawerGGuideImage = ref<IGGuideCollectionAsset | null>(null);
const isGGuideOverlayVisible = ref(false);
const settingsStore = useSettingsStore();

// サーバー設定（バックエンド種別の判定用）
const serverSettingsStore = useServerSettingsStore();
const serverSettings = computed(() => serverSettingsStore.server_settings);

// 共通の録画予約を利用できるバックエンドかどうか
// サーバー設定がまだ取得されていない場合は録画予約を有効にしない
// (デフォルト値が 'EDCB' のため、未取得状態で誤って true を返すと Mirakurun バックエンドでも予約操作が有効化されてしまう)
const isRecordingBackend = computed(() => serverSettingsStore.is_loaded === true && ['EDCB', 'EPGStation'].includes(serverSettings.value.general.backend));

// デフォルト録画設定のキャッシュ (初回 API 呼出時に取得され、以降はキャッシュから返される)
let defaultRecordSettingsCache: IRecordSettings | null = null;

/**
 * デフォルトの録画設定を取得する (キャッシュ付き)
 * EDCB バックエンドの場合は API からプリセットのデフォルト値を取得し、以降はキャッシュを返す
 * Mirakurun バックエンドの場合はハードコードされたフォールバック値を返す (プリセット API は EDCB 専用のため)
 * @returns デフォルトの録画設定
 */
async function getDefaultRecordSettings(): Promise<IRecordSettings> {

    // EDCB バックエンドでない場合は API を呼ばずにフォールバック値を返す
    // プリセット API は EDCB 専用のため、Mirakurun バックエンドで呼ぶとエラーになる
    if (serverSettings.value.general.backend !== 'EDCB') {
        return structuredClone(IRecordSettingsDefault);
    }
    if (defaultRecordSettingsCache !== null) {
        return structuredClone(defaultRecordSettingsCache);
    }

    // プリセット API から取得し、成功した場合のみキャッシュに保存する
    // API 失敗時はフォールバック値を返すが、キャッシュには保存しない
    // (EDCB が一時的にダウンしていた場合、復旧後に再取得できるようにするため)
    const presets = await Reservations.fetchRecordingPresets();
    if (presets !== null) {
        const defaultPreset = presets.presets.find(preset => preset.id === 0);
        if (defaultPreset) {
            defaultRecordSettingsCache = defaultPreset.record_settings;
            return structuredClone(defaultPreset.record_settings);
        }
    }
    return structuredClone(IRecordSettingsDefault);
}

// UI 状態
const isSettingsDialogOpen = ref(false);
const isDateMenuOpen = ref(false);

// ウィンドウリサイズ時にリアクティブに再計算をトリガーするためのカウンター
// window.innerWidth や window.matchMedia() の結果は Vue のリアクティブシステムでは追跡されないため、
// リサイズイベント発火時にこのカウンターをインクリメントし、computed がこの値を参照することで再計算をトリガーする
const windowResizeCounter = ref(0);

// リサイズイベントハンドラー (デバウンス処理付き)
let resizeDebounceTimerId: number | null = null;
const RESIZE_DEBOUNCE_MS = 100;
function onWindowResize() {
    // デバウンス処理: 連続したリサイズイベントを間引く
    if (resizeDebounceTimerId !== null) {
        clearTimeout(resizeDebounceTimerId);
    }
    resizeDebounceTimerId = window.setTimeout(() => {
        windowResizeCounter.value++;
        resizeDebounceTimerId = null;
    }, RESIZE_DEBOUNCE_MS);
}

// タブレット横画面は幅的に PC 版ヘッダーコントロールが収まるので、PC 版を使用する
const isCompactControls = computed(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _trigger = windowResizeCounter.value;
    return Utils.isSmartphoneVertical() ||
        Utils.isSmartphoneHorizontal() ||
        Utils.isTabletVertical();
});

// Navigation の icon-only 判定 (リサイズ対応)
const isNavigationIconOnly = computed(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _trigger = windowResizeCounter.value;
    return !Utils.isSmartphoneVertical();
});

// ストアの date_display_offset への参照を作成 (テンプレートでのアクセスを簡潔にするため)
// 36時間表示モード時にスクロール位置に応じて日付表示を切り替えるために使用
// 0: 選択日をそのまま表示, 1: 選択日 + 1日 (翌日) を表示
const dateDisplayOffset = computed(() => timetableStore.date_display_offset);

// ドロワー関連の状態
const isDrawerOpen = ref(false);
const drawerReservation = ref<IReservation | null>(null);
const drawerProgram = ref<IProgram | null>(null);
const drawerChannel = ref<IChannel | null>(null);
const isDrawerProgramPast = ref(false);
const isNetworkProgramDialogOpen = ref(false);
const networkProgram = ref<ITimeTableProgram | null>(null);
const networkProgramChannel = ref<IChannel | null>(null);

// ネットテレビ番組の放送時刻の表示用テキスト (28 時間表記を適用)
const networkProgramTimeText = computed(() => {
    if (networkProgram.value === null) return '';
    const start_time = dayjs(networkProgram.value.start_time);
    const end_time = dayjs(networkProgram.value.end_time);
    return Utils.apply28HourClock(`${start_time.format('YYYY/MM/DD (dd) HH:mm')} ～ ${end_time.format('HH:mm')}`);
});


// チャンネルタイプの選択肢
// ChannelsStore の channels_list_with_pinned に基づいて、実際に存在するチャンネルタイプのみを表示する
// ChannelTypePretty は表示名そのもの ('ピン留め', '地デジ', 'BS' など) なので、title と value は同じ値を使用する
const channelTypeItems = computed(() => {
    const items: { title: ChannelTypePretty; value: ChannelTypePretty }[] = [];
    const availableTypes = timetableStore.available_channel_types;

    // 表示順序に従って、利用可能なチャンネルタイプのみを追加
    for (const channelType of CHANNEL_TYPE_DISPLAY_ORDER) {
        if (availableTypes.has(channelType)) {
            items.push({ title: channelType, value: channelType });
        }
    }

    return items;
});

// 選択中のチャンネルタイプの表示用値 (変更は onChannelTypeChange からのみ行う)
const selectedChannelTypeDisplay = computed(() => timetableStore.selected_channel_type);

// 時間選択の選択肢 (4時間ごと)
const timeItems = computed(() => {
    const items: { title: string; value: number; props?: { disabled: boolean } }[] = [];
    const shouldDisableEarlyHours = timetableStore.is_36hour_display && dateDisplayOffset.value === 0;

    // 4時から28時 (翌4時) まで4時間ごと
    for (let hour = 4; hour <= 24; hour += 4) {
        const displayHour = hour;
        const isEarlyHour = hour <= 12;
        items.push({
            title: `${displayHour.toString().padStart(2, '0')}時`,
            value: hour,
            ...(shouldDisableEarlyHours && isEarlyHour ? { props: { disabled: true } } : {}),
        });
    }

    return items;
});

/**
 * 現在時刻に基づいて初期表示する時間帯を計算する
 * 4時間ごとのスロット (4, 8, 12, 16, 20, 24) のうち、現在時刻を含むスロットの開始時刻を返す
 * @returns 初期表示する時間帯 (4, 8, 12, 16, 20, 24 のいずれか)
 */
function getInitialTimeSlot(): number {
    const now = dayjs();
    // 28時間表記対応: 0〜3時は前日の 24〜27時として扱う
    let hour = now.hour();
    if (hour < 4) {
        hour += 24;  // 0時→24時, 1時→25時, ...
    }
    // 4時間ごとのスロットに丸める (4, 8, 12, 16, 20, 24)
    // 例: 14時 → Math.floor((14-4)/4)*4+4 = 12
    return Math.floor((hour - 4) / 4) * 4 + 4;
}

// 選択中の時間の表示用値 (現在時刻に基づいて初期化)
const selectedTimeDisplay = ref(getInitialTimeSlot());


// 選択中の日付のフォーマット表示
// 36時間表示モード時は、スクロール位置に応じてオフセットを加算して表示する
// これにより、28時間表記オン時は4時ライン、オフ時は0時ラインを超えたら翌日の日付が表示される
const formattedSelectedDate = computed(() => {
    const date = timetableStore.selected_date.add(dateDisplayOffset.value, 'day');
    const month = date.month() + 1;
    const day = date.date();
    const dayOfWeek = ['日', '月', '火', '水', '木', '金', '土'][date.day()];
    return `${month}/${day} (${dayOfWeek})`;
});

/**
 * JST の日付を、v-date-picker に渡す Date に変換する
 * v-date-picker は Date をブラウザのタイムゾーンの暦で扱うため、JST の年月日をブラウザのタイムゾーンの同じ年月日の 00:00 に載せ替える
 * 海外のブラウザでも、JST と同じ日付を選択済みとして表示させるため
 * @param date JST の日時
 * @returns ブラウザのタイムゾーンで同じ年月日の 00:00 を指す Date
 */
function toDatePickerDate(date: Dayjs): Date {
    return dayjsOriginal(date.format('YYYY-MM-DD')).toDate();
}

/**
 * v-date-picker から受け取った Date を、番組表の放送日の開始時刻 (JST の 04:00) に変換する
 * v-date-picker はブラウザのタイムゾーンの 00:00 を返すため、ブラウザのタイムゾーンでの年月日を読み取って JST の日付として扱う
 * @param value v-date-picker から受け取った Date
 * @returns 選択された日付の JST 04:00
 */
function fromDatePickerDate(value: Date): Dayjs {
    return dayjs(dayjsOriginal(value).format('YYYY-MM-DD[T04:00:00+09:00]'));
}

// v-date-picker 用の日付値 (変更は onDatePickerChange からのみ行う)
const selectedDateForPicker = computed(() => toDatePickerDate(timetableStore.selected_date));

// 前の日に移動できるか
// ストアの computed を使用 (36時間表示モード時の date_display_offset を考慮した判定)
const canGoPreviousDay = computed(() => timetableStore.can_go_previous_day);

// 次の日に移動できるか
// ストアの computed を使用 (36時間表示モード時の date_display_offset を考慮した判定)
const canGoNextDay = computed(() => timetableStore.can_go_next_day);

// 上部の日付移動ボタンは、36時間表示ページ内に移動先の日時が残っている場合にも押せるようにする
// 例: 5/1 20:00 から 5/2 20:00 への移動は、今日+明日の36時間ページ内スクロールだけで完結する
const canGoPreviousDatePreservingTime = computed(() => {
    return canGoPreviousDay.value || (timetableStore.is_36hour_display && dateDisplayOffset.value > 0);
});
const canGoNextDatePreservingTime = computed(() => {
    return canGoNextDay.value || timetableStore.is_36hour_display;
});

// v-date-picker 用の日付範囲制限
// 番組情報が存在する日付範囲のみ選択可能にする
// 番組表は04:00を境界として日付が切り替わるため、放送日ベースに変換してから比較する
const datePickerMinDate = computed(() => {
    if (timetableStore.date_range === null) return undefined;
    // v-date-picker は Date 型を受け付ける
    // earliest を放送日ベースに変換してから startOf('day') を適用
    const earliestBroadcastDate = timetableStore.getBroadcastDate(timetableStore.date_range.earliest);
    return toDatePickerDate(earliestBroadcastDate.startOf('day'));
});
const datePickerMaxDate = computed(() => {
    if (timetableStore.date_range === null) return undefined;
    // latest を放送日ベースに変換してから endOf('day') を適用
    // 例: latest が 2026-01-14T04:00:00 の場合、放送日は 1/13 なので 1/13 23:59:59 が最大日時
    const latestBroadcastDate = timetableStore.getBroadcastDate(timetableStore.date_range.latest);
    return dayjsOriginal(latestBroadcastDate.format('YYYY-MM-DD')).endOf('day').toDate();
});

/**
 * 日付ピッカーで選択可能かどうかを判定する
 * Vuetify の allowed-dates は (date: unknown) => boolean を期待するため、引数は unknown 型で受け取る
 * 番組表は04:00を境界として日付が切り替わるため、放送日ベースに変換してから比較する
 * @param date 日付 (Vuetify からは Date 型で渡される)
 * @returns 選択可能なら true
 */
function isDateSelectable(date: unknown): boolean {
    if (timetableStore.date_range === null) return false;
    // Vuetify の v-date-picker はブラウザのタイムゾーンの 00:00 を指す Date を渡してくるので、JST の同じ日付に変換する
    const targetDate = fromDatePickerDate(date as Date);
    // date_range を放送日ベースに変換してから比較
    const earliestBroadcastDate = timetableStore.getBroadcastDate(timetableStore.date_range.earliest);
    const latestBroadcastDate = timetableStore.getBroadcastDate(timetableStore.date_range.latest);
    return targetDate.isSameOrAfter(earliestBroadcastDate, 'day') &&
        targetDate.isSameOrBefore(latestBroadcastDate, 'day');
}

/**
 * チャンネルタイプ変更時のハンドラ
 */
function onChannelTypeChange(value: ChannelTypePretty): void {
    timetableStore.changeChannelType(value);
}

/**
 * 日付ピッカー変更時のハンドラ
 * v-date-picker は Date 型を返すため、境界で Dayjs に変換
 */
function onDatePickerChange(value: Date): void {
    isDateMenuOpen.value = false;
    timetableStore.changeDate(fromDatePickerDate(value));
}

/**
 * 時間変更時のハンドラ: 指定した時刻へスクロール
 */
function onTimeChange(hour: number | null): void {
    if (hour === null || timetableGridRef.value === null) return;
    timetableGridRef.value.scrollToHour(hour);
}

/**
 * 指定日時を含む放送日の開始時刻を取得する
 * 4:00 ちょうどは新しい放送日の先頭として扱い、0:00〜3:59 は前日の放送日に含める
 * @param targetTime 対象日時
 * @returns 対象日時を含む放送日の開始時刻
 */
function getBroadcastDayStartForTime(targetTime: Dayjs): Dayjs {
    let broadcastDayStart = targetTime.hour(4).minute(0).second(0).millisecond(0);
    if (targetTime.hour() < 4) {
        broadcastDayStart = broadcastDayStart.subtract(1, 'day');
    }
    return broadcastDayStart;
}

/**
 * 表示中の時間帯を維持したまま、上部日付コントロールの日付だけを前後に移動する
 * 36時間表示ページ内に移動先日時が含まれる場合は、データを取得し直さずにスクロールだけ行う
 * @param dayOffset 移動する日数 (前日は -1、翌日は 1)
 */
async function moveDatePreservingVisibleTime(dayOffset: -1 | 1): Promise<void> {
    // 番組表グリッドがまだマウントされていない場合は、現在の表示時刻を取得できない
    if (timetableGridRef.value === null) {
        return;
    }

    // まず現在のスクロール位置から、ユーザーが見ている表示上端の実日時を取得する
    // 時刻セレクターの値ではなく実際の scrollTop を基準にすることで、細かくスクロールした位置も維持できる
    const visibleStartTime = timetableGridRef.value.getVisibleStartTime();
    if (visibleStartTime === null) {
        return;
    }

    // 日付コントロールの左右ボタンは「日付だけを前後に切り替える」操作として扱う
    // そのため、現在表示している実日時に単純に1日を加減した日時を移動先にする
    const targetTime = visibleStartTime.add(dayOffset, 'day');

    // 36時間表示ページ内に移動先日時が含まれている場合は、API を再取得せず同じページ内でスクロールする
    // 例: 5/1 20:00 から 5/2 20:00 へ移動するケースは、5/1 の36時間表示ページ内で完結する
    if (timetableGridRef.value.scrollToDateTime(targetTime)) {
        return;
    }

    // 移動先日時が現在の番組表データ範囲外の場合は、その日時を含む放送日の番組表に切り替える
    // 0:00〜3:59 は前日の放送日として扱い、4:00 ちょうどは新しい放送日の先頭として扱う
    await timetableStore.changeDate(getBroadcastDayStartForTime(targetTime));
    await nextTick();

    // 日付変更によりコンポーネントが再生成されている可能性があるため、DOM 更新後に参照を確認する
    if (timetableGridRef.value === null) {
        return;
    }

    // 新しいページに目的時刻が含まれていれば、その時刻へ直接スクロールする
    // 通常表示ページでは多くのケースでここに入り、上部ボタンの「同じ時間帯を維持する」挙動になる
    const isScrolled = timetableGridRef.value.scrollToDateTime(targetTime);
    if (isScrolled) {
        return;
    }

    // 夜間の36時間表示では、当日の 4:00〜15:59 が表示範囲外になることがある
    // この場合も変更前の scrollTop を新しいページに持ち越すと別の時間帯が見えてしまうため、
    // 目的時刻に最も近い表示端へ明示的に寄せる
    const displayStartTime = timetableStore.getDisplayStartTime();
    if (targetTime.isBefore(displayStartTime)) {
        timetableGridRef.value.scrollToStart();
        return;
    }
    timetableGridRef.value.scrollToEnd();
}

/**
 * 表示中の時間帯を維持したまま、上部日付コントロールを前の日へ移動する
 */
async function goToPreviousDatePreservingTime(): Promise<void> {
    await moveDatePreservingVisibleTime(-1);
}

/**
 * 表示中の時間帯を維持したまま、上部日付コントロールを次の日へ移動する
 */
async function goToNextDatePreservingTime(): Promise<void> {
    await moveDatePreservingVisibleTime(1);
}

/**
 * 前の日へ移動
 * 日付変更後、番組表の末尾 (翌0時近辺) にスクロールして、時間的に連続した体験を提供
 */
async function goToPreviousDay(): Promise<void> {
    await timetableStore.goToPreviousDay();
    // データ更新後に DOM が更新されるのを待ってからスクロール
    await nextTick();
    if (timetableGridRef.value !== null) {
        timetableGridRef.value.scrollToEnd();
    }
}

/**
 * 次の日へ移動
 * 日付変更後、番組表の先頭 (4時) にスクロールして、時間的に連続した体験を提供
 */
async function goToNextDay(): Promise<void> {
    await timetableStore.goToNextDay();
    // データ更新後に DOM が更新されるのを待ってからスクロール
    await nextTick();
    if (timetableGridRef.value !== null) {
        timetableGridRef.value.scrollToStart();
    }
}

/**
 * 現在時刻に戻る
 */
async function goToCurrentTime(): Promise<void> {
    await timetableStore.goToCurrentTime();
    // データロード後に DOM が更新されるのを待ってからスクロール
    await nextTick();
    if (timetableGridRef.value !== null) {
        timetableGridRef.value.scrollToCurrentTime(true, true);
    }
}

/**
 * 表示中の時間帯変更時のハンドラ
 * スクロール位置から計算された現在表示中の時間帯を受け取り、時刻セレクターを更新
 * @param hour 現在表示中の時間帯 (4, 8, 12, 16, 20, 24 のいずれか)
 */
function onTimeSlotChange(hour: number): void {
    // 時刻セレクターの値を更新 (4時間ごとのスロットに丸める)
    const slotHour = Math.floor((hour - 4) / 4) * 4 + 4;
    // 4〜24 の範囲に収める
    const clampedSlot = Math.max(4, Math.min(24, slotHour));
    selectedTimeDisplay.value = clampedSlot;
}

/**
 * 日付表示オフセット変更時のハンドラ
 * 36時間表示モード時に、スクロール位置が日付境界を超えたかどうかに応じて
 * 日付表示を切り替えるために使用
 * また、ストアに保存することで「次の日」「前の日」の移動先日付の計算にも使用される
 * @param offset オフセット (0: 選択日, 1: 選択日 + 1日)
 */
function onDateDisplayOffsetChange(offset: number): void {
    timetableStore.setDateDisplayOffset(offset);
}

/**
 * 番組詳細表示時のハンドラ
 * 番組表から番組詳細ドロワーを開く
 * 予約がある場合は API から取得し、予約がない場合は mock の IReservation を作成して渡す
 * @param programId 番組 ID
 * @param channel 番組が属するチャンネル情報
 * @param program 番組情報
 */
async function onShowProgramDetail(programId: string, channel: IChannel, program: ITimeTableProgram,
    selectedImage?: IGGuideCollectionAsset): Promise<void> {

    // ネットテレビの番組は放送波の録画予約契約を持たないため、専用の予約ドロワーへ渡さない。
    if (channel.capabilities.recording === false || !('reservation' in program)) {
        networkProgram.value = program;
        networkProgramChannel.value = channel;
        isNetworkProgramDialogOpen.value = true;
        return;
    }

    // 過去番組かどうかを判定
    const endTime = dayjs(program.end_time);
    isDrawerProgramPast.value = endTime.isBefore(dayjs());
    // 詳細欄には通常比率の番組画像を表示し、横長の案内バナーは混ぜない。
    const image = selectedImage ?? gguideAssets.value.find(asset =>
        'gguide_image_id' in program && asset.id === program.gguide_image_id);
    drawerGGuideImage.value = image && image.width / image.height < 3 ? image : null;

    // 予約情報がある場合は、完全な IReservation を API から取得
    if (program.reservation !== null) {
        const reservation = await Reservations.fetchReservation(program.reservation.id);
        if (reservation !== null) {
            drawerReservation.value = reservation;
            drawerProgram.value = null;
            drawerChannel.value = null;
        } else {
            // 予約の完全な情報の取得に失敗したときは、ドロワーを開かずに失敗を通知する
            // 失敗を「予約なし」と同じ扱いにして mock を渡すと、実在する予約の番組で
            // 予約追加ボタン (id: -1 判定) が表示されてしまい、重複予約の原因になる
            Message.error('予約の情報を取得できませんでした。しばらく待ってから、もう一度お試しください。');
            return;
        }
    } else {
        // 予約がない場合は mock の IReservation を作成して渡す
        // id が -1 の場合は mock と判定され、予約追加ボタンが表示される
        drawerReservation.value = await createMockReservation(program, channel);
        drawerProgram.value = null;
        drawerChannel.value = null;
    }

    isDrawerOpen.value = true;
}

function onSelectGGuideProgram(selection: {
    asset: IGGuideCollectionAsset; program: ITimeTableProgram; channel: IChannel;
}): void {
    void onShowProgramDetail(selection.program.id, selection.channel, selection.program, selection.asset);
}

/**
 * 予約がない番組用に mock の IReservation を作成する
 * ReservationDetailDrawer で録画設定タブを表示し、設定をカスタマイズしてから予約追加できるようにするため
 * id が -1 の場合は mock と判定され、予約追加ボタンが表示される
 * @param program 番組情報
 * @param channel チャンネル情報
 * @returns mock の IReservation
 */
async function createMockReservation(program: ITimeTableProgram, channel: IChannel): Promise<IReservation> {
    return {
        id: -1,  // mock を示す特別な値 (ReservationDetailDrawer で判定に使用)
        channel: channel,
        program: program as IProgram,  // ITimeTableProgram は IProgram を継承している
        is_recording_in_progress: false,
        recording_availability: 'Full',
        comment: '',
        scheduled_recording_file_name: '',
        estimated_recording_file_size: 0,
        record_settings: await getDefaultRecordSettings(),
    };
}

/**
 * 予約追加完了時のハンドラ
 * 番組表データを再取得して最新の予約状態を反映する
 */
async function onReservationAdded(): Promise<void> {
    // 番組表データを再取得して予約状態を更新
    await timetableStore.fetchTimeTableData();
}

/**
 * 予約更新完了時のハンドラ
 */
async function onReservationUpdated(): Promise<void> {
    // 番組表データを再取得して予約状態を更新
    await timetableStore.fetchTimeTableData();
}

/**
 * 予約削除完了時のハンドラ
 */
async function onReservationDeleted(): Promise<void> {
    // 番組表データを再取得して予約状態を更新
    await timetableStore.fetchTimeTableData();
}

/**
 * クイック録画予約時のハンドラ
 * 番組セルの「録画予約」ボタンが押された時:
 * - 予約がない場合: デフォルト設定でワンクリック予約追加
 * - 既存予約がある場合: 予約の有効/無効を切り替え
 * @param programId 番組 ID
 * @param channel 番組が属するチャンネル情報
 * @param program 番組情報
 */
async function onQuickReserve(programId: string, channel: IChannel, program: ITimeTableProgram): Promise<void> {
    if (channel.capabilities.recording === false || !('reservation' in program)) {
        Message.warning('ネットテレビでは録画予約を利用できません。');
        return;
    }
    // 過去番組の場合は録画予約の追加・変更ができないことを通知する
    // 何も表示せずに無音で返すと、利用者はボタンが反応しない理由を理解できない
    const endTime = dayjs(program.end_time);
    if (endTime.isBefore(dayjs())) {
        Message.warning('過去の番組のため、録画予約を追加・変更できません。');
        return;
    }

    // 録画予約に対応するバックエンドを確認する
    if (isRecordingBackend.value === false) {
        Message.warning('録画予約機能は EDCB または EPGStation バックエンド選択時に利用できます。');
        return;
    }

    // EPGStation の予約は共通の詳細画面で、対象に対応する設定と取消を行う。
    if (serverSettings.value.general.backend === 'EPGStation' && program.reservation !== null) {
        await onShowProgramDetail(programId, channel, program);
        return;
    }

    // 予約がある場合は有効/無効を切り替え
    if (program.reservation !== null) {
        // 完全な予約情報を取得
        const reservation = await Reservations.fetchReservation(program.reservation.id);
        if (reservation === null) {
            // 取得失敗時に無音で返すと、利用者は切り替えが失敗した理由を理解できない
            Message.error('予約の情報を取得できませんでした。しばらく待ってから、もう一度お試しください。');
            return;
        }

        // 有効/無効を切り替え
        const newSettings = structuredClone(reservation.record_settings);
        newSettings.is_enabled = !newSettings.is_enabled;

        const result = await Reservations.updateReservation(reservation.id, newSettings);
        if (result !== null) {
            const message = newSettings.is_enabled
                ? '録画予約を有効にしました。\n番組開始時刻になると自動的に録画が開始されます。'
                : '録画予約を無効にしました。\n番組開始時刻までに再度予約を有効にしない限り、この番組は録画されません。';
            Message.success(message);
            // 番組表データを再取得して予約状態を更新
            await timetableStore.fetchTimeTableData();
        }
        return;
    }

    // 予約がない場合はデフォルト設定でワンクリック予約追加
    const defaultSettings = await getDefaultRecordSettings();
    const success = await Reservations.addReservation(programId, defaultSettings);
    if (success) {
        Message.success('録画予約を追加しました。');
        // 番組表データを再取得して予約状態を更新
        await timetableStore.fetchTimeTableData();
    }
}

function parseDateQueryParam(raw: unknown): Dayjs | null {
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
    const parsed = dayjs(`${raw}T04:00:00+09:00`);
    return parsed.isValid() ? parsed : null;
}

function getTodayBroadcastDateString(): string {
    const now = dayjs();
    const today = now.hour() < 4 ? now.subtract(1, 'day') : now;
    return today.format('YYYY-MM-DD');
}

// ライフサイクル
onMounted(async () => {
    // ウィンドウリサイズイベントリスナーを登録
    // 画面回転やウィンドウサイズ変更時に、レイアウト判定の再計算をトリガーする
    window.addEventListener('resize', onWindowResize);

    // サーバー設定を取得（バックエンド種別の判定用）
    await serverSettingsStore.fetchServerSettingsOnce();

    // 番組表データの初期ロード (URL の #hash / ?date= が指定されていれば優先する)
    const initialChannelType = hashToChannelTypePretty(route.hash);
    const initialDate = parseDateQueryParam(route.query.date);
    await timetableStore.initialLoad(initialChannelType, initialDate);

    if (timetableStore.selected_channel_type !== null) {
        const baseHash = channelTypePrettyToHash(timetableStore.selected_channel_type);
        const drawerTab = isDrawerOpen.value ? extractDrawerSubTab(route.hash) : null;
        const nextHash = drawerTab !== null ? `${baseHash}/${drawerTab}` : baseHash;
        if (route.hash !== nextHash) {
            router.replace({ query: route.query, hash: nextHash }).catch(() => {});
        }
    }
});

watch(() => timetableStore.selected_channel_type, (nextType) => {
    if (nextType === null || !timetableStore.is_initial_load_completed) return;
    const baseHash = channelTypePrettyToHash(nextType);
    const drawerTab = isDrawerOpen.value ? extractDrawerSubTab(route.hash) : null;
    const nextHash = drawerTab !== null ? `${baseHash}/${drawerTab}` : baseHash;
    if (route.hash !== nextHash) {
        router.replace({ query: route.query, hash: nextHash }).catch(() => {});
    }
});

watch(() => route.hash, (newHash) => {
    if (!timetableStore.is_initial_load_completed) return;
    const targetType = hashToChannelTypePretty(newHash);
    if (targetType !== null &&
        targetType !== timetableStore.selected_channel_type &&
        timetableStore.available_channel_types.has(targetType)) {
        timetableStore.changeChannelType(targetType);
    }
});

watch(() => route.query.date, (newDateParam) => {
    if (!timetableStore.is_initial_load_completed) return;
    const targetDate = parseDateQueryParam(newDateParam);
    if (targetDate !== null && !targetDate.isSame(timetableStore.selected_date, 'day')) {
        timetableStore.changeDate(targetDate);
    }
});

onUnmounted(() => {
    // ウィンドウリサイズイベントリスナーを解除
    window.removeEventListener('resize', onWindowResize);
    // デバウンスタイマーをクリア
    if (resizeDebounceTimerId !== null) {
        clearTimeout(resizeDebounceTimerId);
        resizeDebounceTimerId = null;
    }

    // ストアの状態をリセット
    timetableStore.reset();
});

// 日付が変更されたら、日付表示オフセットをリセットし、URL の ?date= クエリを同期する
// これにより、日付変更後はボタンに選択された日付が表示され、リロード・共有時にも日付が維持される
watch(() => timetableStore.selected_date, (newDate) => {
    timetableStore.setDateDisplayOffset(0);
    if (!timetableStore.is_initial_load_completed) return;
    const dateStr = newDate.format('YYYY-MM-DD');
    const isToday = dateStr === getTodayBroadcastDateString();
    const currentParam = typeof route.query.date === 'string' ? route.query.date : null;
    if (isToday) {
        if (currentParam !== null) {
            const nextQuery = { ...route.query };
            delete nextQuery.date;
            router.replace({ query: nextQuery, hash: route.hash }).catch(() => {});
        }
    } else if (currentParam !== dateStr) {
        router.replace({ query: { ...route.query, date: dateStr }, hash: route.hash }).catch(() => {});
    }
});

</script>
<style lang="scss">

:root {
    // REGZA 風の時刻スケール背景色
    // 彩度を抑えた淡い色味で、時刻の流れを表現
    // 深夜 (0-3時): 紫成分が抜けた群青から徐々に明るい青へ
    --timetable-time-scale-color-00: #2a4068;
    --timetable-time-scale-color-01: #325080;
    --timetable-time-scale-color-02: #3a5c90;
    --timetable-time-scale-color-03: #4268a0;
    // 朝 (4-7時): 青から青緑、緑へ
    --timetable-time-scale-color-04: #4a7aa0;
    --timetable-time-scale-color-05: #4d8898;
    --timetable-time-scale-color-06: #509690;
    --timetable-time-scale-color-07: #55a080;
    // 午前 (8-11時): 緑から黄緑へ (彩度・明度を抑えめに)
    --timetable-time-scale-color-08: #4c8860;
    --timetable-time-scale-color-09: #5c8a58;
    --timetable-time-scale-color-10: #6c8c52;
    --timetable-time-scale-color-11: #7a8c4c;
    // 昼 (12-15時): 落ち着いた黄緑からオリーブへ
    --timetable-time-scale-color-12: #7c8a48;
    --timetable-time-scale-color-13: #888848;
    --timetable-time-scale-color-14: #908248;
    --timetable-time-scale-color-15: #987a48;
    // 夕方 (16-19時): 黄土色からくすんだ茶色へ
    --timetable-time-scale-color-16: #987048;
    --timetable-time-scale-color-17: #906248;
    --timetable-time-scale-color-18: #80564c;
    --timetable-time-scale-color-19: #6c4a50;
    // 夜 (20-23時): 赤紫から紫へ
    --timetable-time-scale-color-20: #5c4058;
    --timetable-time-scale-color-21: #4c3a54;
    --timetable-time-scale-color-22: #3c3850;
    --timetable-time-scale-color-23: #30384c;

    // 番組がない領域の背景色
    --timetable-empty-cell-background: #616161;
}

</style>
<style lang="scss" scoped>

.timetable-container {
    display: flex;
    flex-direction: column;
    flex-grow: 1;
    position: relative;
    min-width: 0;
    min-height: 0;  // flex アイテムがオーバーフローしないように
    // 番組表はビューポート内でスクロールさせるため、高さを明示的に制限する
    // App.vue の main は min-height: 100% で拡大可能なため、ここで高さを制限しないとスクロールが効かない
    // ヘッダー (65px) と ナビゲーション幅は Navigation コンポーネント側で調整されている
    height: calc(100vh - 65px);
    height: calc(100dvh - 65px);  // iOS Safari 対応
    @include smartphone-horizontal {
        height: 100vh;
        height: 100dvh;
    }
    @include smartphone-vertical {
        // スマホ縦画面ではヘッダーなし + ボトムナビゲーションバー (56px) + safe-area
        height: calc(100vh - 56px - env(safe-area-inset-bottom));
        height: calc(100dvh - 56px - env(safe-area-inset-bottom));
    }
    background: rgb(var(--v-theme-background));

    &--loading {
        pointer-events: none;
    }
}

.timetable-loading-bar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 60;
}

// PC 版の番組表コントロール
.timetable-banner-target { width: 100%; height: 100%; }

.timetable-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-right: 16px;

    &__settings-button {
        width: 40px;
        height: 40px;
        min-width: 40px;
        background: rgb(var(--v-theme-background-lighten-1));
        border-radius: 8px;
    }

    &__channel-type {
        width: 120px;
        :deep(.v-field) {
            border-radius: 8px;
            background: rgb(var(--v-theme-background-lighten-1));
        }
        :deep(.v-field__input) {
            padding-top: 6px;
            padding-bottom: 6px;
            min-height: 40px;
        }
    }

    &__date {
        display: flex;
        align-items: center;
        gap: 4px;
        margin-left: -4px;
        margin-right: -4px;

        .v-btn {
            width: calc(var(--v-btn-height) + 8px) !important;
            height: calc(var(--v-btn-height) + 8px) !important;
        }

        // 無効状態のアイコンボタンのスタイル
        // 背景やホバー効果を完全に無効化し、アイコンのみを薄く表示
        :deep(.v-btn--disabled) {
            .v-btn__overlay {
                opacity: 0 !important;
            }
        }
    }

    &__date-button {
        position: relative;
        min-width: 90px;
        height: 40px;
        min-height: 40px;
        padding-top: 6px;
        padding-bottom: 6px;
        padding-left: 6px;
        padding-right: 6px;
        background: rgb(var(--v-theme-background-lighten-1));
        border-radius: 8px;
        font-size: 14px;
        line-height: 21px;
        --timetable-date-border-opacity: 0.26;
        --timetable-date-border-width: 1px;
        box-shadow: inset 0 0 0 var(--timetable-date-border-width) rgba(var(--v-theme-on-surface), var(--timetable-date-border-opacity));
        transition: box-shadow 250ms cubic-bezier(0.4, 0, 0.2, 1);

        @media (hover: hover) {
            &:hover {
                --timetable-date-border-opacity: 0.55;
            }
        }

        &:focus-visible,
        &[aria-expanded='true'] {
            --timetable-date-border-opacity: 1;
            --timetable-date-border-width: 2px;
        }

        :deep(.v-btn__overlay) {
            background: transparent !important;
            opacity: 0 !important;
        }
    }

    &__time {
        width: 90px;
        :deep(.v-field) {
            border-radius: 8px;
            background: rgb(var(--v-theme-background-lighten-1));
        }
        :deep(.v-field__input) {
            padding-top: 6px;
            padding-bottom: 6px;
            min-height: 40px;
        }
    }

    &__now-button {
        width: 40px;
        height: 40px;
        min-width: 40px;
        background: rgb(var(--v-theme-background-lighten-1));
        border-radius: 8px;
    }
}

// コンパクト表示向けの番組表コントロール
.timetable-controls-mobile {
    background: rgb(var(--v-theme-background-lighten-1));
    border-bottom: 1px solid rgb(var(--v-theme-background-lighten-2));
    @include tablet-vertical {
        border-left: 1px solid rgb(var(--v-theme-background-lighten-2));
    }
    @include smartphone-vertical {
        margin-top: 14px;
    }

    // 内側のコンテナ: 実際のコントロール要素を配置
    // タブレット縦画面・スマホ横画面では max-width を制限して右寄せ
    &__inner {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 10px 10px 12px;
        @include tablet-vertical {
            gap: 10px;
            padding-left: 16px;
            padding-right: 16px;
            padding-bottom: 10px;
        }
        @include smartphone-horizontal {
            gap: 10px;
            max-width: calc(100% - (210px - 60px));
            margin-left: auto;
            padding: 6px 10px 6px;
        }
        @include smartphone-horizontal-short {
            max-width: calc(100% - (190px - 56px));
        }
    }

    // 無効状態のアイコンボタンのスタイル
    // 背景やホバー効果を完全に無効化し、アイコンのみを薄く表示
    :deep(.v-btn--disabled) {
        background: transparent !important;
        opacity: 0.38;

        // ホバー時の背景も非表示
        &::before {
            display: none !important;
        }
        &:hover {
            background: transparent !important;
        }
    }

    &__channel-type {
        width: 88px;
        :deep(.v-field) {
            border-radius: 6px;
            background: rgb(var(--v-theme-background-lighten-1));
        }
        :deep(.v-field) {
            padding-right: 5px;
        }
        :deep(.v-field__input) {
            padding-top: 4px;
            padding-left: 12px;
            padding-bottom: 4px;
            min-height: 36px;
            font-size: 14px;
        }

        @include tablet-horizontal {
            width: 110px;
        }
        @include tablet-vertical {
            width: 110px;
        }
        @include smartphone-horizontal {
            width: 80px;
        }
    }

    &__settings-button {
        width: 34px;
        height: 34px;
        min-width: 34px;
        background: rgb(var(--v-theme-background-lighten-2));
        border-radius: 6px;

        @include tablet-horizontal {
            width: 36px;
            height: 36px;
            min-width: 36px;
        }
        @include tablet-vertical {
            width: 36px;
            height: 36px;
            min-width: 36px;
        }
    }

    &__now-button {
        width: 34px;
        height: 34px;
        min-width: 34px;
        background: rgb(var(--v-theme-background-lighten-2));
        border-radius: 6px;

        @include tablet-horizontal {
            width: 36px;
            height: 36px;
            min-width: 36px;
        }
        @include tablet-vertical {
            width: 36px;
            height: 36px;
            min-width: 36px;
        }
    }

    &__date {
        display: flex;
        align-items: center;
        gap: 2px;
    }

    &__date-button {
        position: relative;
        min-height: 36px;
        height: 36px;
        padding-top: 4px !important;
        padding-bottom: 4px !important;
        padding-left: 12px !important;
        padding-right: 12px !important;
        font-size: 14px;
        background: rgb(var(--v-theme-background-lighten-1));
        border-radius: 6px;
        line-height: 20px;
        --timetable-date-border-opacity: 0.26;
        --timetable-date-border-width: 1px;
        box-shadow: inset 0 0 0 var(--timetable-date-border-width) rgba(var(--v-theme-on-surface), var(--timetable-date-border-opacity));
        transition: box-shadow 250ms cubic-bezier(0.4, 0, 0.2, 1);

        @media (hover: hover) {
            &:hover {
                --timetable-date-border-opacity: 0.55;
            }
        }

        &:focus-visible,
        &[aria-expanded='true'] {
            --timetable-date-border-opacity: 1;
            --timetable-date-border-width: 2px;
        }

        :deep(.v-btn__overlay) {
            background: transparent !important;
            opacity: 0 !important;
        }

        @include tablet-vertical {
            width: 140px;
            justify-content: flex-start;
            flex-shrink: 0;
        }
        @include smartphone-horizontal {
            width: 140px;
            justify-content: flex-start;
            flex-shrink: 0;
        }
        @include smartphone-horizontal-short {
            width: 110px;
            justify-content: flex-start;
            flex-shrink: 0;
        }
    }

    &__time {
        width: 64px;
        :deep(.v-field) {
            border-radius: 6px;
            background: rgb(var(--v-theme-background-lighten-1));
        }
        :deep(.v-field) {
            padding-right: 5px;
        }
        :deep(.v-field__input) {
            padding-top: 4px;
            padding-left: 12px;
            padding-bottom: 4px;
            min-height: 36px;
            font-size: 14px;
        }

        @include tablet-vertical {
            max-width: 140px;
            flex-shrink: 0;
        }
        @include smartphone-horizontal {
            max-width: 140px;
            flex-shrink: 0;
        }
        @include smartphone-horizontal-short {
            max-width: 110px;
            flex-shrink: 0;
        }
    }
}

</style>
