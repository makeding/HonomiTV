<template>
    <div class="route-container">
        <HeaderBar />
        <main>
            <Navigation />
            <div class="channels-container channels-container--home" :class="{'channels-container--loading': is_loading}">
                <v-progress-linear
                    v-if="is_loading"
                    class="channels-loading-bar"
                    color="primary"
                    height="3"
                    indeterminate
                />
                <SPHeaderBar />
                <div class="channels-tab">
                    <div class="channels-tab__buttons" :style="{
                        '--active-tab-index': active_tab_index,
                    }">
                        <v-btn variant="flat" class="channels-tab__button"
                            v-for="([channels_type,], index) in Array.from(home_channels_list_with_pinned)" :key="channels_type"
                            @click="active_tab_index = index">
                            {{channels_type}}
                        </v-btn>
                        <div class="channels-tab__highlight"></div>
                    </div>
                </div>
                <Swiper class="channels-list" :space-between="32" :auto-height="true" :touch-start-prevent-default="false"
                    :observer="true" :observe-parents="true"
                    @swiper="swiper_instance = $event"
                    @slide-change="active_tab_index = $event.activeIndex"
                    @slide-change-transition-end="onSlideChangeTransitionEnd"
                    v-show="Array.from(home_channels_list_with_pinned).length > 0">
                    <SwiperSlide v-for="[channels_type, channels] in Array.from(home_channels_list_with_pinned)" :key="channels_type">
                        <div class="channels" :class="`channels--tab-${channels_type} channels--length-${channels.length}`">
                            <router-link v-ripple class="channel" draggable="false"
                                v-for="home_channel in channels" :key="home_channel.key"
                                :to="`/tv/watch/${home_channel.representative.display_channel_id}`">
                                <!-- 以下では Icon コンポーネントを使うとチャンネルが多いときに高負荷になるため、意図的に SVG を直書きしている -->
                                <div class="channel__broadcaster">
                                     <div class="channel__broadcaster-icon">
                                        <div class="ch-sprite" :class="{'channel-logo--iptv': home_channel.representative.type === 'IPTV'}" :chid="home_channel.representative.id">
                                            <img loading="lazy" :src="`${Utils.api_base_url}/channels/${home_channel.representative.id}/logo`">
                                        </div>
                                    </div>
                                    <div class="channel__broadcaster-content">
                                        <span class="channel__broadcaster-name">{{getHomeChannelDisplayName(home_channel)}}</span>
                                        <div class="channel__broadcaster-status">
                                            <div class="channel__broadcaster-status-force"
                                                :class="`channel__broadcaster-status-force--${ChannelUtils.getChannelForceType(home_channel.jikkyo_force)}`">
                                                <svg class="iconify iconify--fa-solid" width="10.5px" height="12px" viewBox="0 0 448 512">
                                                    <path fill="currentColor" d="M323.56 51.2c-20.8 19.3-39.58 39.59-56.22 59.97C240.08 73.62 206.28 35.53 168 0C69.74 91.17 0 209.96 0 281.6C0 408.85 100.29 512 224 512s224-103.15 224-230.4c0-53.27-51.98-163.14-124.44-230.4zm-19.47 340.65C282.43 407.01 255.72 416 226.86 416C154.71 416 96 368.26 96 290.75c0-38.61 24.31-72.63 72.79-130.75c6.93 7.98 98.83 125.34 98.83 125.34l58.63-66.88c4.14 6.85 7.91 13.55 11.27 19.97c27.35 52.19 15.81 118.97-33.43 153.42z"></path>
                                                </svg>
                                                <span class="ml-1">勢い:</span>
                                                <span class="ml-1">{{home_channel.jikkyo_force ?? '--'}}</span>
                                                <span style="margin-left: 3px;"> コメ/分</span>
                                            </div>
                                            <div class="channel__broadcaster-status-viewers">
                                                <svg class="iconify iconify--fa-solid" width="15.75px" height="14px" viewBox="0 0 576 512">
                                                    <path fill="currentColor" d="M572.52 241.4C518.29 135.59 410.93 64 288 64S57.68 135.64 3.48 241.41a32.35 32.35 0 0 0 0 29.19C57.71 376.41 165.07 448 288 448s230.32-71.64 284.52-177.41a32.35 32.35 0 0 0 0-29.19zM288 400a144 144 0 1 1 144-144a143.93 143.93 0 0 1-144 144zm0-240a95.31 95.31 0 0 0-25.31 3.79a47.85 47.85 0 0 1-66.9 66.9A95.78 95.78 0 1 0 288 160z"></path>
                                                </svg>
                                                <span class="ml-1">視聴数:</span>
                                                <span class="ml-1">{{home_channel.viewer_count ?? '--'}}</span>
                                            </div>
                                            <div class="channel__broadcaster-status-toru"
                                                :class="`channel__broadcaster-status-toru--${toruCountStore.getToruCountLevel(home_channel.representative.program_present?.id ?? null)}`">
                                                <svg class="iconify iconify--fluent" width="14px" height="14px" viewBox="0 0 16 16">
                                                    <path fill="currentColor" d="M5 1.5a.5.5 0 0 1 .5-.5h4a.5.5 0 0 1 0 1h-4a.5.5 0 0 1-.5-.5M7.5 15a6 6 0 1 0 0-12a6 6 0 0 0 0 12m0-10a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-1 0v-4a.5.5 0 0 1 .5-.5m4.953-2.358a.5.5 0 1 0-.707.707l1.403 1.403a.5.5 0 1 0 .707-.707z"></path>
                                                </svg>
                                                <span class="ml-1">{{toruCountStore.getToruCount(home_channel.representative.program_present?.id ?? null)?.count.toLocaleString() ?? '--'}}<span class="channel__broadcaster-status-toru-unit">トル</span></span>
                                            </div>
                                        </div>
                                    </div>
                                    <div class="channel__broadcaster-actions">
                                        <div class="channel__merged-channel-links"
                                            v-if="getHomeChannelAlternateChannels(home_channel).length > 0">
                                            <div v-ripple class="channel__merged-channel-link"
                                                v-for="merged_channel in getHomeChannelAlternateChannels(home_channel)"
                                                :key="merged_channel.id"
                                                v-ftooltip.bottom="`Ch: ${merged_channel.channel_number} ${merged_channel.name} を開く`"
                                                @click.prevent.stop="$router.push(`/tv/watch/${merged_channel.display_channel_id}`)"
                                                @mousedown.prevent.stop=""> <!-- ← 親要素の波紋が広がらないように -->
                                                <div class="ch-sprite" :chid="merged_channel.id">
                                                    <img loading="lazy" :class="{'channel-logo--iptv': merged_channel.type === 'IPTV'}" :src="`${Utils.api_base_url}/channels/${merged_channel.id}/logo`">
                                                </div>
                                            </div>
                                        </div>
                                        <div v-ripple class="channel__broadcaster-pin"
                                            v-ftooltip="isPinnedHomeChannel(home_channel) ? 'ピン留めを外す' : 'ピン留めする'"
                                            :class="{'channel__broadcaster-pin--pinned': isPinnedHomeChannel(home_channel)}"
                                            @click.prevent.stop="isPinnedHomeChannel(home_channel) ? removePinnedHomeChannel(home_channel) : addPinnedHomeChannel(home_channel)"
                                            @mousedown.prevent.stop=""> <!-- ← 親要素の波紋が広がらないように -->
                                            <svg class="iconify iconify--fluent" width="24px" height="24px" viewBox="0 0 20 20">
                                                <path fill="currentColor" d="M13.325 2.617a2 2 0 0 0-3.203.52l-1.73 3.459a1.5 1.5 0 0 1-.784.721l-3.59 1.436a1 1 0 0 0-.335 1.636L6.293 13L3 16.292V17h.707L7 13.706l2.61 2.61a1 1 0 0 0 1.636-.335l1.436-3.59a1.5 1.5 0 0 1 .722-.784l3.458-1.73a2 2 0 0 0 .52-3.203l-4.057-4.057Z"></path>
                                            </svg>
                                        </div>
                                    </div>
                                </div>
                                <div class="channel__program-present">
                                    <div class="channel__program-present-title-wrapper">
                                        <span class="channel__program-present-title"
                                            v-html="ProgramUtils.decorateProgramInfo(home_channel.representative.program_present, 'title', home_channel.representative.has_paid_program)"></span>
                                        <span class="channel__program-present-time">{{ProgramUtils.getProgramTime(home_channel.representative.program_present)}}</span>
                                    </div>
                                    <span class="channel__program-present-description"
                                          v-html="ProgramUtils.decorateProgramInfo(home_channel.representative.program_present, 'description')"></span>
                                </div>
                                <v-spacer></v-spacer>
                                <div class="channel__program-following">
                                    <div class="channel__program-following-title">
                                        <span class="channel__program-following-title-decorate">NEXT</span>
                                        <svg class="channel__program-following-title-icon iconify iconify--fluent" width="16px" height="16px" viewBox="0 0 20 20">
                                            <path fill="currentColor" d="M10.018 5.486a1 1 0 0 1 1.592-.806l5.88 4.311a1.25 1.25 0 0 1 0 2.017l-5.88 4.311a1 1 0 0 1-1.592-.806v-3.16L4.61 15.319a1 1 0 0 1-1.592-.806V5.486A1 1 0 0 1 4.61 4.68l5.408 3.966v-3.16Z"></path>
                                        </svg>
                                        <span class="channel__program-following-title-text"
                                              v-html="ProgramUtils.decorateProgramInfo(home_channel.representative.program_following, 'title', home_channel.representative.has_paid_program)"></span>
                                    </div>
                                    <span class="channel__program-following-time">{{ProgramUtils.getProgramTime(home_channel.representative.program_following)}}</span>
                                </div>
                                <div class="channel__progressbar">
                                    <div class="channel__progressbar-progress"
                                         :style="`width:${ProgramUtils.getProgramProgress(home_channel.representative.program_present)}%;`"></div>
                                </div>
                            </router-link>
                            <div class="pinned-container d-flex justify-center align-center w-100"
                                v-if="channels_type === 'ピン留め' && channels.length === 0">
                                <div class="d-flex justify-center align-center flex-column">
                                    <h2>ピン留めされているチャンネルが<br>ありません。</h2>
                                    <div class="mt-4 text-text-darken-1">各チャンネルの <Icon style="position: relative; bottom: -5px;" icon="fluent:pin-20-filled" width="22px" /> アイコンから、よくみる<br>チャンネルをこのタブにピン留めできます。</div>
                                    <div class="mt-2 text-text-darken-1">チャンネルをピン留めすると、<br>このタブが最初に表示されます。</div>
                                </div>
                            </div>
                            <div class="pinned-container d-flex justify-center align-center w-100"
                                v-if="channels_type === 'ネット' && channelsStore.is_iptv_loading">
                                <div class="d-flex justify-center align-center flex-column">
                                    <v-progress-circular indeterminate size="32" width="3" />
                                    <div class="mt-3 text-text-darken-1">ネットテレビのチャンネルを読み込んでいます。</div>
                                </div>
                            </div>
                            <div class="pinned-container d-flex justify-center align-center w-100"
                                v-else-if="channels_type === 'ネット' && channelsStore.source_errors.IPTV !== null">
                                <div class="d-flex justify-center align-center flex-column">
                                    <h2>ネットテレビのチャンネルを更新できませんでした。</h2>
                                    <div class="mt-2 text-text-darken-1">{{ channelsStore.source_errors.IPTV }}</div>
                                    <div v-if="channels.length > 0" class="mt-2 text-text-darken-1">前回取得したチャンネルを表示しています。</div>
                                    <v-btn class="mt-4" variant="flat" :loading="is_network_retrying" :disabled="is_network_retrying" @click="retryNetworkChannels">再試行</v-btn>
                                </div>
                            </div>
                        </div>
                    </SwiperSlide>
                </Swiper>
                <div class="channels-list pinned-container d-flex justify-center align-center w-100" style="flex-grow: 1;"
                    v-if="Array.from(home_channels_list_with_pinned).length === 0">
                    <div class="d-flex justify-center align-center flex-column">
                        <h2>視聴可能なチャンネルが<br class="d-sm-none">ありません。</h2>
                        <div class="mt-4 text-text-darken-1">前回チャンネルスキャンしたときに<br class="d-sm-none">受信可能なチャンネルを見つけられませんでした。</div>
                        <div class="mt-1 text-text-darken-1">再度チャンネルスキャンを行ってください。</div>
                    </div>
                </div>
            </div>
        </main>
        <div v-ripple class="floating-button" @click="$router.push('/timetable/')">
            <div class="floating-button__content">
                <Icon class="floating-button__icon" icon="fluent:calendar-20-regular" width="26px" />
                <div class="floating-button__text">番組表</div>
            </div>
        </div>
    </div>
