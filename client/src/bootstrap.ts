// 同じ配布物を通常のサーバーと静的な HonoLink 専用サイトで共用する。
async function bootstrap() {
    if (import.meta.env.MODE === 'honolink' || (await (await fetch('/honolink.json')).json()).standalone === true) {
        const {default: Utils} = await import('@/utils');
        // 初回のキャッシュ作成中も、API を使わない連携画面はすぐに表示する。
        const signedIn = !!Utils.getAccessToken();
        const {createApp} = await import('vue');
        const {default: vuetify} = await import('@/plugins/vuetify');
        const {default: pairing} = await import('@/views/HonoLinkPairing.vue');
        const {listenHonoLink} = await import('@/services/HonoLink');
        listenHonoLink();
        const app = createApp(pairing, {signedIn, onConnected: async () => {
            app.unmount();
            await import('./main');
        }});
        app.use(vuetify).mount('#app');
        return;
    }
    const {listenHonoLink} = await import('@/services/HonoLink');
    listenHonoLink();
    await import('./main');
}

void bootstrap();
