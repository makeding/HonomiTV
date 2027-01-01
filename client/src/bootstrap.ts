// 同じ配布物を通常のサーバーと静的な HonoLink 専用サイトで共用する。
async function bootstrap() {
    const config = await (await fetch('/honolink.json')).json();
    if (config.standalone === true) {
        // 最初の API 要求から Service Worker が管理するページで起動する。
        if (!navigator.serviceWorker.controller) {
            await navigator.serviceWorker.register('/sw.js');
            await navigator.serviceWorker.ready;
            location.reload();
            return;
        }
        const {default: Utils} = await import('@/utils');
        if (!Utils.getAccessToken()) {
            const {createApp} = await import('vue');
            const {default: vuetify} = await import('@/plugins/vuetify');
            const {default: pairing} = await import('@/views/HonoLinkPairing.vue');
            createApp(pairing).use(vuetify).mount('#app');
            return;
        }
    }
    await import('./main');
}

void bootstrap();