</template>
<script lang="ts">

import { mapStores } from 'pinia';
import { Swiper as SwiperClass } from 'swiper';
import { Swiper, SwiperSlide } from 'swiper/vue';
import 'swiper/css';
import { defineComponent } from 'vue';

import type { ChannelTypePretty, ILiveChannel } from '@/services/Channels';

import HeaderBar from '@/components/HeaderBar.vue';
import Navigation from '@/components/Navigation.vue';
import SPHeaderBar from '@/components/SPHeaderBar.vue';
import Message from '@/message';
import useChannelsStore from '@/stores/ChannelsStore';
import useServerSettingsStore from '@/stores/ServerSettingsStore';
import useSettingsStore from '@/stores/SettingsStore';
import useToruCountStore from '@/stores/ToruCountStore';
import Utils, { ChannelUtils, ProgramUtils, dayjs } from '@/utils';
import { channelTypePrettyToHash, hashToChannelTypePretty } from '@/utils/TabHashUtils';

interface HomeChannel {
    key: string;
    representative: ILiveChannel;
    channels: ILiveChannel[];
    jikkyo_force: number | null;
    viewer_count: number | null;
}

export default defineComponent({
    name: 'TV-Home',
    components: {
        SPHeaderBar,
        HeaderBar,
        Navigation,
        Swiper,
        SwiperSlide,
    },
    data() {
        return {

            // ユーティリティをテンプレートで使えるように
            Utils: Object.freeze(Utils),
            ChannelUtils: Object.freeze(ChannelUtils),
            ProgramUtils: Object.freeze(ProgramUtils),
            Message: Object.freeze(Message),

            // 現在アクティブなタブ
            active_tab_index: 0 as number,

            // Swiper のインスタンス
            swiper_instance: null as SwiperClass | null,

            // スクロールイベントを解除するための AbortController
            scroll_abort_controller: new AbortController(),

            // 各タブのスクロール位置を保存するオブジェクト
            tab_scroll_positions: {} as Record<number, number>,

            // Swiper のアニメーション中かどうか
            is_swiper_transitioning: false,

            // ローディング中かどうか
            is_loading: true,

            is_network_retrying: false,
        };
    },
    computed: {
        ...mapStores(useChannelsStore, useServerSettingsStore, useSettingsStore, useToruCountStore),

        // ホーム画面専用に、同じ現在番組を放送している地デジチャンネルを1枚のカードにまとめる
        // ChannelsStore 側を変更すると視聴画面のサイドバーなどにも影響してしまうため、この画面だけで合成する
        home_channels_list_with_pinned(): Map<ChannelTypePretty, HomeChannel[]> {
            const home_channels_list_with_pinned = new Map<ChannelTypePretty, HomeChannel[]>();

            for (const [channels_type, channels] of this.channelsStore.channels_list_with_pinned) {
                home_channels_list_with_pinned.set(channels_type, this.buildHomeChannels(channels));
            }

            return home_channels_list_with_pinned;
        },
        activeChannelType(): ChannelTypePretty | null {
            return Array.from(this.home_channels_list_with_pinned.keys())[this.active_tab_index] ?? null;
        },
    },
    watch: {
        active_tab_index(newIndex: number, oldIndex: number) {
            // Swiper アニメーション開始
            this.is_swiper_transitioning = true;

            // 前のタブのスクロール位置を保存
            if (oldIndex !== undefined) {
                this.tab_scroll_positions[oldIndex] = window.scrollY;
            }

            // content-visibility: auto の指定の関係でうまく計算されないことがある Swiper の autoHeight を強制的に再計算する
            this.swiper_instance?.updateAutoHeight();
            // 現在なアクティブなタブを Swiper 側に随時反映する
            // ローディング中のみスライドアニメーションを実行せずに即座に切り替える
            this.swiper_instance?.slideTo(this.active_tab_index, this.is_loading === true ? 0 : undefined);

            if (this.is_loading === false) {
                this.syncHashFromActiveTab();
            }
        },
        '$route.hash'(newHash: string) {
            this.applyTabFromHash(newHash);
        },
        home_channels_list_with_pinned() {
            this.$nextTick(() => {
                this.swiper_instance?.updateAutoHeight();
            });
        },
    },
    // 開始時に実行
    async mounted() {

        const hasExplicitHashTab = this.applyTabFromHash(this.$route.hash);

        // ピン留めされているチャンネルがないなら、タブを地デジタブに切り替える
        // ピン留めができる事を示唆するためにピン留めタブ自体は残す
        if (!hasExplicitHashTab && this.settingsStore.settings.pinned_channel_ids.length === 0) {
            this.active_tab_index = 1;
        }

        // チャンネル情報の 30 秒周期更新を ChannelsStore の共有ポーラーで購読する (視聴中との重複や非表示タブでの無駄更新を防ぐ)
        this.channelsStore.acquireAutoRefresh();

        // サーバー設定とチャンネル情報を更新 (初回)
        // サーバー設定の優先地域は、同一番組としてまとめた地デジ局の代表チャンネル選択に使う
        // チャンネル表示をサーバー設定やネットテレビの遅延で待たせない。
        // 優先地域の設定は到着後の代表局選択にだけ反映される。
        this.serverSettingsStore.fetchServerSettingsOnce().catch((error) => {
            console.warn('[TV-Home] Failed to fetch server settings:', error);
        });
        await this.channelsStore.update();

        // 更新後のタブ構成に対して URL の #hash を再適用する
        const appliedHashAfterUpdate = this.applyTabFromHash(this.$route.hash);

        // この時点でピン留めされているチャンネルがないなら、タブを地デジタブに切り替える
        // ピン留めされているチャンネル自体はあるが、現在放送されていないため表示できない場合に備える
        if (!appliedHashAfterUpdate && this.home_channels_list_with_pinned.get('ピン留め')?.length === 0) {
            this.active_tab_index = 1;
        }

        // content-visibility: auto の指定の関係でうまく計算されないことがある Swiper の autoHeight を強制的に再計算する
        this.swiper_instance?.updateAutoHeight();

        // スクロール位置のみ保存する (スクロールごとの updateAutoHeight() は強制同期レイアウトになるため呼ばない)
        window.addEventListener('scroll', () => {
            // 現在のタブのスクロール位置を常に保存しておく
            // ただし、Swiper のアニメーション中は更新しない（意図しない位置更新を防ぐため）
            if (!this.is_swiper_transitioning) {
                this.tab_scroll_positions[this.active_tab_index] = window.scrollY;
            }
        }, { passive: true, signal: this.scroll_abort_controller.signal });

        // チャンネル情報の更新が終わったタイミングでローディング状態を解除する
        await Utils.sleep(0.01);  // 少し待たないとタブのハイライトがアニメーションされてしまう
        this.is_loading = false;
        this.syncHashFromActiveTab();
    },
    // 終了前に実行
    beforeUnmount() {

        // 共有ポーラーの購読を解除する
        this.channelsStore.releaseAutoRefresh();

        // スクロールイベントを解除する
        this.scroll_abort_controller.abort();
        this.scroll_abort_controller = new AbortController();
    },
    methods: {

        applyTabFromHash(hash: string): boolean {
            const targetType = hashToChannelTypePretty(hash);
            if (targetType === null) return false;
            const keys = Array.from(this.home_channels_list_with_pinned.keys());
            const targetIndex = keys.indexOf(targetType);
            if (targetIndex < 0) return false;
            if (this.active_tab_index !== targetIndex) {
                this.active_tab_index = targetIndex;
            }
            return true;
        },

        syncHashFromActiveTab(): void {
            const activeType = this.activeChannelType;
            if (activeType === null) return;
            const nextHash = channelTypePrettyToHash(activeType);
            if (this.$route.hash !== nextHash) {
                this.$router.replace({ query: this.$route.query, hash: nextHash }).catch(() => {});
            }
        },

        // Swiper のスライド切り替えアニメーション完了後に新しいタブのスクロール位置を復元
        onSlideChangeTransitionEnd() {
            window.scrollTo(0, this.tab_scroll_positions[this.active_tab_index] || 0);
            this.is_swiper_transitioning = false;
        },

        // ホーム画面に表示するチャンネルカードのリストを生成する
        // 同じ現在番組を放送している地デジチャンネルは1つのカードにまとめ、その他は単独カードのまま表示する
        buildHomeChannels(channels: ILiveChannel[]): HomeChannel[] {
            const home_channels: HomeChannel[] = [];
            const merged_home_channels = new Map<string, HomeChannel[]>();

            for (const channel of channels) {
                const merge_base_key = this.getHomeChannelMergeBaseKey(channel);

                // 結合対象でないチャンネルは、元のチャンネル単位でそのまま1枚のカードにする
                if (merge_base_key === null) {
                    home_channels.push(this.createHomeChannel(`channel:${channel.id}`, channel));
                    continue;
                }

                const same_time_home_channels = merged_home_channels.get(merge_base_key) ?? [];
                const merged_home_channel = same_time_home_channels.find((home_channel) => {
                    return this.canMergeHomeChannel(home_channel, channel);
                });

                // 既に同じ現在番組のカードが存在する場合は、そのカードへチャンネルを追加する
                if (merged_home_channel !== undefined) {
                    this.appendHomeChannel(merged_home_channel, channel);
                    continue;
                }

                // 最初に見つかったチャンネルを代表チャンネルとして使う
                // 既存の並び順を維持することで、実況勢い順ソートやチャンネル番号順ソートの結果を崩さない
                const home_channel = this.createHomeChannel(`${merge_base_key}\u0000${channel.id}`, channel);
                same_time_home_channels.push(home_channel);
                merged_home_channels.set(merge_base_key, same_time_home_channels);
                home_channels.push(home_channel);
            }

            return home_channels;
        },

        // ホーム画面用のチャンネルカードを作成する
        createHomeChannel(key: string, channel: ILiveChannel): HomeChannel {
            return {
                key,
                representative: channel,
                channels: [channel],
                jikkyo_force: channel.jikkyo_force,
                viewer_count: channel.viewer_count,
            };
        },

        // 既存のホーム画面用チャンネルカードに、同一扱いするチャンネルを追加する
        appendHomeChannel(home_channel: HomeChannel, channel: ILiveChannel) {
            home_channel.channels.push(channel);
            home_channel.representative = this.selectHomeChannelRepresentative(home_channel.channels);
            if (home_channel.viewer_count !== null && channel.viewer_count !== null) {
                home_channel.viewer_count += channel.viewer_count;
            } else {
                home_channel.viewer_count = null;
            }

            // 同一番組の重複チャンネルでは同じ実況勢いが返るケースが多い
            // 合算すると二重計上に見えてしまうため、表示値は最大値に留める
            if (channel.jikkyo_force !== null) {
                home_channel.jikkyo_force = Math.max(home_channel.jikkyo_force ?? 0, channel.jikkyo_force);
            }
        },

        // ホーム画面用の代表チャンネルを選択する
        // 同一番組を放送している系列局をまとめる場合でも、視聴時にはなるべくローカルで受信できる局へ遷移させる
        selectHomeChannelRepresentative(channels: ILiveChannel[]): ILiveChannel {
            const preferred_terrestrial_region = this.serverSettingsStore.server_settings.tv.preferred_terrestrial_region;

            // サーバー設定の優先地域が設定されている場合は、その地域を含むチャンネルを最優先にする
            // Config().tv.preferred_terrestrial_region と同じ意図で、枝番や実況勢い順より受信地域を優先する
            if (this.serverSettingsStore.is_loaded === true && preferred_terrestrial_region !== null) {
                const preferred_channel = channels.find((channel) => {
                    return channel.terrestrial_regions?.some((region) => region === preferred_terrestrial_region) === true;
                });
                if (preferred_channel !== undefined) {
                    return preferred_channel;
                }
            }

            // 優先地域が未設定または未取得の場合でも、この画面では関西・大阪の地上波をローカル側として扱う
            // 東京局が先に並んだ合成カードから東京側へ飛んでしまうと、遠方局を選局することになりやすいため
            const fallback_preferred_regions = ['大阪府', '滋賀県', '京都府', '兵庫県', '奈良県', '和歌山県'];
            const fallback_preferred_channel = channels.find((channel) => {
                return channel.terrestrial_regions?.some((region) => fallback_preferred_regions.includes(region)) === true;
            });
            if (fallback_preferred_channel !== undefined) {
                return fallback_preferred_channel;
            }

            // どちらにも該当しなければ、従来通り最初に見つかったチャンネルを代表にする
            return channels[0];
        },

        // ホーム画面でチャンネルをまとめるための基礎キーを生成する
        getHomeChannelMergeBaseKey(channel: ILiveChannel): string | null {

            // 地デジ以外は同名番組が並んでいても放送エリア違いの重複ではないため対象外にする
            if (channel.type !== 'GR') {
                return null;
            }

            // 番組情報がない場合は、同一番組か判断できないためまとめない
            if (channel.program_present === null) {
                return null;
            }

            // 独立局間で同時放送される購入番組も合成対象に含めるため、局名から推測した放送系列はキーに含めない
            // 実際に同じ番組かどうかは、canMergeHomeChannel() で放送時間とタイトルの両方から判定する
            return 'GR';
        },

        // 既存のホーム画面用チャンネルカードに、指定チャンネルを同一番組としてまとめられるか
        canMergeHomeChannel(home_channel: HomeChannel, channel: ILiveChannel): boolean {
            return home_channel.channels.some((home_channel_member) => {
                return this.isSameHomeChannelProgramTime(home_channel_member, channel) &&
                    this.isSameHomeChannelProgramTitle(home_channel_member, channel);
            });
        },

        // ホーム画面の合成カード向けに、2つのチャンネルの現在番組が同じ放送時間帯か判定する
        isSameHomeChannelProgramTime(first_channel: ILiveChannel, second_channel: ILiveChannel): boolean {
            if (first_channel.program_present === null || second_channel.program_present === null) {
                return false;
            }

            const first_start_time = dayjs(first_channel.program_present.start_time).valueOf();
            const first_end_time = dayjs(first_channel.program_present.end_time).valueOf();
            const second_start_time = dayjs(second_channel.program_present.start_time).valueOf();
            const second_end_time = dayjs(second_channel.program_present.end_time).valueOf();

            // 局ごとに直前のローカル枠の切り方が異なると、同じ番組でも開始時刻と番組長が数分ずれることがある
            // そのため時刻の完全一致ではなく、長い方の番組枠に対して80% 以上の時間が重なっているかを判定する
            const overlap_duration = Math.max(0, Math.min(first_end_time, second_end_time) - Math.max(first_start_time, second_start_time));
            const longer_duration = Math.max(first_end_time - first_start_time, second_end_time - second_start_time);
            return longer_duration > 0 && overlap_duration / longer_duration >= 0.8;
        },

        // ホーム画面の合成カード向けに、2つのチャンネルの現在番組タイトルが同一番組相当か判定する
        isSameHomeChannelProgramTitle(first_channel: ILiveChannel, second_channel: ILiveChannel): boolean {
            if (first_channel.program_present === null || second_channel.program_present === null) {
                return false;
            }

            const first_title = this.normalizeProgramTitleForHomeChannelMerge(first_channel.program_present.title);
            const second_title = this.normalizeProgramTitleForHomeChannelMerge(second_channel.program_present.title);
            if (first_title.length === 0 || second_title.length === 0) {
                return false;
            }
            if (first_title === second_title) {
                return true;
            }

            // 局によって「ぽかぽか」と「ぽかぽかーリング最強決定戦...」のように、
            // 片方だけがサブタイトルを本文側へ展開することがあるため、4文字以上の前方一致は同一番組として扱う
            const shorter_title_length = Math.min(first_title.length, second_title.length);
            if (shorter_title_length >= 4 &&
                (first_title.startsWith(second_title) || second_title.startsWith(first_title))) {
                return true;
            }

            // 表記揺れや局ごとの追加文字が少数に留まる場合は、編集距離に基づく一致率が80% 以上なら同一番組として扱う
            return this.calculateHomeChannelProgramTitleSimilarity(first_title, second_title) >= 0.8;
        },

        // ホーム画面の同一番組判定向けに番組タイトルを正規化する
        // 放送局ごとの EPG で番組フラグやサブタイトルだけが揺れるケースがあるため、同じ番組枠と見なせる主タイトルに寄せる
        normalizeProgramTitleForHomeChannelMerge(title: string): string {
            let normalized_title = title.normalize('NFKC');

            // サブタイトルの角括弧まで消すと番組名の意味を失うため、ProgramUtils が定義する ARIB 番組付属情報だけを除去する
            for (const pattern of ProgramUtils.getEnclosedCharactersRemovalPatterns()) {
                normalized_title = normalized_title.replace(pattern, '');
            }

            return normalized_title
                .replace(/\s+/g, '')
                .trim();
        },

        // 2つの正規化済み番組タイトルがどの程度一致するかを算出する
        calculateHomeChannelProgramTitleSimilarity(first_title: string, second_title: string): number {
            const first_characters = Array.from(first_title);
            const second_characters = Array.from(second_title);
            const longer_title_length = Math.max(first_characters.length, second_characters.length);
            if (longer_title_length === 0) {
                return 1;
            }

            // タイトルは通常数十文字程度のため、直前の1行だけを保持する Levenshtein 距離で十分軽量に比較できる
            let previous_distances = second_characters.map((_, index) => index + 1);
            previous_distances.unshift(0);

            for (let first_index = 0; first_index < first_characters.length; first_index++) {
                const current_distances = [first_index + 1];
                for (let second_index = 0; second_index < second_characters.length; second_index++) {
                    const substitution_cost = first_characters[first_index] === second_characters[second_index] ? 0 : 1;
                    current_distances.push(Math.min(
                        current_distances[second_index] + 1,
                        previous_distances[second_index + 1] + 1,
                        previous_distances[second_index] + substitution_cost,
                    ));
                }
                previous_distances = current_distances;
            }

            const edit_distance = previous_distances[second_characters.length];
            return 1 - edit_distance / longer_title_length;
        },

        // ホーム画面のカードに表示するチャンネル名を取得する
        getHomeChannelDisplayName(home_channel: HomeChannel): string {
            const channel = home_channel.representative;
            return channel.type === 'IPTV' ? channel.name : `Ch: ${channel.channel_number} ${channel.name}`;
        },

        // ホーム画面の合成カード内に表示する、代表チャンネル以外のチャンネルを取得する
        getHomeChannelAlternateChannels(home_channel: HomeChannel): ILiveChannel[] {
            return home_channel.channels.filter((channel) => channel.id !== home_channel.representative.id);
        },

        // ホーム画面のチャンネルカードをピン留めする
        addPinnedHomeChannel(home_channel: HomeChannel) {
            const channel = this.isPinnedChannel(home_channel.representative) === false
                ? home_channel.representative
                : home_channel.channels.find((candidate) => !this.isPinnedChannel(candidate)) ?? home_channel.representative;

            // ピン留めするチャンネルの ID リストに追加 (保存は自動で行われる)
            // UI に変更を反映するため、意図的に指定チャンネルの ID が追加された配列を新しく作り再代入している
            this.settingsStore.settings.pinned_channel_ids = [...this.settingsStore.settings.pinned_channel_ids, channel.id];

            // ピン留めしたチャンネルを通知
            Message.show(`${channel.name}をピン留めしました。`);
        },

        // ホーム画面のチャンネルカードをピン留めから外す
        removePinnedHomeChannel(home_channel: HomeChannel) {
            const home_channel_ids = new Set(home_channel.channels.map((channel) => channel.id));

            // ピン留めするチャンネルの ID リストから削除 (保存は自動で行われる)
            // UI に変更を反映するため、意図的に指定チャンネルカードに含まれる ID が削除された配列を新しく作り再代入している
            this.settingsStore.settings.pinned_channel_ids = this.settingsStore.settings.pinned_channel_ids.filter((id) => {
                return !home_channel_ids.has(id);
            });

            // この時点でピン留めされているチャンネルがないなら、タブを地デジタブに切り替える
            if (this.home_channels_list_with_pinned.get('ピン留め')?.length === 0) {
                this.active_tab_index = 1;
            }

            // ピン留めを外したチャンネルを通知
            Message.show(`${this.getHomeChannelDisplayName(home_channel)}のピン留めを外しました。`);
        },

        // ホーム画面のチャンネルカードがピン留めされているか
        isPinnedHomeChannel(home_channel: HomeChannel): boolean {
            return home_channel.channels.some((channel) => this.isPinnedChannel(channel));
        },

        // チャンネルがピン留めされているか
        isPinnedChannel(channel: ILiveChannel): boolean {
            return this.settingsStore.settings.pinned_channel_ids.includes(channel.id);
        },

        async retryNetworkChannels() {
            if (this.is_network_retrying) return;
            this.is_network_retrying = true;
            try {
                await this.channelsStore.update(true, 'Jellyfin');
            } finally {
                this.is_network_retrying = false;
            }
        }
    }
});

