<template>
    <v-dialog :model-value="true" max-width="480" :persistent="isInFlight" @update:model-value="close">
        <v-card class="honolink-dialog">
            <div class="honolink-dialog__header">
                <div class="honolink-dialog__icon" :class="headerIconClass">
                    <Icon :icon="headerIcon" width="26" />
                </div>
                <v-card-title class="honolink-dialog__title pa-0">
                    {{headerTitle}}
                </v-card-title>
            </div>

            <v-card-text class="honolink-dialog__body pt-3 pb-0">
                <!-- 解除モード -->
                <template v-if="session?.honolink_enabled">
                    <div class="honolink-device-chip">
                        <Icon :icon="session.login_method === 'Pairing' ? 'fluent:tv-24-regular' : 'fluent:desktop-24-regular'" width="20" />
                        <span class="honolink-device-chip__name">{{session.device_name}}</span>
                        <span class="honolink-device-chip__badge">HonoLink 有効</span>
                    </div>
                    <p class="honolink-dialog__desc mt-3">
                        この端末の外出先からの接続を終了します。宅内ネットワークからのログインは維持されます。
                    </p>
                </template>

                <!-- PIN 入力モード -->
                <form v-else-if="!attempt" class="honolink-form" @submit.prevent="act">
                    <div v-if="session" class="honolink-device-chip mb-3">
                        <Icon :icon="session.login_method === 'Pairing' ? 'fluent:tv-24-regular' : 'fluent:desktop-24-regular'" width="20" />
                        <span class="honolink-device-chip__name">{{session.device_name}}</span>
                    </div>
                    <p class="honolink-dialog__desc">
                        {{session ? '対象端末で' : '新しい端末で'}}「HonoLink」を選び、表示された PIN を入力してください。{{session ? '' : 'ブラウザの場合は WEB- も含めて入力します。'}}
                    </p>
                    <v-text-field
                        v-model="formattedPin"
                        class="honolink-pin-input mt-4"
                        label="HonoLink PIN"
                        placeholder="ABCD EFGH"
                        color="primary"
                        variant="outlined"
                        hide-details
                        autofocus
                        :disabled="busy"
                        autocomplete="one-time-code"
                        autocapitalize="characters"
                        :spellcheck="false"
                    />
                    <div class="honolink-note mt-4">
                        <Icon icon="fluent:shield-lock-20-regular" width="18" class="honolink-note__icon" />
                        <span>接続を許可すると、解除またはログアウトするまで自宅のサーバーが HonoLink で待ち受けます。映像は端末へ直接送信されます。</span>
                    </div>
                </form>

                <!-- 確認番号の照合モード -->
                <template v-else-if="attempt.state === 'verify'">
                    <div v-if="attempt.device_name" class="honolink-device-chip mb-3">
                        <Icon icon="fluent:phone-laptop-20-regular" width="20" />
                        <span class="honolink-device-chip__name">{{attempt.device_name}}</span>
                    </div>
                    <p class="honolink-dialog__desc">
                        「{{userStore.user?.name}}」として連携します。端末と同じ確認番号ですか？
                    </p>
                    <div class="honolink-code-box" aria-label="確認番号">
                        <span class="honolink-code-box__label">確認番号</span>
                        <strong class="honolink-code-box__value">
                            {{attempt.verification?.slice(0, 5)}} {{attempt.verification?.slice(5)}}
                        </strong>
                    </div>
                    <div class="honolink-note honolink-note--caution">
                        <Icon icon="fluent:warning-20-regular" width="18" class="honolink-note__icon" />
                        <span>番号が異なる場合や心当たりがない場合はキャンセルしてください。</span>
                    </div>
                </template>

                <!-- 接続中 / 端末側の許可待ち -->
                <div v-else class="honolink-status" role="status" aria-live="polite">
                    <v-progress-circular indeterminate color="primary" size="42" width="3.5" />
                    <div class="honolink-status__text">
                        <strong>{{attempt.state === 'pending' ? '端末側の許可を待っています…' : '端末に接続しています…'}}</strong>
                        <span>{{attempt.state === 'pending' ? '端末の画面で「許可」を選択してください。' : '安全な直接接続を確立しています。'}}</span>
                    </div>
                </div>

                <v-alert v-if="error" type="error" variant="tonal" density="comfortable" class="mt-4">
                    {{error}}
                </v-alert>
            </v-card-text>

            <v-card-actions class="honolink-dialog__actions pt-5 px-6 pb-6">
                <v-spacer />
                <v-btn variant="text" height="42" class="px-3" @click="close">
                    <Icon icon="fluent:dismiss-16-filled" width="18" />
                    <span class="ml-1">キャンセル</span>
                </v-btn>
                <v-btn
                    v-if="!attempt || attempt.state === 'verify' || error"
                    :color="session?.honolink_enabled ? 'error' : 'secondary'"
                    variant="flat"
                    height="42"
                    class="px-4 honolink-dialog__primary-btn"
                    :loading="busy"
                    :disabled="!session?.honolink_enabled && !attempt && !valid"
                    @click="act"
                >
                    <Icon :icon="actionIcon" width="18" />
                    <span class="ml-1">{{actionLabel}}</span>
                </v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';

