/// <reference lib="webworker" />

import { addPlugins, cleanupOutdatedCaches, createHandlerBoundToURL, matchPrecache, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';

import OfflineVideos from '@/services/OfflineVideos';
import OfflineVideoStorage from '@/services/OfflineVideoStorage';


declare let self: ServiceWorkerGlobalScope;

// 専用サイトでは旧版の通常起動画面からも連携画面へ移行する。
if (import.meta.env.MODE === 'honolink') {
    self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
}

// 初回インストール時も、ログイン後のページを再読み込みせず直結に切り替えられるようにする。
self.addEventListener('activate', event => {
    event.waitUntil(self.clients.claim());
});

// generateSW が生成していた更新メッセージを維持し、5秒後の更新処理で待機中の Service Worker を有効化する
self.addEventListener('message', (event) => {
    if (event.data?.type === 'SKIP_WAITING') {
        event.waitUntil(self.skipWaiting());
    }
});

// 静的サイトの SPA ルーティングは、未配信の JS にも 200 で index.html を返すことがある。
// 既存の誤ったエントリーはキャッシュミスとして扱い、インストール時に正しい JS へ置き換える。
function isHTMLForScript(request: Request, response: Response): boolean {
    return new URL(request.url).pathname.endsWith('.js') &&
        response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'text/html';
}

addPlugins([{
    async cachedResponseWillBeUsed({request, cachedResponse}) {
        if (cachedResponse && isHTMLForScript(request, cachedResponse)) return null;
        return cachedResponse;
    },
    async requestWillFetch({request}) {
        // ハッシュ付き JS でも HTTP キャッシュに残った HTML を再利用せず、配信元から取得する。
        if (new URL(request.url).pathname.endsWith('.js')) return new Request(request, {cache: 'reload'});
        return request;
    },
    async fetchDidSucceed({request, response}) {
        if (isHTMLForScript(request, response)) {
            throw new Error(`Expected JavaScript but received HTML: ${request.url}`);
        }
        return response;
    },
}]);

// Vite がビルドごとのアプリ資産一覧を注入し、従来の generateSW と同じ範囲を事前キャッシュする
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// 宅内の API を優先する。読み取り時に到達できなかったページだけ直結に切り替える。
// 更新要求を二重に実行しないよう、送信済みの POST 等は再送しない。
const remoteClients = new Set<string>();
// 同一オリジンのログインは各タブで共有する。SW 再起動時は接続を保持中のタブを再取得する。
let owner: Promise<Client | undefined> | undefined;
async function connectionOwner(clientId: string): Promise<Client | undefined> {
    const current = owner;
    if (current) {
        const client = await current;
        if (client && await self.clients.get(client.id)) return client;
        if (owner === current) owner = undefined;
    }
    owner ??= (async () => {
        const locks = await self.navigator.locks.query();
        const held = locks.held?.find(lock => lock.name === 'honolink-peer');
        if (held?.clientId) {
            const client = await self.clients.get(held.clientId);
            if (client) return client;
        }
        return self.clients.get(clientId);
    })();
    return owner;
}
let standalone: Promise<boolean> | undefined = import.meta.env.MODE === 'honolink' ? Promise.resolve(true) : undefined;
self.addEventListener('message', event => {
    if (event.data?.type !== 'honolink-ready' || !event.source || !('id' in event.source)) return;
    const id = event.source.id;
    event.waitUntil(connectionOwner(id).then(client => {
        if (!client) return event.ports[0].postMessage('closed');
        client.postMessage(event.data, [event.ports[0]]);
    }));
});
self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin || !url.pathname.startsWith('/api/') || !event.clientId) return;
    event.respondWith((async () => {
        standalone ??= matchPrecache('/honolink.json').then(async config => (await config!.json()).standalone);
        if (!await standalone && !remoteClients.has(event.clientId)) {
            try {
                return await fetch(request);
            } catch (error) {
                if (request.method !== 'GET') throw error;
            }
        }
        const client = await connectionOwner(event.clientId);
        if (!client) return Response.error();
        if (client.id !== event.clientId) {
            (await self.clients.get(event.clientId))?.postMessage({type: 'honolink-shared'});
        }
        const {port1, port2} = new MessageChannel();
        // ログインは control チャネルで確認済み。HTTP の資格情報は転送対象から外す。
        const headers = Object.fromEntries([...request.headers].filter(([name]) =>
            ['range', 'if-range', 'if-none-match', 'if-modified-since', 'accept', 'content-type', 'last-event-id'].includes(name)));
        const meta = {method: request.method, path: url.pathname + url.search, headers};
        const body = request.body ? await request.arrayBuffer() : null;
        client.postMessage({type: 'honolink-http', meta, body}, [port2]);
        return new Promise<Response>((resolve, reject) => {
            let ended = false;
            let received = 0;
            let controller: ReadableStreamDefaultController<Uint8Array>;
            const cancel = () => {
                ended = true;
                port1.postMessage('cancel');
                port1.close();
            };
            const stream = new ReadableStream<Uint8Array>({
                start(value) { controller = value; },
                pull() {
                    while (received >= 65536) {
                        port1.postMessage('ack');
                        received -= 65536;
                    }
                },
                cancel,
            });
            request.signal.addEventListener('abort', () => {
                cancel();
                reject(request.signal.reason);
            });
            port1.onmessage = ({data}) => {
                if (ended) return;
                if (data === 'closed') {
                    remoteClients.delete(event.clientId);
                    const error = new Error('HonoLink disconnected');
                    controller.error(error);
                    reject(error);
                    port1.close();
                } else if (data === 'end') {
                    controller.close();
                    port1.close();
                } else if (data instanceof ArrayBuffer) {
                    received += data.byteLength;
                    controller.enqueue(new Uint8Array(data));
                } else {
                    remoteClients.add(event.clientId);
                    data.headers['x-honomitv-remote'] = '1';
                    const empty = request.method === 'HEAD' || [204, 205, 304].includes(data.status);
                    resolve(new Response(empty ? null : stream, data));
                }
            };
        });
    })());
});