</script>
<style lang="scss" scoped>

.channels-container {
    display: flex;
    flex-direction: column;
    position: relative;
    width: 100%;
    min-width: 0;  // magic!
    margin-left: 21px;
    margin-right: 21px;
    @include smartphone-vertical {
        margin-left: 0px;
        margin-right: 0px;
    }

    .channels-loading-bar {
        position: sticky;
        top: 65px;
        z-index: 20;
        @include smartphone-horizontal {
            top: 0px;
        }
        @include smartphone-vertical {
            top: 0px;
        }
    }

    .channels-tab,
    .channels-list {
        opacity: 1;
        transition: opacity 0.2s;
    }

    &--loading {
        .channels-tab,
        .channels-list {
            opacity: 0;
        }

        // ローディング中はタブのハイライトのアニメーションを無効にする
        .channels-tab__highlight {
            transition: none !important;
        }
    }

    // レスポンシブに変化する各要素の高さを定義
    // 実装上一部の要素の height を 100dvh から自分以外の要素の高さを引く形で実装しなければならないため、CSS 変数にまとめている
    --header-height: 65px;
    --channels-tab-height: 68px;
    --channels-list-padding-bottom: 20px;
    --bottom-navigation-height: 0px;
    @include smartphone-horizontal {
        --header-height: 0px;
        --channels-tab-height: 54px;
        --channels-list-padding-bottom: 12px;
        --bottom-navigation-height: 0px;
    }
    @include smartphone-vertical {
        --header-height: 0px;
        --channels-tab-height: 64px;
        --channels-list-padding-bottom: 12px;
        --bottom-navigation-height: 56px;
    }

    .channels-tab {
        --channels-tab-padding-bottom: 12px;
        display: flex;
        align-items: center;
        position: sticky;
        flex: none;
        top: 65px;
        height: var(--channels-tab-height);
        padding-top: 5px;
        padding-bottom: var(--channels-tab-padding-bottom);
        background: rgb(var(--v-theme-background));
        box-sizing: border-box;
        z-index: 5;

        // 下線を引く
        background: linear-gradient(
            to bottom,
            rgb(var(--v-theme-background)) calc(100% - calc(var(--channels-tab-padding-bottom) + 3px)),
            rgb(var(--v-theme-background-lighten-1))
                calc(100% - calc(var(--channels-tab-padding-bottom) + 3px))
                calc(100% - var(--channels-tab-padding-bottom)),
            rgb(var(--v-theme-background)) calc(100% - 12px)
        );

        @include smartphone-horizontal {
            top: 0px;
            padding-top: 0px;
            --channels-tab-padding-bottom: 8px;
        }
        @include smartphone-vertical {
            top: 0px;
            padding-top: 0px;
            --channels-tab-padding-bottom: 10px;
        }

        .channels-tab__buttons {
            // スクロール領域の可視幅ではなく、ボタンと同じ幅でハイライトを配置する。
            // タブが収まりきらない場合も、選択位置と下線の位置を一致させる。
            --channel-tab-width: 98px;
            @include smartphone-vertical {
                --channel-tab-width: 90px;
            }
            display: flex;
            position: relative;
            align-items: center;
            max-width: 100%;
            height: 100%;
            margin-left: auto;
            margin-right: auto;
            overflow-x: auto;
            overflow-y: clip;

            .channels-tab__button {
                display: flex;
                align-items: center;
                justify-content: center;
                flex: 0 0 var(--channel-tab-width);
                width: var(--channel-tab-width);
                height: 100%;
                padding: 0;
                border-radius: 2.5px;
                color: rgb(var(--v-theme-text)) !important;
                background-color: transparent !important;
                font-size: 16px;
                letter-spacing: 0.0892857143em !important;
                text-transform: none;
                cursor: pointer;
                @include smartphone-horizontal {
                    font-size: 15px;
                }
                @include smartphone-vertical {
                    font-size: 15px;
                }
            }

            .channels-tab__highlight {
                position: absolute;
                left: 0;
                bottom: 0;
                width: var(--channel-tab-width);
                height: 3px;
                background: rgb(var(--v-theme-primary));
                transition: transform 0.3s cubic-bezier(0.25, 0.8, 0.5, 1);
                transform: translateX(calc(100% * var(--active-tab-index, 0)));
                will-change: transform;
            }
        }
    }

    .channels-list {
        width: 100%;
        // タブとボトムナビゲーション分の高さを引き、スクロールバーが出るよう 1px 足す
        min-height: calc(100% - var(--channels-tab-height) + var(--bottom-navigation-height) + 1px);
        padding-bottom: var(--channels-list-padding-bottom);
        background: transparent !important;
        overflow: hidden;

        @include smartphone-vertical {
            min-height: calc(100% - 54px - var(--channels-tab-height) + var(--bottom-navigation-height) + 1px);
            padding-left: 8px;
            padding-right: 8px;
        }

        .swiper-slide {
            display: flex;
            flex-direction: column;
            // 空・失敗時もスライド全体を覆い、隣のタブのカードや進捗バーを透過させない。
            background: rgb(var(--v-theme-background));
            min-height: calc(100vh - var(--header-height) - var(--channels-tab-height) - var(--channels-list-padding-bottom) - var(--bottom-navigation-height));
            min-height: calc(100dvh - var(--header-height) - var(--channels-tab-height) - var(--channels-list-padding-bottom) - var(--bottom-navigation-height));
        }

        .channels {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(365px, 1fr));
            grid-row-gap: 12px;
            grid-column-gap: 16px;
            justify-content: center;
            // 背後を通過する別のタブのアニメーションが写らないようにするのに必要
            background: rgb(var(--v-theme-background));
            // will-change を入れておく事で、アニメーションが GPU で処理される
            will-change: transform;

            @include tablet-vertical {
                display: flex;
                flex-direction: column;
                justify-content: flex-start;
                grid-row-gap: 10px;
            }
            @include smartphone-horizontal {
                display: flex;
                flex-direction: column;
                justify-content: flex-start;
                grid-row-gap: 8px;
            }
            @include smartphone-vertical {
                display: flex;
                flex-direction: column;
                justify-content: flex-start;
                grid-row-gap: 10px;
            }

            // チャンネルリストでの content-visibility: auto; はちょっと描画上の副作用もあるので、
            // パフォーマンス向上が顕著なスマホ・タブレット (タッチデバイス) のみに適用する
            @media (hover: none) {
                content-visibility: auto;
            }

            // 1630px 以上で幅を 445px に固定
            @media (min-width: 1630px) {
                grid-template-columns: repeat(auto-fit, 445px);
            }

            // ピン留めされているチャンネルがないとき
            &.channels--length-0.channels--tab-ピン留め {
                display: flex;
                justify-content: center !important;
                flex-grow: 1;
            }

            // カードが横いっぱいに表示されてしまうのを回避する
            // チャンネルリストにチャンネルが1つしか表示されていないとき
            &.channels--length-1 {
                // 2列
                @media (min-width: 1008px) {
                    // 16px は余白の幅のこと
                    margin-right: calc((((100% - (16px * 1)) / 2) * 1) + (16px * 1));  // もう1つ分のカード幅を埋める
                }
                // 3列でカード幅が自動
                @media (min-width: 1389px) {
                    margin-right: calc((((100% - (16px * 2)) / 3) * 2) + (16px * 2));  // もう2つ分のカード幅を埋める
                }
                // 3列でカード幅が 445px
                @media (min-width: 1630px) {
                    margin-right: calc((445px * 2) + (16px * 2));  // もう2つ分のカード幅を埋める
                }
                // 4列でカード幅が 445px
                @media (min-width: 2090px) {
                    margin-right: calc((445px * 3) + (16px * 3));  // もう3つ分のカード幅を埋める
                }
            }
            // チャンネルリストにチャンネルが2つしか表示されていないとき
            &.channels--length-2 {
                // 3列でカード幅が自動
                @media (min-width: 1389px) {
                    margin-right: calc((((100% - (16px * 2)) / 3) * 1) + (16px * 1));  // もう1つ分のカード幅を埋める
                }
                // 3列でカード幅が 445px
                @media (min-width: 1630px) {
                    margin-right: calc(445px + 16px);  // もう1つ分のカード幅を埋める
                }
                // 4列でカード幅が 445px
                @media (min-width: 2090px) {
                    margin-right: calc((445px * 2) + (16px * 2));  // もう2つ分のカード幅を埋める
                }
            }
            // チャンネルリストにチャンネルが3つしか表示されていないとき
            &.channels--length-3 {
                // 4列でカード幅が 445px
                @media (min-width: 2090px) {
                    margin-right: calc(445px + 16px);  // もう1つ分のカード幅を埋める
                }
            }

            .channel {
                display: flex;
                flex-direction: column;
                position: relative;
                height: 270px;
                padding: 18px 20px;
                padding-bottom: 19px;
                border-radius: 14px;
                color: rgb(var(--v-theme-text));
                background: rgb(var(--v-theme-background-lighten-1));
                transition: background-color 0.15s;
                overflow: hidden;  // progressbar を切り抜くために必要
                text-decoration: none;
                user-select: none;
                box-sizing: border-box;
                cursor: pointer;
                // content-visibility: auto; を付与するだけでスマホでの描画パフォーマンスが大幅に向上する
                content-visibility: auto;
                contain-intrinsic-height: auto 233px;

                // 1列表示
                @media (max-width: 1007.9px) {
                    height: auto;
                }
                @include tablet-vertical {
                    padding: 14px 16px;
                    padding-top: 12px;
                    height: auto;
                    border-radius: 11px;
                    contain-intrinsic-height: auto 162.25px;
                }
                @include smartphone-horizontal {
                    padding: 12px 14px;
                    padding-top: 10px;
                    height: auto;
                    border-radius: 11px;
                    contain-intrinsic-height: auto 125px;
                }
                @include smartphone-vertical {
                    padding: 12px 14px;
                    padding-top: 10px;
                    height: auto;
                    border-radius: 11px;
                    contain-intrinsic-height: auto 162.25px;
                }

                &:hover {
                    background: rgb(var(--v-theme-background-lighten-2));
                }
                // タッチデバイスで hover を無効にする
                @media (hover: none) {
                    &:hover {
                        background: rgb(var(--v-theme-background-lighten-1));
                    }
                }

                .channel__broadcaster {
                    display: flex;
                    position: relative;
                    min-height: 44px;
                    @include tablet-vertical {
                        min-height: 40px;
                    }
                    @include smartphone-horizontal {
                        min-height: 29px;
                    }
                    @include smartphone-vertical {
                        min-height: 40px;
                    }

                    &-icon {
                        display: inline-block;
                        flex-shrink: 0;
                        --ch-sprite-width: 80;
                        --ch-sprite-height: 44;
                        --ch-sprite-border-radius: 5;
                        width: calc(var(--ch-sprite-width) * 1px);
                        height: calc(var(--ch-sprite-height) * 1px);
                        border-radius: calc(var(--ch-sprite-border-radius) * 1px);
                        // 読み込まれるまでのアイコンの背景
                        background: linear-gradient(150deg, rgb(var(--v-theme-gray)), rgb(var(--v-theme-background-lighten-2)));
                        object-fit: cover;
                        @include tablet-vertical {
                            --ch-sprite-width: 69;
                            --ch-sprite-height: 40;
                            --ch-sprite-border-radius: 4;
                        }
                        @include smartphone-horizontal {
                            --ch-sprite-width: 54;
                            --ch-sprite-height: 29;
                            --ch-sprite-border-radius: 4;
                        }
                        @include smartphone-vertical {
                            --ch-sprite-width: 69;
                            --ch-sprite-height: 40;
                            --ch-sprite-border-radius: 4;
                        }
                    }

                    &-content {
                        display: flex;
                        flex-direction: column;
                        margin-left: 16px;
                        width: 100%;
                        min-width: 0;
                        @include tablet-vertical {
                            margin-left: 14px;
                        }
                        @include smartphone-horizontal {
                            align-items: center;
                            flex-direction: row;
                            margin-left: 12px;
                            margin-right: 6px;
                        }
                        @include smartphone-vertical {
                            margin-left: 14px;
                        }
                    }

                    &-name {
                        flex-shrink: 0;
                        padding-right: 104px;
                        font-size: 18px;
                        overflow: hidden;
                        white-space: nowrap;
                        text-overflow: ellipsis;
                        @include tablet-vertical {
                            padding-right: 92px;
                            font-size: 15.5px;
                        }
                        @include smartphone-horizontal {
                            padding-right: 72px;
                            font-size: 15px;
                            margin-right: 8px;
                        }
                        @include smartphone-vertical {
                            padding-right: 92px;
                            font-size: 15.5px;
                        }
                    }

                    &-status {
                        display: grid;
                        grid-template-columns: max-content max-content;
                        column-gap: 8px;
                        position: relative;
                        top: -1.5px;
                        flex-shrink: 0;
                        align-items: center;
                        // 勢いを1行目、視聴数と予約数を2行目に置き、未取得時も同じ領域を確保する
                        min-height: 3em;
                        margin-top: 2px;
                        font-size: 12px;
                        color: rgb(var(--v-theme-text-darken-1));
                        @include tablet-vertical {
                            margin-top: 2px;
                            font-size: 11px;
                        }
                        @include smartphone-horizontal {
                            margin-top: 3px;
                            margin-left: auto;
                            font-size: 12px;
                        }
                        @include smartphone-vertical {
                            margin-top: 2px;
                            font-size: 11px;
                        }

                        &-force, &-viewers, &-toru {
                            display: flex;
                            align-items: center;
                            white-space: nowrap;
                        }

                        // 単位の「トル」は、数値とベースラインを揃えたまま少し小さく表示する
                        &-toru-unit {
                            margin-left: 3px;
                            font-size: 0.85em;
                        }

                        &-force {
                            grid-column: 1 / -1;
                            @include smartphone-horizontal {
                                span:nth-child(2), span:nth-child(4) {
                                    display: none;
                                }
                            }
                        }

                        &-force--festival, &-toru--festival {
                            color: #E7556E;
                        }
                        &-force--so-many, &-toru--so-many {
                            color: #E76B55;
                        }
                        &-force--many, &-toru--many {
                            color: #E7A355;
                        }
                    }

                    &-actions {
                        display: flex;
                        align-items: flex-start;
                        column-gap: 6px;
                        position: absolute;
                        top: 0;
                        right: -5px;
                        @include smartphone-horizontal {
                            column-gap: 4px;
                            right: -3px;
                        }
                    }

                    .channel__merged-channel-links {
                        display: flex;
                        flex-shrink: 0;
                        align-items: center;
                        column-gap: 4px;
                    }

                    .channel__merged-channel-link {
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        flex-shrink: 0;
                        position: relative;
                        --ch-sprite-width: 54;
                        --ch-sprite-height: 30;
                        --ch-sprite-border-radius: 5;
                        overflow: hidden;
                        background: linear-gradient(150deg, rgb(var(--v-theme-gray)), rgb(var(--v-theme-background-lighten-2)));
                        transition: opacity 0.15s ease, transform 0.15s ease;
                        @include tablet-vertical {
                            --ch-sprite-width: 48;
                            --ch-sprite-height: 28;
                        }
                        @include smartphone-horizontal {
                            --ch-sprite-width: 42;
                            --ch-sprite-height: 23;
                            --ch-sprite-border-radius: 4;
                        }
                        @include smartphone-vertical {
                            --ch-sprite-width: 48;
                            --ch-sprite-height: 28;
                        }

                        width: calc(var(--ch-sprite-width) * 1px);
                        height: calc(var(--ch-sprite-height) * 1px);
                        border-radius: calc(var(--ch-sprite-border-radius) * 1px);

                        &:hover {
                            opacity: 0.86;
                            transform: translateY(-1px);
                        }
                    }

                    &-pin {
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        flex-shrink: 0;
                        position: relative;
                        top: -5px;
                        width: 34px;
                        height: 34px;
                        padding: 4px;
                        color: rgb(var(--v-theme-text-darken-1));
                        border-radius: 50%;
                        transition: color 0.15s ease, background-color 0.15s ease;
                        user-select: none;
                        @include smartphone-horizontal {
                            top: -1px;
                        }

                        &:before {
                            content: "";
                            position: absolute;
                            top: 0;
                            left: 0;
                            right: 0;
                            bottom: 0;
                            border-radius: inherit;
                            background-color: currentColor;
                            color: inherit;
                            opacity: 0;
                            transition: opacity 0.2s cubic-bezier(0.4, 0, 0.6, 1);
                            pointer-events: none;
                        }
                        &:hover {
                            color: rgb(var(--v-theme-text));
                            &:before {
                                opacity: 0.15;
                            }
                        }
                        &--pinned {
                            color: rgb(var(--v-theme-primary));
                            &:hover{
                                color: rgb(var(--v-theme-primary-lighten-1));
                            }
                            @include smartphone-horizontal {
                                color: rgb(var(--v-theme-secondary-lighten-2));
                                &:hover{
                                    color: rgb(var(--v-theme-secondary-lighten-3));
                                }
                            }
                            @include smartphone-vertical {
                                color: rgb(var(--v-theme-secondary-lighten-2));
                                &:hover{
                                    color: rgb(var(--v-theme-secondary-lighten-3));
                                }
                            }
                        }
                    }
                }

                .channel__program-present {
                    display: flex;
                    flex-direction: column;

                    &-title-wrapper {
                        margin-top: 14px;

                        @include tablet-vertical {
                            display: flex;
                            flex-direction: column;
                            margin-top: 8px;
                        }
                        @include smartphone-horizontal {
                            display: flex;
                            align-items: center;
                            margin-top: 8px;
                        }
                        @include smartphone-vertical {
                            display: flex;
                            flex-direction: column;
                            margin-top: 8px;
                        }
                    }

                    &-title {
                        display: -webkit-box;
                        font-size: 16px;
                        font-weight: 700;
                        font-feature-settings: "palt" 1;  // 文字詰め
                        letter-spacing: 0.07em;  // 字間を少し空ける
                        overflow: hidden;
                        -webkit-line-clamp: 2;  // 2行までに制限
                        -webkit-box-orient: vertical;
                        @include tablet-vertical {
                            font-size: 14px;
                        }
                        @include smartphone-horizontal {
                            display: block;
                            font-size: 14px;
                            white-space: nowrap;
                            text-overflow: ellipsis;
                        }
                        @include smartphone-vertical {
                            display: block;
                            font-size: 14px;
                            white-space: nowrap;
                            text-overflow: ellipsis;
                        }
                    }

                    &-time {
                        margin-top: 4px;
                        color: rgb(var(--v-theme-text-darken-1));
                        font-size: 13.5px;
                        @include tablet-vertical {
                            flex-shrink: 0;
                            margin-top: 2px;
                            font-size: 13px;
                        }
                        @include smartphone-horizontal {
                            flex-shrink: 0;
                            margin-top: 0px;
                            margin-left: auto;
                            padding-left: 10px;
                            font-size: 12px;
                        }
                        @include smartphone-horizontal-short {
                            font-size: 11px;
                            padding-left: 6px;
                        }
                        @include smartphone-vertical {
                            flex-shrink: 0;
                            margin-top: 1px;
                            font-size: 12px;
                        }
                    }

                    &-description {
                        display: -webkit-box;
                        margin-top: 6px;
                        color: rgb(var(--v-theme-text-darken-1));
                        font-size: 10.5px;
                        line-height: 175%;
                        overflow-wrap: break-word;
                        font-feature-settings: "palt" 1;  // 文字詰め
                        letter-spacing: 0.07em;  // 字間を少し空ける
                        overflow: hidden;
                        -webkit-line-clamp: 3;  // 3行までに制限
                        -webkit-box-orient: vertical;
                        @include tablet-vertical {
                            margin-top: 4px;
                            font-size: 11px;
                            line-height: 155%;
                            -webkit-line-clamp: 2;  // 2行までに制限
                        }
                        @include smartphone-horizontal {
                            margin-top: 3px;
                            font-size: 10px;
                            line-height: 160%;
                            -webkit-line-clamp: 2;  // 2行までに制限
                        }
                        @include smartphone-vertical {
                            margin-top: 4px;
                            font-size: 10px;
                            line-height: 155%;
                            -webkit-line-clamp: 2;  // 2行までに制限
                        }
                    }
                }

                .channel__program-following {
                    display: flex;
                    flex-direction: column;
                    color: rgb(var(--v-theme-text));
                    font-size: 12.5px;
                    // 1列表示
                    @media (max-width: 1007.9px) {
                        margin-top: 6px;
                    }
                    @include smartphone-horizontal {
                        flex-direction: row;
                        margin-top: 4px;
                        font-size: 12px;
                    }
                    @include smartphone-vertical {
                        margin-top: 4px;
                        font-size: 12px;
                    }

                    &-title {
                        display: flex;
                        align-items: center;
                        min-width: 0;  // magic!

                        &-decorate {
                            flex-shrink: 0;
                            font-weight: bold;
                        }
                        &-icon {
                            flex-shrink: 0;
                            margin-left: 3px;
                        }
                        &-text {
                            margin-left: 2px;
                            white-space: nowrap;
                            text-overflow: ellipsis;  // はみ出た部分を … で省略
                            overflow: hidden;
                        }
                    }
                    &-time {
                        color: rgb(var(--v-theme-text-darken-1));
                        @include smartphone-horizontal {
                            flex-shrink: 0;
                            margin-left: auto;
                            padding-left: 8px;
                            font-size: 11.5px;
                        }
                        @include smartphone-horizontal-short {
                            font-size: 11px;
                            padding-left: 6px;
                        }
                        @include smartphone-vertical {
                            flex-shrink: 0;
                            font-size: 11.5px;
                        }
                    }
                }

                .channel__progressbar {
                    position: absolute;
                    left: 0;
                    right: 0;
                    bottom: 0;
                    height: 4px;
                    background: rgb(var(--v-theme-gray));

                    &-progress {
                        height: 4px;
                        background: rgb(var(--v-theme-primary));
                        transition: width 0.3s;
                    }
                }
            }
        }
    }

    .pinned-container {
        // 読み込み・失敗のメッセージをチャンネルカード一枚分の列へ押し込まない。
        grid-column: 1 / -1;
        min-width: 0;
        padding: 24px 16px;
        text-align: center;
        overflow-wrap: anywhere;
        br {
            display: none;
        }
        @include tablet-vertical {
            h2 {
                font-size: 21px !important;
            }
            div {
                font-size: 12.5px !important;
                text-align: center;
            }
        }
        @include smartphone-horizontal {
            h2 {
                font-size: 21px !important;
            }
            div {
                font-size: 13px !important;
                text-align: center;
                .mt-4 {
                    margin-top: 12px !important;
                }
                svg {
                    width: 16px;
                }
            }
        }
        @include smartphone-horizontal-short {
            h2 {
                font-size: 16px !important;
            }
            div {
                font-size: 10.5px !important;
                .mt-4 {
                    margin-top: 8px !important;
                }
            }
        }
        @include smartphone-vertical {
            br {
                display: inline;
            }
            h2 {
                font-size: 22px !important;
                text-align: center;
            }
            div {
                font-size: 15px !important;
                text-align: center;
                .mt-4 {
                    margin-top: 8px !important;
                }
                svg {
                    width: 20px;
                }
            }
        }
    }
}

.floating-button {
    display: none;
    justify-content: center;
    align-items: center;
    position: fixed;
    // iPhone X 以降の Home Indicator の高さ分を考慮 (ミニプレイヤー表示時は上へ退避して遮らない)
    bottom: calc(56px + env(safe-area-inset-bottom) + max(16px, var(--mobile-floating-player-clearance, 0px)));
    right: 20px;
    padding: 12px 16px;
    background: rgb(var(--v-theme-background-lighten-2));
    box-shadow: 0px 4px 7.5px rgba(0, 0, 0, 0.61);
    border-radius: 12px;
    user-select: none;
    cursor: pointer;
    z-index: 1005;
    transition: bottom 0.2s ease;
    @media (prefers-reduced-motion: reduce) {
        transition: none;
    }
    @include smartphone-vertical {
        display: flex;
    }

    &__content {
        position: relative;
        display: flex;
        align-items: center;
    }

    &__text {
        margin-left: 8px;
        margin-right: 2px;
        color: #FFEAEA;
        font-size: 16px;
        font-weight: 500;
    }
}

</style>