import type { ILoginSession } from '@/services/Users';

import Message from '@/message';
import APIClient from '@/services/APIClient';
import useUserStore from '@/stores/UserStore';

interface IAttempt {
    id: string;
    state: 'connecting' | 'verify' | 'pending' | 'connected' | 'failed';
    device_name: string | null;
    verification: string | null;
    error: string | null;
}

const props = defineProps<{session: ILoginSession | null}>();
const userStore = useUserStore();
const emit = defineEmits<{close: []; changed: []}>();
const pin = ref('');
const formattedPin = computed({
    get: () => {
        if (pin.value.startsWith('WEB-')) return pin.value;
        return pin.value.length > 4 ? `${pin.value.slice(0, 4)} ${pin.value.slice(4)}` : pin.value;
    },
    set: (value: string) => {
        const input = value.toUpperCase().replace(/\s/g, '');
        if (!props.session && input.startsWith('WEB-')) {
            pin.value = 'WEB-' + input.slice(4).replace(/[^A-Z0-9]/g, '').slice(0, 8);
        } else {
            pin.value = input.replace(/[^A-Z0-9]/g, '').slice(0, 8);
        }
        error.value = '';
    },
});
const normalized = computed(() => pin.value.replace(/^WEB-/, ''));
const valid = computed(() => /^[A-HJ-NP-Z2-9]{8}$/.test(normalized.value));
const busy = ref(false);
const error = ref('');
const attempt = ref<IAttempt | null>(null);
const path = '/users/me/honolink';
let timer: ReturnType<typeof setTimeout>;
let closed = false;

const isInFlight = computed(() =>
    busy.value || attempt.value?.state === 'connecting' || attempt.value?.state === 'pending',
);

const headerTitle = computed(() => {
    if (props.session?.honolink_enabled) return 'HonoLink を解除';
    if (attempt.value?.state === 'verify') return '確認番号を照合';
    return 'HonoLink で接続';
});

const headerIcon = computed(() => {
    if (props.session?.honolink_enabled) return 'fluent:link-dismiss-20-regular';
    if (attempt.value?.state === 'verify') return 'fluent:shield-checkmark-20-regular';
    return 'fluent:link-20-regular';
});

const headerIconClass = computed(() => ({
    'honolink-dialog__icon--danger': Boolean(props.session?.honolink_enabled),
    'honolink-dialog__icon--verify': attempt.value?.state === 'verify',
}));

const actionIcon = computed(() => {
    if (error.value) return 'fluent:arrow-clockwise-20-regular';
    if (props.session?.honolink_enabled) return 'fluent:link-dismiss-20-regular';
    if (attempt.value) return 'fluent:checkmark-20-regular';
    return 'fluent:link-20-regular';
});

