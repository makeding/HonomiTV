import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { openDB } from 'idb';

import APIClient from '@/services/APIClient';
import Utils from '@/utils';

const applet = 'honomitv-web-honomitv';
const application = 'honomitv-web';
const keyAlg = 'ml-dsa-65';
const e2eSuite = 'ml-dsa-65+x25519-ml-kem-768';
const mlDsa65PublicKeySize = 1952;
const mlKem768CiphertextSize = 1088;
const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s);
const join = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
};
const encode = (data: Uint8Array) => {
    let raw = '';
    for (let i = 0; i < data.length; i++) raw += String.fromCharCode(data[i]);
    return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};
const decode = (s: string) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
const hex = (data: Uint8Array) => Array.from(data, b => b.toString(16).padStart(2, '0')).join('');
const subtle = crypto.subtle;
const hash = async (data: Uint8Array) => new Uint8Array(await subtle.digest('SHA-256', data as BufferSource));
const withU16 = (data: Uint8Array) => join(new Uint8Array([(data.length >>> 8) & 0xff, data.length & 0xff]), data);
const splitU16 = (data: Uint8Array): [Uint8Array, Uint8Array] => {
    check(data.length >= 2);
    const length = (data[0] << 8) | data[1];
    check(data.length >= 2 + length);
    return [data.slice(2, 2 + length), data.slice(2 + length)];
};

interface DeviceKeyPair {
    publicKey: Uint8Array;
    secretKey: Uint8Array;
}

interface Binding {
    keyAlg: string;
    peerAlg: string;
    keys: DeviceKeyPair;
    peer: string;
    session: string;
}

// 認証鍵は設定同期の対象から分離し、ログインごとに非抽出の CryptoKey として保持する。
const database = () => openDB('HonomiTV-HonoLink', 1, {
    upgrade(db) { db.createObjectStore('bindings'); },
});

function check(ok: boolean): asserts ok {
    if (!ok) throw new Error('HonoLink authentication failed');
}

// 非同期の署名検証中に到着したフレームも順に取り出す。
function inbox(socket: WebSocket | RTCDataChannel) {
    const stream = new ReadableStream<string>({
        start(controller) {
            socket.onmessage = event => controller.enqueue(event.data);
            socket.onclose = () => controller.error(new Error('HonoLink disconnected'));
        },
    });
    const reader = stream.getReader();
    return async (type: string) => {
        while (true) {
            const received = await reader.read().catch(error => {
                console.error(`[HonoLink] Disconnected while waiting for ${type}.`, error);
                throw error;
            });
            const frame = JSON.parse(received.value!);
            if (frame.type === type) return frame;
            if (frame.type === 'error') {
                console.error(`[HonoLink] Signaling rejected while waiting for ${type}:`, frame.code);
                if (frame.code === 'offline') throw new Error('offline');
                if (frame.code === 'busy') throw new Error('busy');
                if (frame.code === 'unavailable' && type === 'found') throw new Error('binding_unavailable');
                throw new Error('signal_rejected');
            }
            check(['pending', 'sent', 'closed'].includes(frame.type));
        }
    };
}

interface Pairing {
    showPin: (pin: string) => void;
    showVerification: (name: string, verification: string) => void;
}

