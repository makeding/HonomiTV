
import { type ChannelTypePretty } from '@/services/Channels';


const CHANNEL_TYPE_TO_SLUG: Record<ChannelTypePretty, string> = {
    'ピン留め': 'pinned',
    '地デジ': 'gr',
    'BS': 'bs',
    'CS': 'cs',
    'CATV': 'catv',
    'SKY': 'sky',
    'BS4K': 'bs4k',
    'ネット': 'iptv',
};

const SLUG_TO_CHANNEL_TYPE: Record<string, ChannelTypePretty> = {
    'pinned': 'ピン留め',
    'ピン留め': 'ピン留め',
    'gr': '地デジ',
    '地デジ': '地デジ',
    'bs': 'BS',
    'cs': 'CS',
    'catv': 'CATV',
    'sky': 'SKY',
    'bs4k': 'BS4K',
    'iptv': 'ネット',
    'net': 'ネット',
    'ネット': 'ネット',
};

function decodeHashBody(hash: string): string {
    const raw = hash.startsWith('#') ? hash.slice(1) : hash;
    if (raw === '') return '';
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
}

export function channelTypePrettyToSlug(type: ChannelTypePretty): string {
    return CHANNEL_TYPE_TO_SLUG[type];
}

export function channelTypePrettyToHash(type: ChannelTypePretty): string {
    return `#${CHANNEL_TYPE_TO_SLUG[type]}`;
}

export function hashToChannelTypePretty(hash: string): ChannelTypePretty | null {
    const body = decodeHashBody(hash);
    if (body === '') return null;
    const baseSegment = body.split('/')[0].trim();
    if (baseSegment === '') return null;
    return SLUG_TO_CHANNEL_TYPE[baseSegment.toLowerCase()] ?? SLUG_TO_CHANNEL_TYPE[baseSegment] ?? null;
}

export function extractBaseHashSegment(hash: string): string | null {
    const body = decodeHashBody(hash);
    if (body === '') return null;
    const baseSegment = body.split('/')[0].trim();
    return baseSegment === '' ? null : baseSegment;
}

export function extractDrawerSubTab(hash: string): 'info' | 'settings' | null {
    const body = decodeHashBody(hash).toLowerCase();
    if (body === 'info' || body === 'settings') return body;
    const parts = body.split('/');
    if (parts.length >= 2 && (parts[1] === 'info' || parts[1] === 'settings')) {
        return parts[1];
    }
    return null;
}

export function buildHashWithDrawerTab(currentHash: string, drawerTab: 'info' | 'settings' | null): string {
    const baseSegment = extractBaseHashSegment(currentHash);
    const normalizedBase = baseSegment !== null && baseSegment.toLowerCase() !== 'info' && baseSegment.toLowerCase() !== 'settings'
        ? baseSegment
        : null;
    if (drawerTab === null) {
        return normalizedBase !== null ? `#${normalizedBase}` : '';
    }
    return normalizedBase !== null ? `#${normalizedBase}/${drawerTab}` : `#${drawerTab}`;
}