const actionLabel = computed(() => {
    if (error.value) return '再試行';
    if (props.session?.honolink_enabled) return '解除';
    if (attempt.value) return '許可';
    return '接続';
});

function close() {
    emit('close');
}

onUnmounted(() => {
    closed = true;
    clearTimeout(timer);
    if (attempt.value) void APIClient.delete(`${path}/${attempt.value.id}`);
});

async function act() {
    if (busy.value) return;
    if (!props.session?.honolink_enabled && !attempt.value && !valid.value) return;
    clearTimeout(timer);
    busy.value = true;
    const target = props.session;
    error.value = '';
    try {
        if (target?.honolink_enabled) {
            const response = await APIClient.delete(`/users/me/sessions/${target.id}/honolink`);
            if (response.type === 'error') {
                error.value = '解除できませんでした。接続を確認してください。';
                return;
            }
            emit('changed');
            close();
            return;
        }
        const current = attempt.value;
        if (current && current.state !== 'verify') {
            await poll(current.id);
            return;
        }
        const response = current ? await APIClient.post<IAttempt>(`${path}/${current.id}`) :
            await APIClient.post<IAttempt>(path, {
                pin: normalized.value, session_id: target?.id,
                application_id: pin.value.startsWith('WEB-') ? 'honomitv-web' : 'honorebi',
            });
        if (response.type === 'error') {
            error.value = response.data.detail === 'HONOLINK_DISABLED' ? '管理者が HonoLink をオフにしています。サーバー管理者にお問い合わせください。' :
                response.status === 429 ? '操作が多すぎます。時間をおいて再試行してください。' : '接続できませんでした。PIN と接続を確認してください。';
            return;
        }
        if (closed) {
            await APIClient.delete(`${path}/${response.data.id}`);
            return;
        }
        update(response.data);
    } finally {
        busy.value = false;
    }
}

async function poll(id: string) {
    const previous = attempt.value;
    const response = await APIClient.get<IAttempt>(`${path}/${id}`);
    if (closed || previous !== attempt.value || (busy.value && previous?.state === 'verify')) return;
    if (response.type === 'error') {
        if (response.status === 404) attempt.value = null;
        error.value = '連携状態を確認できませんでした。再試行してください。';
        return;
    }
    update(response.data);
}

function update(value: IAttempt) {
    attempt.value = value;
    if (value.state === 'connected') {
        attempt.value = null;
        Message.success('HonoLink で接続しました。');
        emit('changed');
        close();
    } else if (value.state === 'failed') {
        attempt.value = null;
        error.value = value.error === 'rate_limited' ? '時間をおいて再試行してください。' : '接続できませんでした。端末で新しい PIN を発行してください。';
    } else {
        timer = setTimeout(() => poll(value.id), value.state === 'verify' ? 3000 : 1000);
    }
}
</script>

<style lang="scss" scoped>
.honolink-dialog {
    border-radius: 14px !important;
    background: rgb(var(--v-theme-background-lighten-1)) !important;
    border: 1px solid rgba(var(--v-theme-on-background), 0.1);

    &__header {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 22px 24px 0;
        @include smartphone-vertical {
            padding: 18px 18px 0;
        }
    }

    &__icon {
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        width: 44px;
        height: 44px;
        border-radius: 12px;
        background: rgba(var(--v-theme-primary), 0.16);
        color: rgb(var(--v-theme-primary-lighten-1));

        &--danger {
            background: rgba(var(--v-theme-error), 0.16);
            color: rgb(var(--v-theme-error-lighten-1));
        }

        &--verify {
            background: rgba(var(--v-theme-success), 0.16);
            color: rgb(var(--v-theme-success-lighten-1));
        }
    }

    &__title {
        font-size: 19px;
        font-weight: 700;
        line-height: 1.3;
        color: rgb(var(--v-theme-text));
    }

    &__body {
        padding-left: 24px !important;
        padding-right: 24px !important;
        overflow-wrap: anywhere;
        line-height: 1.7;
        @include smartphone-vertical {
            padding-left: 18px !important;
            padding-right: 18px !important;
        }
    }

    &__desc {
        margin: 0;
        font-size: 14px;
        color: rgb(var(--v-theme-text-darken-1));
        line-height: 1.65;
    }

    &__actions {
        gap: 8px;
        @include smartphone-vertical {
            padding-left: 18px !important;
            padding-right: 18px !important;
        }
    }

    &__primary-btn {
        border-radius: 7px;
        font-weight: 600;
        letter-spacing: 0;
    }
}