async function connect(token: string, binding: Binding, invitation?: string, pairing?: Pairing, fastProbe = false) {
    check(binding.keyAlg === keyAlg && (!!pairing || binding.peerAlg === keyAlg));
    const {keys, session} = binding;
    const local = encode(keys.publicKey);
    const sign = (data: Uint8Array) => ml_dsa65.sign(data, keys.secretKey);
    // 接続が開く前だけ別の入口へ切り替える。challenge は open 直後から受け取る。
    const urls = import.meta.env.VITE_HONOLINK_URL ? [import.meta.env.VITE_HONOLINK_URL] :
        ['wss://hono.fleth.link/v1/pair', 'wss://honolink-api.huggy.moe/v1/pair'];
    let openedSocket: {socket: WebSocket; receive: ReturnType<typeof inbox>} | undefined;
    for (const url of urls) {
        const socket = new WebSocket(url);
        const readFrame = inbox(socket);
        const connected = await new Promise<boolean>(resolve => {
            const timer = window.setTimeout(() => resolve(false), 8000);
            socket.onopen = () => { clearTimeout(timer); resolve(true); };
            socket.addEventListener('close', () => { clearTimeout(timer); resolve(false); }, {once: true});
        });
        if (connected) {
            openedSocket = {socket, receive: readFrame};
            break;
        }
        socket.close();
    }
    if (!openedSocket) throw new Error('signal_unreachable');
    const {socket: ws, receive} = openedSocket;
    const send = (type: string, fields: object) => ws.send(JSON.stringify({type, request_id: crypto.randomUUID(), ...fields}));
    let pc: RTCPeerConnection | undefined;
    const timeout = window.setTimeout(() => {
        ws.close();
        pc?.close();
    }, pairing ? 300000 : 60000);
    try {
        const challenge = await receive('challenge');
        const proof = ['HonoLink/v1/device', keyAlg, applet, application, local, challenge.nonce].join('\n');
        send('auth', {application_id: application, applet_id: applet, key_alg: keyAlg, public_key: local, signature: encode(sign(bytes(proof)))});
        await receive('ready');
        if (pairing) {
            send('register', {});
            pairing.showPin((await receive('waiting')).pin);
        } else if (invitation) send('claim', {pin: invitation});
        else send('discover', {session});
        const match = await receive(invitation || pairing ? 'matched' : 'found');
        check(match.key_alg === keyAlg);
        if (pairing) {
            binding.peer = match.public_key;
            binding.peerAlg = match.key_alg;
        }
        const peer = binding.peer;
        const host = decode(peer);
        const cid = match.connection_id;
        check(match.public_key === peer && host.length === mlDsa65PublicKeySize && encode(host) === peer && /^[A-Za-z0-9_-]{1,128}$/.test(cid));
        const read = async (type: string) => {
            const frame = await receive(type);
            check(frame.connection_id === cid);
            return frame;
        };

        // HonoLink/e2e/1 (ml-dsa-65+x25519-ml-kem-768): 端末鍵で一時 X25519 + ML-KEM-768 鍵交換を認証する。
        const suiteBytes = bytes(e2eSuite);
        const prefix = bytes(['HonoLink/e2e/1', e2eSuite, applet, application, 'honomitv', invitation || pairing ? 'pair' : 'resume', cid, local, peer, ''].join('\n'));
        const ephemeral = await subtle.generateKey('X25519', false, ['deriveBits']) as CryptoKeyPair;
        const tv = new Uint8Array(await subtle.exportKey('raw', ephemeral.publicKey));
        const kem = ml_kem768.keygen();
        const ek = kem.publicKey;
        const commitment = await hash(join(prefix, tv));
        send('handshake', {connection_id: cid, data: encode(join(new Uint8Array([suiteBytes.length]), suiteBytes, commitment, withU16(ek)))});
        const reply = decode((await read('handshake')).data);
        const [hostEph, sigHost] = splitU16(reply);
        check(hostEph.length === 32 + mlKem768CiphertextSize);
        check(ml_dsa65.verify(sigHost, join(prefix, bytes('host'), commitment, ek, hostEph), host));
        const remoteX = hostEph.slice(0, 32);
        const ssKem = ml_kem768.decapsulate(hostEph.slice(32), kem.secretKey);
        const transcript = join(commitment, ek, hostEph, tv);
        const signature = sign(join(prefix, bytes('tv'), transcript));
        send('handshake', {connection_id: cid, data: encode(join(withU16(tv), signature))});
        const context = await hash(join(prefix, transcript));
        const publicKey = await subtle.importKey('raw', remoteX, 'X25519', false, []);
        const ssX = new Uint8Array(await subtle.deriveBits({name: 'X25519', public: publicKey}, ephemeral.privateKey, 256));
        const ikm = join(ssKem, ssX);
        const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
        const material = await subtle.deriveBits({
            name: 'HKDF', hash: 'SHA-256', salt: context, info: bytes('HonoLink/e2e/1/keys'),
        }, key, 552);
        const outgoing = await subtle.importKey('raw', material.slice(0, 32), 'AES-GCM', false, ['encrypt']);
        const incoming = await subtle.importKey('raw', material.slice(32, 64), 'AES-GCM', false, ['decrypt']);
        // 各方向で独立してフレーム番号を進める。
        let sent = 0;
        const algorithm = (index: number) => ({name: 'AES-GCM', iv: new Uint8Array(12).fill(index, 11), additionalData: context});
        const signal = async (message: object) => {
            const encrypted = await subtle.encrypt(algorithm(sent++), outgoing, bytes(JSON.stringify(message)));
            send('signal', {connection_id: cid, ciphertext: encode(new Uint8Array(encrypted))});
        };
        let index = 0;
        const next = async (type: string) => {
            const encrypted = decode((await read('signal')).ciphertext);
            const data = await subtle.decrypt(algorithm(index++), incoming, encrypted);
            const message = JSON.parse(new TextDecoder().decode(data));
            check(message.type === type);
            return message;
        };
        if (invitation) {
            await signal({type: 'upgrade'});
            await next('accepted');
            send('confirm', {connection_id: cid});
            binding.session = (await read('bound')).session;
            await next('enabled');
            check(Utils.getAccessToken() === token);
            await (await database()).put('bindings', binding, hex(await hash(bytes(token))));
            return;
        }

        if (pairing) {
            await signal({type: 'device', name: 'HonomiTV Web'});
            const remoteHost = await next('host');
            pairing.showVerification(remoteHost.name, hex(new Uint8Array(material.slice(64))).toUpperCase());
            await next('approved');
            await signal({type: 'approved'});
        }

        // 再接続は毎回新しい SDP とログインの証明に結び付ける。
        pc = new RTCPeerConnection({iceServers: import.meta.env.VITE_HONOLINK_URL ? [] : [{urls: 'stun:stun.cloudflare.com:3478'}]});
        const control = pc.createDataChannel('control');
        const direct = inbox(control);
        await pc.setLocalDescription(await pc.createOffer());
        // 一部のネットワークインターフェイスで STUN が応答しなくても、家庭側の
        // 45 秒の期限内に Answer と接続確認まで進めるよう、収集済みの候補で Offer を確定する。
        if (pc.iceGatheringState !== 'complete') {
            const peerConnection = pc;
            await new Promise<void>(resolve => {
                const finish = () => {
                    clearTimeout(timer);
                    peerConnection.onicegatheringstatechange = null;
                    ws.removeEventListener('close', finish);
                    resolve();
                };
                const timer = window.setTimeout(finish, 5000);
                ws.addEventListener('close', finish);
                peerConnection.onicegatheringstatechange = () => {
                    if (peerConnection.iceGatheringState === 'complete') finish();
                };
            });
        }
        if (ws.readyState !== WebSocket.OPEN) throw new Error('HonoLink disconnected');
        const offer = pc.localDescription!.sdp;
        if (!offer.includes('a=candidate:')) throw new Error('ice_failed');
        const header = 'HonoLink/e2e/1/sdp\n' + hex(context) + '\n';
        await signal({type: 'offer', sdp: offer, signature: encode(sign(bytes(header + 'offer\n' + offer)))});
        const answer = await next('answer');
        check(ml_dsa65.verify(decode(answer.signature), bytes(header + 'answer\n' + answer.sdp), host));
        await pc.setRemoteDescription({type: 'answer', sdp: answer.sdp});
        // 自動再接続の先頭 2 回は候補の疎通を短時間で判定し、次は通常の期限まで待つ。
        if (control.readyState !== 'open') {
            await new Promise<void>((resolve, reject) => {
                const fail = () => {
                    clearTimeout(timer);
                    reject(new Error('ice_failed'));
                };
                const timer = window.setTimeout(fail, fastProbe ? 5000 : 45000);
                control.onerror = fail;
                ws.addEventListener('close', fail, {once: true});
                control.onopen = () => {
                    clearTimeout(timer);
                    ws.removeEventListener('close', fail);
                    resolve();
                };
            });
        }
        control.send(JSON.stringify({type: 'hello', device_name: 'HonomiTV Web', capabilities: ['honolink']}));
        const login = await direct('host');
        if (pairing) {
            check(login.proof === '' && (Utils.getAccessToken() ?? '') === token);
            send('confirm', {connection_id: cid});
            control.send(JSON.stringify({type: 'approved'}));
            await direct('approved');
            binding.session = (await read('bound')).session;
            const issued = await direct('connected');
            check(typeof issued.token === 'string' && !!issued.token && (Utils.getAccessToken() ?? '') === token);
            await (await database()).put('bindings', binding, hex(await hash(bytes(issued.token))));
            Utils.saveAccessToken(issued.token);
            // 初回認証を完了した接続でそのまま視聴を開始する。
            control.addEventListener('close', () => pc!.close());
            return pc;
        }
        const digest = await hash(bytes(token.slice(0, token.lastIndexOf('.'))));
        const mac = await subtle.importKey('raw', digest, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
        check(login.proof === hex(new Uint8Array(await subtle.sign('HMAC', mac, bytes(header + offer + '\n' + answer.sdp)))));
        check(Utils.getAccessToken() === token);
        control.send(JSON.stringify({type: 'resume', token}));
        check((await direct('connected')).token === token);
        control.addEventListener('close', () => pc!.close());
        return pc;
    } catch (error) {
        pc?.close();
        throw error;
    } finally {
        clearTimeout(timeout);
        ws.close();
    }
}

export async function pairHonoLink(pairing: Pairing) {
    const keys = ml_dsa65.keygen();
    const pc = await connect(Utils.getAccessToken() ?? '', {keyAlg, peerAlg: keyAlg, keys, peer: '', session: ''}, undefined, pairing);
    const token = Utils.getAccessToken();
    check(!!pc && !!token);
    await acquire(token, pc);
}

export async function allowHonoLink() {
    const token = Utils.getAccessToken();
    // 宅内での連携は通常の HTTP と WebSocket で完了し、初回表示中も許可できる。
    check(token !== null && !!navigator.serviceWorker);
    const keys = ml_dsa65.keygen();
    const response = await APIClient.post<{public_key: string; key_alg?: string; pin: string}>('/users/me/honolink-upgrade', {
        application_id: application, key_alg: keyAlg, public_key: encode(keys.publicKey),
    });
    if (response.type === 'error') {
        APIClient.showGenericError(response, 'HonoLink を許可できませんでした。');
        return;
    }
    check((response.data.key_alg ?? keyAlg) === keyAlg);
    await connect(token, {keyAlg, peerAlg: keyAlg, keys, peer: response.data.public_key, session: ''}, response.data.pin);
}

let active: {token: string; peer: Promise<RTCPeerConnection>} | undefined;
let shared = false;

// 独立サイトと、宅内 HTTP から直結に切り替わったページでは、要求を接続元の Window から送る。
export function usesHonoLinkTransport(): boolean {
    return import.meta.env.MODE === 'honolink' || shared || (active !== undefined && active.token === Utils.getAccessToken());
}

// 同時に届いた番組表や画像の要求は同じ接続の確立を待ち、要求ごとにチャネルを開く。
async function resume(token: string) {
    const binding: Binding | undefined = await (await database()).get('bindings', hex(await hash(bytes(token))));
    if (!binding || binding.keyAlg !== keyAlg || binding.peerAlg !== keyAlg) throw new Error('binding_incompatible');
    let ice = 0;
    let signal = 0;
    let offline = 0;
    while (true) {
        check(Utils.getAccessToken() === token);
        try {
            const pc = await connect(token, binding, undefined, undefined, ice < 2);
            check(!!pc);
            return pc;
        } catch (error) {
            if (!(error instanceof Error)) throw error;
            let delay: number | undefined;
            switch (error.message) {
                case 'ice_failed': delay = [350, 1000][ice++]; break;
                case 'signal_unreachable':
                case 'HonoLink disconnected': delay = [1000, 3000][signal++]; break;
                case 'offline': delay = [2000][offline++]; break;
            }
            if (delay === undefined) throw error;
            await Utils.sleep(delay / 1000);
        }
    }
}

export async function forgetHonoLink() {
    shared = false;
    const token = Utils.getAccessToken();
    if (!token) return;
    const connection = active;
    active = undefined;
    if (connection) void connection.peer.then(pc => pc.close(), () => undefined);
    await (await database()).delete('bindings', hex(await hash(bytes(token))));
}

let ownerToken: string | undefined;
// 同じログインの並列要求は再接続中も一つの Promise を共有する。
function acquire(token: string, paired?: RTCPeerConnection) {
    if (active?.token === token) return active.peer;
    const connection = {token, peer: paired ? Promise.resolve(paired) : resume(token)};
    active = connection;
    void connection.peer.then(pc => {
        if (active !== connection) {
            pc.close();
            return;
        }
        ownerToken = token;
        const closed = new Promise<void>(resolve => {
            pc.onconnectionstatechange = () => {
                if (pc.connectionState !== 'failed' && pc.connectionState !== 'closed') return;
                if (active === connection) active = undefined;
                pc.close();
                resolve();
            };
        });
        void navigator.locks.request('honolink-peer', () => closed);
    }, () => {
        if (active === connection) active = undefined;
    });
    return connection.peer;
}

export function listenHonoLink() {
    // 復帰時に接続が失われていれば新しい ICE 候補で再開する。
    const recover = async () => {
        const connection = active;
        const token = Utils.getAccessToken();
        if (!token || ownerToken !== token || document.hidden || !navigator.onLine) return;
        if (!connection) {
            await acquire(token);
            return;
        }
        const pc = await connection.peer;
        if (connection !== active || pc.connectionState === 'connected') return;
        active = undefined;
        pc.close();
        await acquire(connection.token);
    };
    const onResume = () => void recover().catch(error => console.warn('HonoLink resume failed:', error));
    window.addEventListener('online', onResume);
    navigator.connection?.addEventListener('change', onResume);
    document.addEventListener('visibilitychange', onResume);
    navigator.serviceWorker?.addEventListener('message', async ({data, ports}) => {
        if (data?.type === 'honolink-shared') shared = true;
        if (data?.type !== 'honolink-http' && data?.type !== 'honolink-ready') return;
        const port = ports[0];
        const token = Utils.getAccessToken();
        let channel: RTCDataChannel | undefined;
        try {
            check(!!token);
            const pc = await acquire(token);
            check(Utils.getAccessToken() === token);
            if (data.type === 'honolink-ready') {
                port.postMessage('ready');
                port.close();
                return;
            }
            const dc = channel = pc.createDataChannel('http');
            dc.binaryType = 'arraybuffer';
            port.onmessage = ({data: action}) => {
                if (action === 'cancel') dc.close();
                else if (dc.readyState === 'open') dc.send('ack');
            };
            const sendRequest = () => {
                dc.onopen = null;
                dc.send(JSON.stringify(data.meta));
                if (data.body) dc.send(data.body);
                dc.send('end');
            };
            dc.onmessage = ({data: frame}) => {
                if (frame instanceof ArrayBuffer) port.postMessage(frame, [frame]);
                else port.postMessage(frame === 'end' ? 'end' : JSON.parse(frame));
            };
            dc.onclose = () => {
                port.postMessage('closed');
                port.close();
            };
            if (dc.readyState === 'open') sendRequest();
            else dc.onopen = sendRequest;
        } catch (error) {
            channel?.close();
            if (data.type === 'honolink-ready') {
                const reason = error instanceof Error ? error.message : '';
                port.postMessage({
                    error: connectionError(error),
                    needsPairing: reason === 'binding_incompatible' || reason === 'binding_unavailable',
                });
            } else {
                port.postMessage('closed');
            }
            port.close();
        }
    });
}

// 画面へは端末鍵や SDP を含まない、失敗箇所を示すメッセージだけを渡す。
export function connectionError(error: unknown): string {
    console.error('[HonoLink] Connection failed:', error);
    const reason = error instanceof Error ? error.message : '';
    switch (reason) {
        case 'offline': return '自宅のサーバーがオフラインです。サーバーと HonoLink の起動を確認してください。';
        case 'busy': return '接続先が混み合っています。少し待ってから再試行してください。';
        case 'binding_incompatible': return 'このブラウザの連携情報が見つからないか、以前の形式です。新しい PIN で連携し直してください。';
        case 'binding_unavailable': return '登録した接続先を見つけられません。自宅のサーバーで連携を確認し、新しい PIN で連携し直してください。';
        case 'signal_unreachable': return 'HonoLink の待ち合わせサーバーに接続できません。';
        case 'signal_rejected': return 'HonoLink の待ち合わせサーバーが要求を拒否しました。';
        case 'ice_failed': return 'WebRTC の直接接続に失敗しました。ネットワークを確認してください。';
        case 'HonoLink disconnected': return '接続の確立中に通信が切断されました。';
        case 'HonoLink authentication failed': return '接続先またはログインの認証に失敗しました。';
        default: return error instanceof Error ? `接続に失敗しました。(${error.name})` : '接続に失敗しました。';
    }
}
