import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

import RemoteDeviceDialog from '@/components/RemoteDeviceDialog.vue';
import RemoteControl, { type IRemoteDevice, type IRemoteInputSource, type IRemotePlaybackState } from '@/services/RemoteControl';
import { remoteDeviceActivatorElement, requestRemoteDeviceMenuOpen } from '@/services/RemoteControlUI';

const mocks = vi.hoisted(() => ({
    settingsStore: null as unknown as {
        settings: {
            selected_remote_device_id: string | null;
            remote_control_menu_pinned: boolean;
        };
    },
    playerStore: null as unknown as {
        is_watching: boolean;
        is_expanded: boolean;
        is_mini: boolean;
        playback_target: any;
    },
    route: {name: 'TV Home' as string | null, path: '/tv/', fullPath: '/tv/'},
    handoff: vi.fn(),
    routerPush: vi.fn(),
    fetchOnAirSeriesList: vi.fn(),
}));

vi.mock('@/stores/SettingsStore', () => ({
    default: () => mocks.settingsStore,
}));

vi.mock('@/stores/PlayerStore', () => ({
    default: () => mocks.playerStore,
}));

vi.mock('@/services/RemoteHandoff', () => ({
    handoffCurrentPlaybackToDevice: mocks.handoff,
}));

vi.mock('@/services/Series', () => ({
    default: {
        fetchOnAirSeriesList: mocks.fetchOnAirSeriesList,
    },
}));

vi.mock('vue-router', () => ({
    useRoute: () => mocks.route,
    useRouter: () => ({push: mocks.routerPush}),
}));

vi.mock('@/services/RemoteControl', () => ({
    KOMOREBI_SELF_SOURCE_ID: 'komorebi:self',
    default: {
        fetchDevices: vi.fn(),
        subscribeDevices: vi.fn(),
        selectSource: vi.fn(),
        sendCommand: vi.fn(),
        sendTemporaryNHKHideCommand: vi.fn(),
        sendOpenCommand: vi.fn(),
    },
}));

const stubs = {
    Icon: {props: ['icon'], template: '<span class="icon-stub" :data-icon="icon" />'},
    'v-menu': {
        props: ['modelValue', 'target', 'location', 'closeOnContentClick', 'persistent', 'noClickAnimation', 'offset', 'transition'],
        emits: ['update:modelValue'],
        template: '<div class="v-menu-wrapper-stub"><slot name="activator" :props="{}" /><div v-if="modelValue !== false" class="v-menu-stub"><slot /></div></div>',
    },
    'v-list': {template: '<div class="v-list-stub"><slot /></div>'},
    'v-list-item': {
        props: ['title', 'subtitle', 'active', 'disabled', 'lines', 'rounded', 'color'],
        template: '<div class="v-list-item-stub" :data-title="title" @click="!disabled && $emit(\'click\')"><slot name="prepend" />{{ title }}{{ subtitle }}<slot /><slot name="append" /></div>',
    },
    'v-list-item-title': {template: '<div><slot /></div>'},
    'v-list-item-subtitle': {template: '<div><slot /></div>'},
    'v-btn': {
        props: ['disabled', 'loading', 'color', 'icon', 'size', 'variant', 'density', 'value'],
        template: '<button type="button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
    },
    'v-btn-toggle': {
        props: ['modelValue'],
        template: '<div><slot /></div>',
    },
    'v-progress-linear': {template: '<div class="v-progress-linear-stub" />'},
    'v-divider': {template: '<hr />'},
    'v-slider': {
        props: ['modelValue', 'min', 'max', 'disabled'],
        emits: ['start', 'update:modelValue', 'end'],
        template: '<input type="range" :value="modelValue" :disabled="disabled" @input="$emit(\'update:modelValue\', Number($event.target.value))" @change="$emit(\'end\', Number($event.target.value))" />',
    },
    'v-expand-transition': {template: '<div><slot /></div>'},
};

const defaultSources: IRemoteInputSource[] = [
    {
        id: 'hdmi1',
        label: 'HDMI 1',
        type: 'HDMI',
        connection_state: 'Standby',
        selectable: true,
        selected: false,
        channels: [],
    },
    {
        id: 'aux',
        label: 'Aux',
        type: 'AUX',
        connection_state: 'Connected',
        selectable: true,
        selected: true,
        channels: [{id: 'aux-ch1', label: 'CH 1'}],
    },
    {
        id: 'av',
        label: 'AV',
        type: 'Composite',
        connection_state: 'Disconnected',
        selectable: false,
        selected: false,
        channels: [],
    },
];