.honolink-device-chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    padding: 8px 12px;
    border-radius: 9px;
    background: rgb(var(--v-theme-background-lighten-2));
    color: rgb(var(--v-theme-text));
    font-size: 13.5px;

    &__name {
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    &__badge {
        flex-shrink: 0;
        padding: 2px 7px;
        border-radius: 5px;
        background: rgba(var(--v-theme-success), 0.18);
        color: rgb(var(--v-theme-success-lighten-2));
        font-size: 11px;
        font-weight: 600;
    }
}

.honolink-pin-input :deep(input) {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 1.5rem;
    font-weight: 700;
    letter-spacing: 0.18em;
    text-align: center;
    text-transform: uppercase;
}

.honolink-code-box {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    margin: 16px 0;
    padding: 18px 16px;
    border-radius: 12px;
    background: rgb(var(--v-theme-background-lighten-2));
    border: 1px solid rgba(var(--v-theme-primary), 0.35);

    &__label {
        font-size: 11.5px;
        font-weight: 600;
        letter-spacing: 0.08em;
        color: rgb(var(--v-theme-text-darken-1));
    }

    &__value {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 1.85rem;
        font-weight: 700;
        letter-spacing: 0.14em;
        font-variant-numeric: tabular-nums;
        color: rgb(var(--v-theme-text));
        @include smartphone-vertical {
            font-size: 1.55rem;
            letter-spacing: 0.1em;
        }
    }
}

.honolink-note {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 11px 13px;
    border-radius: 9px;
    background: rgba(var(--v-theme-background), 0.55);
    color: rgb(var(--v-theme-text-darken-1));
    font-size: 12.5px;
    line-height: 1.6;

    &__icon {
        flex-shrink: 0;
        margin-top: 2px;
        color: rgb(var(--v-theme-primary-lighten-1));
    }

    &--caution {
        background: rgba(var(--v-theme-warning), 0.12);
        color: rgb(var(--v-theme-warning-lighten-3));

        .honolink-note__icon {
            color: rgb(var(--v-theme-warning-lighten-1));
        }
    }
}

.honolink-status {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 14px;
    padding: 24px 12px 12px;

    &__text {
        display: flex;
        flex-direction: column;
        gap: 4px;

        strong {
            font-size: 15px;
            color: rgb(var(--v-theme-text));
        }

        span {
            font-size: 13px;
            color: rgb(var(--v-theme-text-darken-1));
        }
    }
}

// 横向きのスマホでも確認番号と許可ボタンを同時に表示する。
@include smartphone-horizontal {
    .honolink-dialog {
        &__header { padding-top: 10px; }
        &__icon { width: 32px; height: 32px; }
        &__body { padding-top: 8px !important; overflow-y: auto; min-height: 0; }
        &__actions { padding-top: 8px !important; padding-bottom: 10px !important; }
    }
    .honolink-device-chip { padding: 4px 8px; margin-bottom: 5px !important; }
    .honolink-code-box { flex-direction: row; justify-content: center; gap: 16px; margin: 8px 0; padding: 6px 10px; }
    .honolink-note { padding: 6px 10px; }
}
</style>
