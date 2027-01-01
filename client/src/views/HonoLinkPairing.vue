<template>
    <v-app>
        <v-main class="d-flex align-center justify-center pa-4">
            <v-card class="pa-6" max-width="460" width="100%" rounded="lg">
                <h1 class="text-h6 font-weight-bold mb-3">HonoLink で接続</h1>
                <template v-if="installFailed">
                    <p>アプリを準備できませんでした。通信環境とブラウザのサイト設定を確認してください。</p>
                    <v-btn class="mt-5" color="secondary" block @click="cancel">再読み込み</v-btn>
                </template>
                <template v-else-if="connected">
                    <p>視聴に必要なファイルを準備しています...</p>
                    <v-progress-linear class="mt-5" color="primary" indeterminate />
                </template>
                <template v-else-if="failed">
                    <p>接続できませんでした。自宅のサーバーと通信環境を確認してください。</p>
                    <v-btn class="mt-5" color="secondary" block @click="start">再試行</v-btn>
                </template>
                <template v-else-if="verification">
                    <p class="text-break">{{host}} に表示された確認コードと一致する場合だけ許可してください。</p>
                    <p class="text-h5 text-center my-4">{{verification}}</p>
                    <v-btn color="secondary" block :loading="waiting" @click="confirm">接続を許可</v-btn>
                    <v-btn class="mt-2" variant="text" block @click="cancel">キャンセル</v-btn>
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
import { onMounted, ref, watchEffect } from 'vue';

import { pairHonoLink } from '@/services/HonoLink';

const props = defineProps<{signedIn: boolean}>();
const connected = ref(props.signedIn);
const ready = ref(!!navigator.serviceWorker?.controller);
const installFailed = ref(false);
const pin = ref('');
const host = ref('');
const verification = ref('');
const waiting = ref(false);
const failed = ref(false);
let approve: () => void;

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

watchEffect(() => {
    if (connected.value && ready.value) location.replace('/');
});

function cancel() {
    location.reload();
}

function confirm() {
    waiting.value = true;
    approve();
}

async function start() {
    failed.value = false;
    waiting.value = true;
    pin.value = '';
    verification.value = '';
    try {
        await pairHonoLink({
            showPin(value) { pin.value = value; },
            approve(name, code) {
                host.value = name;
                verification.value = code;
                waiting.value = false;
                return new Promise<void>(resolve => { approve = resolve; });
            },
        });
        connected.value = true;
    } catch {
        failed.value = true;
        waiting.value = false;
    }
}
</script>
