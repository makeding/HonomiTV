<template>
    <v-app>
        <v-main class="d-flex align-center justify-center pa-4">
            <v-card class="pa-6" max-width="460" width="100%" rounded="lg">
                <h1 class="text-h6 font-weight-bold mb-3">HonoLink で接続</h1>
                <template v-if="installFailed">
                    <p>アプリを準備できませんでした。通信環境とブラウザのサイト設定を確認してください。</p>
                    <v-btn class="mt-5" color="secondary" block @click="cancel">再読み込み</v-btn>
                </template>
                <template v-else-if="connected && failed">
                    <p role="alert">{{failed}}</p>
                    <v-btn class="mt-5" color="secondary" block :loading="waiting" @click="resume">再接続</v-btn>
                </template>
                <template v-else-if="connected">
                    <p>{{ready ? '自宅のサーバーに接続しています...' : '視聴に必要なファイルを準備しています...'}}</p>
                    <v-progress-linear class="mt-5" color="primary" indeterminate />
                </template>
                <template v-else-if="failed">
                    <p role="alert">{{failed}}</p>
                    <v-btn class="mt-5" color="secondary" block @click="start">{{needsPairing ? '連携し直す' : '再試行'}}</v-btn>
                </template>
                <template v-else-if="verification">
                    <p class="text-break">{{host}} に表示された確認番号と一致することを確認し、自宅の HonomiTV で「許可」を押してください。</p>
                    <p class="text-h5 text-center my-4">{{verification.slice(0, 5)}} {{verification.slice(5)}}</p>
                    <v-progress-linear class="mb-4" color="primary" indeterminate />
                    <v-btn variant="text" block @click="cancel">キャンセル</v-btn>
                </template>
                <template v-else-if="pin">
                    <p>自宅の HonomiTV の「設定」→「アカウント」→「外出先の端末を HonoLink で連携」に、次の PIN を入力してください。</p>
                    <p class="text-h6 text-center my-4" style="user-select: all">WEB-{{pin}}</p>
                    <v-btn variant="text" block @click="cancel">キャンセル</v-btn>
                </template>
                <template v-else>
                    <p>自宅の HonomiTV と連携して、ライブや録画を視聴できます。</p>
                    <v-btn class="mt-5" color="secondary" block :loading="waiting" @click="start">連携を開始</v-btn>
                </template>
            </v-card>
        </v-main>
    </v-app>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';

import { connectionError, pairHonoLink } from '@/services/HonoLink';

const props = defineProps<{signedIn: boolean}>();
const emit = defineEmits<{connected: []}>();
const connected = ref(props.signedIn);
const ready = ref(!!navigator.serviceWorker?.controller);
const installFailed = ref(false);
const pin = ref('');
const host = ref('');
const verification = ref('');
const waiting = ref(false);
const failed = ref('');
const needsPairing = ref(false);

// 連携と並行してプリキャッシュを進め、両方が完了してから視聴画面に移る。
onMounted(async () => {
    if (ready.value) return;
    try {
        const registration = await navigator.serviceWorker.register('/sw.js');
        const worker = registration.installing ?? registration.waiting ?? registration.active;
        if (!worker) throw new Error('Service worker installation failed');
        const update = () => {
            ready.value = worker.state === 'activated';
            installFailed.value = worker.state === 'redundant';
        };
        worker.addEventListener('statechange', update);
        update();
    } catch {
        installFailed.value = true;
    }
});

// API のタイムアウトを開始する前に、共有先のタブでログインの確認まで完了する。
function resume() {
    waiting.value = true;
    const {port1, port2} = new MessageChannel();
    port1.onmessage = ({data}) => {
        port1.close();
        waiting.value = false;
        if (data === 'ready') emit('connected');
        else {
            needsPairing.value = data.needsPairing === true;
            if (needsPairing.value) connected.value = false;
            failed.value = data.error ?? '接続を管理しているタブが閉じられました。再接続してください。';
        }
    };
    navigator.serviceWorker.controller!.postMessage({type: 'honolink-ready'}, [port2]);
}

watch([connected, ready], () => {
    if (!connected.value || !ready.value) return;
    if (!navigator.serviceWorker.controller) location.reload();
    else resume();
}, {immediate: true});

function cancel() {
    location.reload();
}

async function start() {
    failed.value = '';
    waiting.value = true;
    pin.value = '';
    verification.value = '';
    try {
        await pairHonoLink({
            showPin(value) { pin.value = value; },
            showVerification(name, code) {
                host.value = name;
                verification.value = code;
                waiting.value = false;
            },
        });
        connected.value = true;
    } catch (error) {
        failed.value = connectionError(error);
        waiting.value = false;
    }
}
</script>