// 通常画面は従来の generateSW と同じく index.html へ戻す
// API・Cloudflare 内部 URL に加え、別 Service Worker が所有するデータ放送 VFS と明示的な PWA 無効化要求は対象外にする
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), {
    denylist: [/^\/api/, /^\/cdn-cgi/, /^\/data-broadcast(?:\/|$)/, /[?&]pwa=false/],
}));

// 保存済み HLS は /local/offline-videos/ 以下の仮想 URL として CacheStorage から返す
self.addEventListener('fetch', (event) => {
    const requestURL = new URL(event.request.url);
    if (requestURL.origin === self.location.origin && OfflineVideoStorage.isLocalOfflineVideoPathname(requestURL.pathname)) {
        event.respondWith(OfflineVideoStorage.getResponse(event.request));
    }
});

// Background Fetch が全データを保持し終えた後、ページが閉じていても同じ保存処理を完了させる
self.addEventListener('backgroundfetchsuccess', (event: BackgroundFetchEvent) => {
    event.waitUntil((async () => {
        const jobID = event.registration.id.replace('konomitv-offline-', '');
        try {
            const records = await event.registration.matchAll();
            if (records.length !== 1) {
                throw new Error(`Unexpected background fetch record count: ${records.length}`);
            }
            await OfflineVideos.finalizeResponse(jobID, await records[0].responseReady);
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Background fetch response processing failed.';
            await OfflineVideos.markJobFailed(jobID, message);
            throw error;
        }
    })());
});

// ブラウザが報告した失敗理由を保存し、次回 KonomiTV を開いたときにアプリ内で確認できるようにする
self.addEventListener('backgroundfetchfail', (event: BackgroundFetchEvent) => {
    event.waitUntil((async () => {
        const jobID = event.registration.id.replace('konomitv-offline-', '');
        const failureMessages: Record<BackgroundFetchRegistration['failureReason'], string> = {
            '': '原因を特定できませんでした。',
            'aborted': 'ブラウザによって保存が中止されました。',
            'bad-status': 'サーバーがエラーを返しました。',
            'fetch-error': '通信に失敗しました。',
            'quota-exceeded': '端末の空き容量が不足しています。',
            'download-total-exceeded': '受信量がブラウザへ通知した容量を超えました。',
        };
        await OfflineVideos.markJobFailed(jobID, `バックグラウンド保存に失敗しました。${failureMessages[event.registration.failureReason]}`);
    })());
});

// ブラウザ UI または KonomiTV からキャンセルされたジョブの断片を削除する
self.addEventListener('backgroundfetchabort', (event: BackgroundFetchEvent) => {
    event.waitUntil((async () => {
        const jobID = event.registration.id.replace('konomitv-offline-', '');
        await OfflineVideos.markJobCancelled(jobID);
    })());
});
