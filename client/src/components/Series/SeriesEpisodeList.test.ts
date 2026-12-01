import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

import SeriesEpisodeList from '@/components/Series/SeriesEpisodeList.vue';
import Videos, { IRecordedProgramDefault } from '@/services/Videos';
import useSettingsStore from '@/stores/SettingsStore';

vi.mock('@/components/Videos/RecordedProgramMenu.vue', () => ({default: {template: '<div />'}}));

describe('放送中詳細の話数スクロール', () => {
    it('初回描画で話数リストだけを右端へ移動し、画像更新で手動位置を戻さない', async () => {
        vi.spyOn(Videos, 'fetchVideosBySeries').mockResolvedValue({total: 12, recorded_programs:
            Array.from({length: 12}, (_, index) => ({...IRecordedProgramDefault, id: index + 1,
                episode_number: String(index + 1)})),
        });
        vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(2200);
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
        const router = createRouter({history: createMemoryHistory(), routes: [
            {path: '/videos/watch/:id', component: {template: '<div />'}},
        ]});
        const wrapper = mount(SeriesEpisodeList, {props: {
            seriesId: 1, title: '作品', description: '', bangumiSubjectId: null,
            bangumiSubjectName: null, bangumiSubjectNameCn: null,
            bangumiSubjectSummary: null, bangumiSubjectImageUrl: null, initialScrollToLatest: true,
        }, global: {plugins: [router, createPinia()], stubs: {'v-skeleton-loader': true}}});
        await flushPromises();
        const scroller = wrapper.get('.series-episode-list__matrix-scroll').element;
        expect(scroller.scrollLeft).toBe(1800);
        expect(wrapper.findAll('.series-episode-list__episode')).toHaveLength(12);
        expect(wrapper.findAll('button')).toHaveLength(0);
        scroller.scrollLeft = 320;
        await wrapper.get('.series-episode-list__episode img').trigger('load');
        expect(scroller.scrollLeft).toBe(320);
        wrapper.unmount();
    });

    it('show_bangumi_chinese_info がオフのとき中国語タイトルと中国語あらすじだけを非表示にする', async () => {
        vi.spyOn(Videos, 'fetchVideosBySeries').mockResolvedValue({total: 0, recorded_programs: []});
        const pinia = createPinia();
        setActivePinia(pinia);
        const settingsStore = useSettingsStore();
        settingsStore.settings.show_bangumi_chinese_info = false;

        const router = createRouter({history: createMemoryHistory(), routes: [
            {path: '/videos/watch/:id', component: {template: '<div />'}},
        ]});
        const wrapper = mount(SeriesEpisodeList, {props: {
            seriesId: 1, title: '日本語タイトル', description: '日本語のあらすじです。',
            bangumiSubjectId: 12345, bangumiSubjectName: '日本語タイトル',
            bangumiSubjectNameCn: '中文标题',
            bangumiSubjectSummary: '这是中文简介。【简介原文】これは十分な長さのある日本語のあらすじ原文です。',
            bangumiSubjectImageUrl: 'https://lain.bgm.tv/pic/cover/l/test.jpg',
        }, global: {plugins: [router, pinia], stubs: {'v-skeleton-loader': true, Icon: true}}});
        await flushPromises();

        expect(wrapper.text()).toContain('日本語タイトル');
        expect(wrapper.text()).not.toContain('中文标题');
        expect(wrapper.text()).not.toContain('这是中文简介。');
        expect(wrapper.text()).toContain('これは十分な長さのある日本語のあらすじ原文です。');
        expect(wrapper.find('.series-episode-list__bangumi a').attributes('href')).toBe('https://bgm.tv/subject/12345');

        settingsStore.settings.show_bangumi_chinese_info = true;
        await flushPromises();
        expect(wrapper.text()).toContain('中文标题');
        expect(wrapper.text()).toContain('这是中文简介。');
        wrapper.unmount();
    });
});