function createDevice(stateOverrides: Partial<IRemotePlaybackState> = {}): IRemoteDevice {
    const state: IRemotePlaybackState = {
        capabilities: {commands: ['SelectSource']},
        input_sources: defaultSources.map((source) => ({
            ...source,
            channels: [...source.channels],
        })),
        content_type: 'Idle',
        supports_nhk_exclusion: true,
        nhk_exclusion_mode: 'OFF',
        nhk_exclusion_expires_at: null,
        nhk_exclusion_command_result: null,
        ...stateOverrides,
    };
    return {
        device_id: 'tv-1',
        device_name: 'TV',
        last_seen_at: '2026-11-26T23:00:00+09:00',
        state: state as unknown as Record<string, unknown>,
    };
}

async function openDialogWithDevices(initialDevices: IRemoteDevice[]) {
    const deviceList = initialDevices;
    vi.mocked(RemoteControl.fetchDevices).mockImplementation(async () => deviceList);
    vi.mocked(RemoteControl.subscribeDevices).mockImplementation((onDevices) => {
        onDevices(deviceList);
        return {unsubscribe: () => {}, requestArtwork: vi.fn()};
    });

    const activator = document.createElement('button');
    document.body.appendChild(activator);
    remoteDeviceActivatorElement.value = activator;

    const wrapper = mount(RemoteDeviceDialog, {global: {stubs}});
    requestRemoteDeviceMenuOpen();
    await flushPromises();

    return {wrapper, activator};
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.settingsStore = reactive({
        settings: {
            selected_remote_device_id: 'tv-1',
            remote_control_menu_pinned: false,
        },
    });
    mocks.playerStore = reactive({
        is_watching: false,
        is_expanded: false,
        is_mini: false,
        playback_target: null,
    });
    mocks.route.name = 'TV Home';
    mocks.route.path = '/tv/';
    mocks.route.fullPath = '/tv/';
    mocks.handoff.mockResolvedValue('Success');
    mocks.routerPush.mockResolvedValue(undefined);
    mocks.fetchOnAirSeriesList.mockResolvedValue({current_season_id: '2026-10', seasons: []});
    vi.mocked(RemoteControl.selectSource).mockResolvedValue('cmd-1');
    vi.mocked(RemoteControl.sendCommand).mockResolvedValue(true);
    vi.mocked(RemoteControl.sendTemporaryNHKHideCommand).mockResolvedValue({type: 'Accepted', command_id: 'nhk-1'});
});

afterEach(() => {
    remoteDeviceActivatorElement.value = null;
    vi.useRealTimers();
});

