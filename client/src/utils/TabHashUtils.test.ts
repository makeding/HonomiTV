
import { describe, expect, it } from 'vitest';

import {
    buildHashWithDrawerTab,
    channelTypePrettyToHash,
    extractDrawerSubTab,
    hashToChannelTypePretty,
} from '@/utils/TabHashUtils';


describe('TabHashUtils', () => {
    it('maps ChannelTypePretty to lowercase ASCII hashes and back', () => {
        expect(channelTypePrettyToHash('ピン留め')).toBe('#pinned');
        expect(channelTypePrettyToHash('地デジ')).toBe('#gr');
        expect(channelTypePrettyToHash('BS4K')).toBe('#bs4k');
        expect(channelTypePrettyToHash('ネット')).toBe('#iptv');

        expect(hashToChannelTypePretty('#pinned')).toBe('ピン留め');
        expect(hashToChannelTypePretty('#gr')).toBe('地デジ');
        expect(hashToChannelTypePretty('#BS4K')).toBe('BS4K');
        expect(hashToChannelTypePretty('#iptv')).toBe('ネット');
        expect(hashToChannelTypePretty('#bs/settings')).toBe('BS');
        expect(hashToChannelTypePretty('#%E5%9C%B0%E3%83%87%E3%82%B8')).toBe('地デジ');
        expect(hashToChannelTypePretty('')).toBeNull();
    });

    it('preserves base hash when toggling drawer sub-tabs', () => {
        expect(buildHashWithDrawerTab('#gr', 'info')).toBe('#gr/info');
        expect(buildHashWithDrawerTab('#gr/info', 'settings')).toBe('#gr/settings');
        expect(buildHashWithDrawerTab('#gr/settings', null)).toBe('#gr');
        expect(buildHashWithDrawerTab('', 'settings')).toBe('#settings');
        expect(buildHashWithDrawerTab('#settings', null)).toBe('');

        expect(extractDrawerSubTab('#gr/settings')).toBe('settings');
        expect(extractDrawerSubTab('#gr/info')).toBe('info');
        expect(extractDrawerSubTab('#settings')).toBe('settings');
        expect(extractDrawerSubTab('#gr')).toBeNull();
    });
});