describe('RemoteDeviceDialog', () => {
    it('SelectSource 非対応または入力ソースが空の場合は入力切替を表示しない', async () => {
        const {wrapper: noCapWrapper, activator: act1} = await openDialogWithDevices([
            createDevice({capabilities: {commands: []}, input_sources: defaultSources}),
        ]);
        expect(noCapWrapper.find('.remote-device-menu__sources-toggle').exists()).toBe(false);
        noCapWrapper.unmount();
        act1.remove();

        const {wrapper: emptySourcesWrapper, activator: act2} = await openDialogWithDevices([
            createDevice({capabilities: {commands: ['SelectSource']}, input_sources: []}),
        ]);
        expect(emptySourcesWrapper.find('.remote-device-menu__sources-toggle').exists()).toBe(false);
        emptySourcesWrapper.unmount();
        act2.remove();
    });

    it('入力切替は初期状態で折りたたまれ、選択中の入力ラベルを表示する', async () => {
        const {wrapper, activator} = await openDialogWithDevices([createDevice()]);
        try {
            const toggle = wrapper.get('.remote-device-menu__sources-toggle');
            expect(toggle.attributes('aria-expanded')).toBe('false');
            expect(toggle.text()).toContain('入力切替');
            expect(toggle.text()).toContain('Aux');
            expect(wrapper.get('.remote-device-menu__sources-panel').attributes('style')).toContain('display: none');
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('展開して入力タイルやチャンネルを切り替えられ、選択不可の入力や信号情報を正しく扱う', async () => {
        const {wrapper, activator} = await openDialogWithDevices([
            createDevice({
                input_signal: {source_id: 'aux', status: 'NoSignal', reason: 'ケーブル未接続'},
            }),
        ]);
        try {
            const toggle = wrapper.get('.remote-device-menu__sources-toggle');
            await toggle.trigger('click');
            expect(toggle.attributes('aria-expanded')).toBe('true');
            expect(wrapper.get('.remote-device-menu__sources-panel').attributes('style') ?? '').not.toContain('display: none');
            expect(wrapper.get('.remote-device-menu__source-signal').text()).toContain('Aux: NoSignal (ケーブル未接続)');

            const tiles = wrapper.findAll('.remote-device-menu__source-tile');
            expect(tiles).toHaveLength(3);
            expect(tiles[2].attributes('disabled')).toBeDefined();

            await tiles[2].trigger('click');
            expect(RemoteControl.selectSource).not.toHaveBeenCalled();

            await tiles[0].trigger('click');
            expect(RemoteControl.selectSource).toHaveBeenCalledWith('tv-1', 'hdmi1');

            // 送信結果を反映して pending を解除してから、サブチャンネルの選択を検証する
            const deviceState = (wrapper.vm as unknown as {devices: IRemoteDevice[]}).devices[0].state as Record<string, unknown>;
            deviceState.source_command_result = {command_id: 'cmd-1', status: 'Applied'};
            await flushPromises();

            vi.mocked(RemoteControl.selectSource).mockResolvedValueOnce('cmd-2');
            await wrapper.get('.remote-device-menu__source-channel-chip').trigger('click');
            expect(RemoteControl.selectSource).toHaveBeenCalledWith('tv-1', 'aux-ch1');
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('入力切替の成功・失敗・送信エラーを表示し、メニューを閉じると折りたたみとタイマーをリセットする', async () => {
        vi.useFakeTimers();
        let onDevicesCallback: ((devices: IRemoteDevice[]) => void) | null = null;
        const device = createDevice();
        vi.mocked(RemoteControl.fetchDevices).mockResolvedValue([device]);
        vi.mocked(RemoteControl.subscribeDevices).mockImplementation((onDevices) => {
            onDevicesCallback = onDevices;
            onDevices([device]);
            return {unsubscribe: () => {}, requestArtwork: vi.fn()};
        });

        const activator = document.createElement('button');
        document.body.appendChild(activator);
        remoteDeviceActivatorElement.value = activator;

        const wrapper = mount(RemoteDeviceDialog, {global: {stubs}});
        try {
            requestRemoteDeviceMenuOpen();
            await flushPromises();

            await wrapper.get('.remote-device-menu__sources-toggle').trigger('click');

            // 送信失敗
            vi.mocked(RemoteControl.selectSource).mockResolvedValueOnce(null);
            await wrapper.findAll('.remote-device-menu__source-tile')[0].trigger('click');
            await flushPromises();
            expect(wrapper.get('.remote-device-menu__source-feedback').text()).toContain('送信できませんでした');

            // テレビ側のエラー応答
            vi.mocked(RemoteControl.selectSource).mockResolvedValueOnce('cmd-fail');
            await wrapper.findAll('.remote-device-menu__source-tile')[0].trigger('click');
            await flushPromises();
            expect(wrapper.get('.remote-device-menu__source-feedback').text()).toContain('入力を切り替えています');

            onDevicesCallback!([
                createDevice({source_command_result: {command_id: 'cmd-fail', status: 'Failed', error_code: 'BUSY'}}),
            ]);
            await flushPromises();
            expect(wrapper.get('.remote-device-menu__source-feedback').text()).toContain('BUSY');

            // 成功時はフィードバックを消去
            vi.mocked(RemoteControl.selectSource).mockResolvedValueOnce('cmd-ok');
            await wrapper.findAll('.remote-device-menu__source-tile')[0].trigger('click');
            await flushPromises();
            onDevicesCallback!([
                createDevice({source_command_result: {command_id: 'cmd-ok', status: 'Applied'}}),
            ]);
            await flushPromises();
            expect(wrapper.find('.remote-device-menu__source-feedback').exists()).toBe(false);

            // 応答待ち中にメニューを閉じてもタイムアウト文言が残らず、再び開くと折りたたまれて表示される
            vi.mocked(RemoteControl.selectSource).mockResolvedValueOnce('cmd-timeout');
            await wrapper.findAll('.remote-device-menu__source-tile')[0].trigger('click');
            await flushPromises();

            await wrapper.get('.remote-device-menu__disconnect').trigger('click');
            await flushPromises();
            await vi.advanceTimersByTimeAsync(11_000);

            mocks.settingsStore.settings.selected_remote_device_id = 'tv-1';
            requestRemoteDeviceMenuOpen();
            await flushPromises();
            expect(wrapper.get('.remote-device-menu__sources-toggle').attributes('aria-expanded')).toBe('false');
            expect(wrapper.find('.remote-device-menu__source-feedback').exists()).toBe(false);
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('アートワークの5回連続タップで一時的な N〇K 除外コマンドを送信する', async () => {
        vi.useFakeTimers();
        const {wrapper, activator} = await openDialogWithDevices([createDevice()]);
        try {
            const artworkButton = wrapper.get('.remote-device-menu__artwork');
            for (let i = 0; i < 5; i++) {
                await artworkButton.trigger('click');
                await vi.advanceTimersByTimeAsync(100);
            }
            await flushPromises();
            expect(RemoteControl.sendTemporaryNHKHideCommand).toHaveBeenCalledWith('tv-1');
            expect(wrapper.get('.remote-device-menu__nhk-exclusion-feedback').text()).toContain('N〇K除外モード');
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('外部入力 (Input) ではプレイヤー操作を隠し、外部入力名と信号状態を表示する', async () => {
        const {wrapper, activator} = await openDialogWithDevices([
            createDevice({
                content_type: 'Input',
                title: 'HDMI 1',
                position_seconds: 120,
                duration_seconds: 600,
                can_seek: false,
                input_signal: {source_id: 'hdmi1', status: 'Available'},
            }),
        ]);
        try {
            expect(wrapper.text()).toContain('外部入力を表示中');
            expect(wrapper.text()).toContain('HDMI 1');
            expect(wrapper.text()).toContain('映像信号を受信中');
            expect(wrapper.find('.remote-device-menu__seek-bar').exists()).toBe(false);
            expect(wrapper.find('.remote-device-menu__controls').exists()).toBe(false);
            expect(wrapper.find('.remote-device-menu__cm-skip').exists()).toBe(false);
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('ライブ再生中は非対応メッセージを出さず、シーク系ボタンと CM スキップを無効化してレイアウトを維持する', async () => {
        const {wrapper, activator} = await openDialogWithDevices([
            createDevice({
                content_type: 'Live',
                title: 'ニュース',
                subtitle: 'テレビ東京',
                is_playing: true,
                can_seek: false,
            }),
        ]);
        try {
            expect(wrapper.text()).toContain('ライブ再生中');
            expect(wrapper.text()).not.toContain('このテレビは再生位置の移動に対応していません');
            expect(wrapper.findAll('.remote-device-menu__controls button')).toHaveLength(6);
            expect(wrapper.get('.remote-device-menu__cm-skip-toggle').attributes('disabled')).toBeDefined();
            expect(wrapper.get('.remote-device-menu__cm-skip-action').attributes('disabled')).toBeDefined();
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('録画再生中は CM スキップを初期状態で折りたたみ、展開するとモード切替を表示する', async () => {
        const {wrapper, activator} = await openDialogWithDevices([
            createDevice({
                content_type: 'Recorded',
                title: '録画番組',
                is_playing: true,
                can_seek: true,
                position_seconds: 100,
                duration_seconds: 3600,
                cm_skip_mode: 'Manual',
                chapters: [],
            }),
        ]);
        try {
            const toggle = wrapper.get('.remote-device-menu__cm-skip-toggle');
            expect(toggle.attributes('aria-expanded')).toBe('false');
            expect(toggle.text()).toContain('手動');
            expect(wrapper.get('.remote-device-menu__cm-skip-panel').attributes('style')).toContain('display: none');
            expect(wrapper.get('.remote-device-menu__cm-skip-action').text()).toContain('本編へ');

            await toggle.trigger('click');
            expect(toggle.attributes('aria-expanded')).toBe('true');
            expect(wrapper.get('.remote-device-menu__cm-skip-panel').attributes('style') ?? '').not.toContain('display: none');
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('外部入力数が偶数のとき Komorebi 自身タイルを全幅 1 行表示し、奇数のときは半幅表示にする', async () => {
        const komorebiSelf: IRemoteInputSource = {
            id: 'komorebi:self',
            label: 'Komorebi',
            type: 'App',
            connection_state: 'Connected',
            selectable: true,
            selected: true,
            channels: [],
        };
        const evenSources: IRemoteInputSource[] = [
            komorebiSelf,
            defaultSources[0],
            {...defaultSources[1], selected: false, channels: []},
            defaultSources[2],
            {id: 'hdmi3', label: 'HDMI 3', type: 'HDMI', connection_state: 'Standby', selectable: true, selected: false, channels: []},
        ];
        const {wrapper: evenWrapper, activator: act1} = await openDialogWithDevices([
            createDevice({input_sources: evenSources}),
        ]);
        try {
            await evenWrapper.get('.remote-device-menu__sources-toggle').trigger('click');
            const tiles = evenWrapper.findAll('.remote-device-menu__source-tile');
            expect(tiles[0].classes()).toContain('remote-device-menu__source-tile--full-row');
        } finally {
            evenWrapper.unmount();
            act1.remove();
        }

        const oddSources: IRemoteInputSource[] = [
            komorebiSelf,
            defaultSources[0],
            {...defaultSources[1], selected: false, channels: []},
            defaultSources[2],
        ];
        const {wrapper: oddWrapper, activator: act2} = await openDialogWithDevices([
            createDevice({input_sources: oddSources}),
        ]);
        try {
            await oddWrapper.get('.remote-device-menu__sources-toggle').trigger('click');
            const tiles = oddWrapper.findAll('.remote-device-menu__source-tile');
            expect(tiles[0].classes()).not.toContain('remote-device-menu__source-tile--full-row');
        } finally {
            oddWrapper.unmount();
            act2.remove();
        }
    });

    it('音量はミュートボタンと音量 − / ＋ ステッパーを分離して表示し、それぞれコマンドを送信する', async () => {
        const {wrapper, activator} = await openDialogWithDevices([createDevice()]);
        try {
            const muteButton = wrapper.get('.remote-device-menu__volume-mute');
            const stepperButtons = wrapper.findAll('.remote-device-menu__volume-stepper button');
            expect(stepperButtons).toHaveLength(2);

            await muteButton.trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'VolumeMute'});

            await stepperButtons[0].trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'VolumeDown'});

            await stepperButtons[1].trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'VolumeUp'});
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('再生中番組を 1 回クリックすると、今期放送中のシリーズは /series/on-air/:id へ、それ以外は /series/:id へ遷移する', async () => {
        mocks.fetchOnAirSeriesList.mockResolvedValueOnce({
            current_season_id: '2026-10',
            seasons: [
                {
                    season_id: '2026-10',
                    season_label: '2026年秋',
                    is_current: true,
                    start_date: '2026-10-01',
                    end_date: '2026-12-31',
                    series_list: [{id: 42}],
                },
            ],
        });
        const {wrapper: onAirWrapper, activator: act1} = await openDialogWithDevices([
            createDevice({content_type: 'Recorded', title: '今期アニメ', series_id: 42}),
        ]);
        try {
            await onAirWrapper.get('.remote-device-menu__media-info').trigger('click');
            await flushPromises();
            expect(mocks.routerPush).toHaveBeenCalledWith('/series/on-air/42');
        } finally {
            onAirWrapper.unmount();
            act1.remove();
        }

        mocks.routerPush.mockClear();
        mocks.fetchOnAirSeriesList.mockResolvedValueOnce({
            current_season_id: '2026-10',
            seasons: [
                {
                    season_id: '2026-10',
                    season_label: '2026年秋',
                    is_current: true,
                    start_date: '2026-10-01',
                    end_date: '2026-12-31',
                    series_list: [{id: 99}],
                },
            ],
        });
        const {wrapper: archiveWrapper, activator: act2} = await openDialogWithDevices([
            createDevice({content_type: 'Recorded', title: '過去アニメ', series_id: 77}),
        ]);
        try {
            await archiveWrapper.get('.remote-device-menu__media-info').trigger('click');
            await flushPromises();
            expect(mocks.routerPush).toHaveBeenCalledWith('/series/77');
        } finally {
            archiveWrapper.unmount();
            act2.remove();
        }
    });

    it('アートワークの単押しはシリーズへ遷移し、5 連タップは遷移せず N〇K 除外モードを起動する', async () => {
        vi.useFakeTimers();
        mocks.fetchOnAirSeriesList.mockResolvedValue({current_season_id: '2026-10', seasons: []});
        const {wrapper: singleWrapper, activator: act1} = await openDialogWithDevices([
            createDevice({content_type: 'Recorded', title: '録画番組', series_id: 55}),
        ]);
        try {
            await singleWrapper.get('.remote-device-menu__artwork').trigger('click');
            await vi.advanceTimersByTimeAsync(350);
            await flushPromises();
            expect(mocks.routerPush).toHaveBeenCalledWith('/series/55');
        } finally {
            singleWrapper.unmount();
            act1.remove();
        }

        mocks.routerPush.mockClear();
        const {wrapper: nhkWrapper, activator: act2} = await openDialogWithDevices([
            createDevice({content_type: 'Recorded', title: '録画番組', series_id: 55}),
        ]);
        try {
            const artworkButton = nhkWrapper.get('.remote-device-menu__artwork');
            for (let i = 0; i < 5; i++) {
                await artworkButton.trigger('click');
                await vi.advanceTimersByTimeAsync(100);
            }
            await vi.advanceTimersByTimeAsync(400);
            await flushPromises();
            expect(RemoteControl.sendTemporaryNHKHideCommand).toHaveBeenCalledWith('tv-1');
            expect(mocks.routerPush).not.toHaveBeenCalled();
        } finally {
            nhkWrapper.unmount();
            act2.remove();
        }
    });

    it('sends audio, subtitle, speed, L-crop, and data broadcast commands from playback controls', async () => {
        const {wrapper, activator} = await openDialogWithDevices([
            createDevice({
                content_type: 'Recorded',
                title: 'テスト録画',
                audio_mode: 'SUB',
                is_subtitle_enabled: true,
                subtitle_language_id: 1,
                subtitle_languages: [
                    {id: 1, display_name: '日本語'},
                    {id: 2, display_name: '英語'},
                ],
                playback_rate: 1.25,
                can_change_speed: true,
                is_data_broadcasting_available: true,
                is_data_broadcasting_active: false,
            }),
        ]);
        try {
            const audioBtn = wrapper.get('button[aria-label^="音声切替"]');
            expect(audioBtn.text()).toContain('副音声');
            await audioBtn.trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'CycleAudioTrack'});

            await wrapper.get('button[aria-label="字幕を切り替え"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'ToggleSubtitle'});

            const subLangBtn = wrapper.get('button[aria-label="字幕言語を切り替え"]');
            expect(subLangBtn.text()).toContain('日本語');
            await subLangBtn.trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'CycleSubtitleLanguage'});

            const speedBtn = wrapper.get('button[aria-label="再生速度を変更"]');
            expect(speedBtn.text()).toContain('1.25x');

            expect(wrapper.find('button[aria-label="L字クロップを切り替え"]').exists()).toBe(false);

            await wrapper.get('button[aria-label="dボタン"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'DataBroadcastKey', key: 'data'});

            await wrapper.get('.remote-device-menu__data-broadcast-toggle').trigger('click');
            for (const [key, direction] of [
                ['ArrowUp', 'up'], ['ArrowDown', 'down'], ['ArrowLeft', 'left'], ['ArrowRight', 'right'],
                ['w', 'up'], ['s', 'down'], ['a', 'left'], ['d', 'right'],
            ] as const) {
                await wrapper.get('.remote-device-menu__dpad').trigger('keydown', {key});
                expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'DataBroadcastKey', key: direction});
            }
            for (const [label, key] of [
                ['青ボタン', 'blue'],
                ['赤ボタン', 'red'],
                ['緑ボタン', 'green'],
                ['黄ボタン', 'yellow'],
                ['上', 'up'],
                ['下', 'down'],
                ['左', 'left'],
                ['右', 'right'],
                ['決定', 'enter'],
                ['戻る', 'back'],
            ] as const) {
                await wrapper.get(`button[aria-label="${label}"]`).trigger('click');
                expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'DataBroadcastKey', key});
            }
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('shows playback controls and Jellyfin label for JellyfinAudio without video-only options', async () => {
        const { wrapper, activator } = await openDialogWithDevices([
            createDevice({
                content_type: 'JellyfinAudio',
                title: '04. 上上下下左右左右ＢＡ',
                subtitle: 'Jellyfin Music',
                artwork_url: 'http://jellyfin.local/Items/1/Images/Primary',
                is_playing: true,
                can_seek: true,
                has_previous: true,
                has_next: true,
                is_karaoke_enabled: false,
                position_seconds: 30,
                duration_seconds: 180,
                can_change_speed: false,
            }),
        ]);
        try {
            expect(wrapper.get('.remote-device-menu__section-title').text()).toBe('Jellyfin 音楽を再生中');
            expect(wrapper.find('.remote-device-menu__controls').exists()).toBe(true);
            expect(wrapper.find('.remote-device-menu__seek-bar').exists()).toBe(true);
            expect(wrapper.find('.remote-device-menu__cm-skip').exists()).toBe(false);
            expect(wrapper.find('button[aria-label^="音声切替"]').exists()).toBe(false);
            expect(wrapper.find('button[aria-label="字幕を切り替え"]').exists()).toBe(false);

            expect(wrapper.find('button[aria-label="カラオケモードを切り替え"]').exists()).toBe(true);
            expect(wrapper.find('button[aria-label="L字クロップを切り替え"]').exists()).toBe(false);
            await wrapper.get('button[aria-label="カラオケモードを切り替え"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'ToggleKaraoke'});

            await wrapper.get('button[aria-label="前の曲へ"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'PreviousTrack'});

            await wrapper.get('button[aria-label="次の曲へ"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'NextTrack'});

            await wrapper.get('button[aria-label="一時停止"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'Pause'});

            await wrapper.get('button[aria-label="10秒戻る"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'SeekRelative', delta_seconds: -10});

            await wrapper.get('button[aria-label="停止"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'Stop'});

            const artworkImg = wrapper.get('.remote-device-menu__artwork img');
            await artworkImg.trigger('error');
            expect(wrapper.find('.remote-device-menu__artwork img').exists()).toBe(false);
            expect(wrapper.get('.remote-device-menu__artwork-placeholder').attributes('data-icon')).toBe('fluent:music-note-2-20-regular');
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('shows Jellyfin video label and playback controls for Jellyfin VOD', async () => {
        const { wrapper, activator } = await openDialogWithDevices([
            createDevice({
                content_type: 'Jellyfin',
                title: 'テスト映画',
                subtitle: 'Jellyfin',
                is_playing: true,
                can_seek: true,
                is_l_crop_enabled: true,
                capabilities: {
                    commands: ['Play', 'Pause', 'Stop', 'ToggleLCrop'],
                },
            }),
        ]);
        try {
            expect(wrapper.get('.remote-device-menu__section-title').text()).toBe('Jellyfin 動画を再生中');
            const lCropButton = wrapper.get('button[aria-label="L字クロップを切り替え"]');
            expect(lCropButton.attributes('aria-pressed')).toBe('true');
            await lCropButton.trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'ToggleLCrop'});
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('shows Jellyfin video label and playback controls for Jellyfin VOD (default state)', async () => {
        const { wrapper, activator } = await openDialogWithDevices([
            createDevice({
                content_type: 'Jellyfin',
                title: 'テスト映画',
                subtitle: 'Jellyfin',
                is_playing: false,
                can_seek: false,
            }),
        ]);
        try {
            expect(wrapper.get('.remote-device-menu__section-title').text()).toBe('Jellyfin 動画を再生中');
            expect(wrapper.find('.remote-device-menu__controls').exists()).toBe(true);
            expect(wrapper.find('.remote-device-menu__playback-options').exists()).toBe(true);
            expect(wrapper.find('.remote-device-menu__cm-skip').exists()).toBe(false);

            await wrapper.get('button[aria-label="再生"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'Play'});
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('requests and renders artwork over WebSocket when artwork_hash is provided', async () => {
        const requestArtwork = vi.fn();
        let onArtworkCallback: ((artwork: {device_id: string; artwork_hash: string; artwork_data_url: string;}) => void) | undefined;
        const device = createDevice({
            content_type: 'JellyfinAudio',
            title: '04. 上上下下左右左右ＢＡ',
            subtitle: 'Jellyfin Music',
            artwork_url: 'http://jellyfin.local/Items/1/Images/Primary',
            artwork_hash: 'abc123def456',
            is_playing: true,
        });
        vi.mocked(RemoteControl.fetchDevices).mockResolvedValue([device]);
        vi.mocked(RemoteControl.subscribeDevices).mockImplementation((onDevices, _onDisconnected, onArtwork) => {
            onArtworkCallback = onArtwork;
            onDevices([device]);
            return {unsubscribe: () => {}, requestArtwork};
        });

        const activator = document.createElement('button');
        document.body.appendChild(activator);
        remoteDeviceActivatorElement.value = activator;
        const wrapper = mount(RemoteDeviceDialog, {global: {stubs}});
        try {
            requestRemoteDeviceMenuOpen();
            await flushPromises();

            expect(requestArtwork).toHaveBeenCalledWith('tv-1', 'abc123def456');
            // まだ WS から画像が届いていない間は、認証必須の生 URL へ直リクエストしない
            expect(wrapper.find('.remote-device-menu__artwork img').exists()).toBe(false);

            onArtworkCallback?.({
                device_id: 'tv-1',
                artwork_hash: 'abc123def456',
                artwork_data_url: 'data:image/jpeg;base64,AAAA',
            });
            await flushPromises();

            expect(wrapper.get('.remote-device-menu__artwork img').attributes('src')).toBe('data:image/jpeg;base64,AAAA');
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('renders Cast mini card when connected and not watching locally, and hides it during local playback', async () => {
        const device = createDevice({
            content_type: 'Recorded',
            title: 'テスト番組 #1',
            subtitle: 'NHK総合',
            is_playing: true,
            can_seek: true,
            position_seconds: 120,
            duration_seconds: 1200,
        });
        const {wrapper, activator} = await openDialogWithDevices([device]);
        try {
            expect(wrapper.find('.cast-mini-player').exists()).toBe(true);
            expect(wrapper.get('.cast-mini-player__title').text()).toBe('テスト番組 #1');

            await wrapper.get('button[aria-label="テレビを一時停止"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'Pause'});

            // ローカルミニプレイヤー再生中は Cast ミニカードを隠し、メニュー内に明示的ハンドオフボタンを出す
            mocks.playerStore.is_watching = true;
            mocks.playerStore.is_mini = true;
            await flushPromises();
            expect(wrapper.find('.cast-mini-player').exists()).toBe(false);
            expect(wrapper.find('.remote-device-menu__handoff-banner').exists()).toBe(true);
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('does not overwrite selected_remote_device_id when full-screen handoff fails or is unsupported', async () => {
        mocks.settingsStore.settings.selected_remote_device_id = null;
        mocks.playerStore.is_watching = true;
        mocks.playerStore.is_expanded = true;
        mocks.route.name = 'TV Watch';
        mocks.route.path = '/tv/watch/gr011';
        mocks.handoff.mockResolvedValueOnce('Unsupported');

        const {wrapper, activator} = await openDialogWithDevices([createDevice()]);
        try {
            await wrapper.get('.remote-device-menu__device-item').trigger('click');
            await flushPromises();
            expect(mocks.handoff).toHaveBeenCalledTimes(1);
            expect(mocks.settingsStore.settings.selected_remote_device_id).toBeNull();

            // 成功時のみ選択中のテレビを確定する
            mocks.handoff.mockResolvedValueOnce('Success');
            await wrapper.get('.remote-device-menu__device-item').trigger('click');
            await flushPromises();
            expect(mocks.settingsStore.settings.selected_remote_device_id).toBe('tv-1');
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('selecting a TV during local miniplayer connects without overwriting TV playback until explicit handoff', async () => {
        mocks.settingsStore.settings.selected_remote_device_id = null;
        mocks.playerStore.is_watching = true;
        mocks.playerStore.is_mini = true;

        const {wrapper, activator} = await openDialogWithDevices([createDevice()]);
        try {
            await wrapper.get('.remote-device-menu__device-item').trigger('click');
            await flushPromises();
            expect(mocks.settingsStore.settings.selected_remote_device_id).toBe('tv-1');
            expect(mocks.handoff).not.toHaveBeenCalled();

            await wrapper.get('.remote-device-menu__handoff-banner button').trigger('click');
            await flushPromises();
            expect(mocks.handoff).toHaveBeenCalledTimes(1);
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });

    it('renders volume +/- stepper in VolumeKeys mode and slider in Direct mode', async () => {
        const {wrapper: keysWrapper, activator: keysAct} = await openDialogWithDevices([
            createDevice({
                capabilities: {commands: ['SelectSource', 'VolumeUp', 'VolumeDown', 'VolumeMute', 'SetVolume']},
                volume_control_mode: 'VolumeKeys',
                volume_level: 40,
                is_muted: false,
            }),
        ]);
        try {
            expect(keysWrapper.find('.remote-device-menu__volume-stepper').exists()).toBe(true);
            expect(keysWrapper.find('.remote-device-menu__volume-slider-row').exists()).toBe(false);
            await keysWrapper.get('button[aria-label="音量を上げる"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'VolumeUp'});
        } finally {
            keysWrapper.unmount();
            keysAct.remove();
        }

        const {wrapper: directWrapper, activator: directAct} = await openDialogWithDevices([
            createDevice({
                capabilities: {commands: ['SelectSource', 'VolumeUp', 'VolumeDown', 'VolumeMute', 'SetVolume']},
                volume_control_mode: 'Direct',
                volume_level: 45,
                is_muted: false,
            }),
        ]);
        try {
            expect(directWrapper.find('.remote-device-menu__volume-stepper').exists()).toBe(false);
            expect(directWrapper.find('.remote-device-menu__volume-slider-row').exists()).toBe(true);
            expect(directWrapper.get('.remote-device-menu__volume-percent').text()).toBe('45%');

            const slider = directWrapper.get('.remote-device-menu__volume-slider-row input[type="range"]');
            await slider.setValue('72');
            await slider.trigger('change');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'SetVolume', volume: 72});
            expect(directWrapper.get('.remote-device-menu__volume-percent').text()).toBe('72%');
        } finally {
            directWrapper.unmount();
            directAct.remove();
        }
    });

    it('sends ToggleComment, TakeCapture, ToggleScreenOff, and SetSleepTimer commands when supported', async () => {
        const {wrapper, activator} = await openDialogWithDevices([
            createDevice({
                capabilities: {
                    commands: [
                        'SelectSource',
                        'ToggleComment',
                        'TakeCapture',
                        'ToggleScreenOff',
                        'SetSleepTimer',
                    ],
                },
                content_type: 'Recorded',
                title: 'テスト番組',
                is_playing: true,
                is_comment_enabled: true,
                is_screen_off: false,
                sleep_timer_mode: 'Minutes',
                sleep_timer_remaining_seconds: 1750,
            }),
        ]);
        try {
            const commentBtn = wrapper.get('button[aria-label="実況コメントを切り替え"]');
            expect(commentBtn.attributes('aria-pressed')).toBe('true');
            await commentBtn.trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'ToggleComment'});

            await wrapper.get('button[aria-label="画面をキャプチャ"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'TakeCapture'});

            await wrapper.get('button[aria-label="画面オフを切り替え"]').trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {type: 'ToggleScreenOff'});

            const sleepBtn = wrapper.get('button[aria-label="スリープタイマーを設定"]');
            expect(sleepBtn.text()).toContain('30分');

            const sleepItems = wrapper.findAll('.remote-device-menu__speed-list .v-list-item-stub');
            const endOfProgramItem = sleepItems.find((item) => item.text().includes('番組終了時'));
            expect(endOfProgramItem).toBeDefined();
            await endOfProgramItem!.trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {
                type: 'SetSleepTimer',
                mode: 'EndOfProgram',
            });

            const fifteenMinItem = sleepItems.find((item) => item.text().includes('15分'));
            expect(fifteenMinItem).toBeDefined();
            await fifteenMinItem!.trigger('click');
            expect(RemoteControl.sendCommand).toHaveBeenCalledWith('tv-1', {
                type: 'SetSleepTimer',
                mode: 'Minutes',
                minutes: 15,
            });
        } finally {
            wrapper.unmount();
            activator.remove();
        }
    });
});
