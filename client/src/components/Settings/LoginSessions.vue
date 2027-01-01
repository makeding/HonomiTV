<template>
    <section class="settings__item" aria-labelledby="honolink-title">
        <div class="sessions__link-setting" :class="{'sessions__link-setting--enabled': linkEnabled === true}">
            <div class="sessions__link-icon" :class="{'sessions__link-icon--enabled': linkEnabled === true}">
                <Icon icon="fluent:link-20-regular" width="22" />
            </div>
            <div class="sessions__link-info">
                <div class="sessions__link-title">
                    <h3 id="honolink-title">HonoLink で外出先から接続</h3>
                    <span v-if="linkEnabled === true" class="sessions__badge sessions__badge--honolink">有効</span>
                    <span v-else-if="linkEnabled === false" class="sessions__badge sessions__badge--muted">オフ</span>
                </div>
                <p class="sessions__link-desc">
                    {{linkEnabled === null ? (loading ? '読み込み中…' : '設定を取得できません。') :
                        linkEnabled ? '外出先からでもルーター設定なしで自宅のライブや録画を視聴できます。宅内でログイン済みの端末は、Honorebi の「HonoLink」から有効にできます。' :
                            isAdmin ? '外出先からでもルーター設定なしで自宅のライブや録画を視聴できる機能です。現在はサーバー全体でオフになっています。' : '現在オフになっています。利用するにはサーバー管理者に有効化を依頼してください。'}}
                </p>
            </div>
            <v-btn v-if="linkEnabled === null && !loading" variant="text" size="small" @click="refresh">再試行</v-btn>
            <v-switch v-else-if="isAdmin" aria-label="HonoLink" color="primary" hide-details inset
                :model-value="linkEnabled === true" :disabled="linkEnabled === null || switching || loading"
                @click.prevent="changeLinkSetting" @keydown.space.prevent="changeLinkSetting" />
        </div>
        <v-dialog v-model="disclaimer" max-width="480" :persistent="switching">
            <v-card class="sessions-dialog sessions-disclaimer">
                <div class="sessions-disclaimer__header">
                    <div class="sessions-disclaimer__icon">
                        <Icon icon="fluent:link-20-regular" width="26" />
                    </div>
                    <v-card-title class="sessions-disclaimer__title pa-0">HonoLink を有効にする</v-card-title>
                </div>
                <v-card-text class="sessions-disclaimer__body pt-3 pb-0">
                    <p class="sessions-disclaimer__lead">
                        有効にすると、このサーバーのすべてのユーザーがログイン済みの対応端末から、ルーターのポート開放なしで外出先からライブや録画を視聴できるようになります。連携中はサーバーが HonoLink に接続し、映像は端末同士で直接送信されます（中継サーバーは通りません）。
                    </p>
                    <div class="sessions-disclaimer__box mt-4">
                        <div class="sessions-disclaimer__box-heading">
                            <Icon icon="fluent:info-20-regular" width="17" />
                            <span>ご利用にあたって</span>
                        </div>
                        <p class="sessions-disclaimer__box-text">
                            HonoLink は huggy が無償で提供している機能です。通信環境によって接続の速度や可否が異なる場合があり、予告なく仕様変更・一時停止・提供終了となることがあります。ご利用に伴う損害については責任を負いかねますので、あらかじめご了承ください。
                        </p>
                    </div>
                </v-card-text>
                <v-card-actions class="sessions-disclaimer__actions pt-5 px-6 pb-6">
                    <v-spacer />
                    <v-btn variant="text" height="42" class="px-3" :disabled="switching" @click="disclaimer = false">
                        <Icon icon="fluent:dismiss-16-filled" width="18" /><span class="ml-1">キャンセル</span>
                    </v-btn>
                    <v-btn variant="flat" height="42" class="px-4 sessions-disclaimer__confirm" color="secondary" :loading="switching" @click="setLinkEnabled(true)">
                        <Icon icon="fluent:checkmark-20-regular" width="18" /><span class="ml-1">確認して有効化</span>
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

    </section>
    <v-divider class="mt-6" />
    <section class="settings__item sessions mt-6" aria-labelledby="sessions-title">
        <div class="sessions__heading">
            <h3 id="sessions-title" class="settings__item-heading">ログイン中の端末</h3>
            <v-btn class="sessions__refresh" variant="text" size="small" :loading="loading" :disabled="removing" @click="refresh">
                <Icon icon="fluent:arrow-clockwise-20-regular" width="18" class="mr-1" />更新
            </v-btn>
        </div>
        <div class="settings__item-label">
            使わなくなった端末をログアウトできます。更新前のログインは次のアクセス時に表示されます。
        </div>
        <div v-if="sessions === null" class="sessions__state" role="status">
            <v-progress-circular v-if="loading" indeterminate color="primary" size="24" width="2.5" />
            <Icon v-else icon="fluent:error-circle-20-regular" width="22" class="text-error-lighten-1" />
            <span>{{loading ? '端末を読み込んでいます…' : '端末を取得できませんでした。上の「更新」で再試行してください。'}}</span>
        </div>

        <ul v-else class="sessions__list">
            <li
                v-for="session in sessions"
                :key="session.id"
                class="sessions__card"
                :class="{'sessions__card--honolink': session.honolink_enabled}"
            >
                <div class="sessions__icon" :class="{'sessions__icon--honolink': session.honolink_enabled}">
                    <Icon :icon="session.login_method === 'Pairing' ? 'fluent:tv-24-regular' : 'fluent:desktop-24-regular'" width="24" />
                </div>
                <div class="sessions__info">
                    <div class="sessions__name">
                        <strong>{{session.device_name}}</strong>
                        <span v-if="session.is_current" class="sessions__badge sessions__badge--current">この端末</span>
                        <span v-if="session.honolink_enabled" class="sessions__badge sessions__badge--honolink">
                            <Icon icon="fluent:link-16-filled" width="13" />{{linkEnabled ? 'HonoLink 有効' : 'HonoLink 連携済み'}}
                        </span>
                    </div>
                    <div class="sessions__meta">
                        <span>{{methods[session.login_method]}}<template v-if="session.ip_address"> · {{session.ip_address}}</template></span>
                        <span>最終アクセス {{formatTime(session.last_seen_at)}} · ログイン {{formatTime(session.created_at)}}</span>
                    </div>
                </div>
                <div v-if="session.honolink_enabled || !session.is_current || linkEnabled" class="sessions__actions">
                    <v-btn v-if="session.is_current && !session.honolink_enabled && linkEnabled"
                        color="primary" variant="tonal" size="small" class="sessions__action-btn"
                        :loading="authorizing" @click="authorizeBrowser">
                        <Icon icon="fluent:link-20-regular" width="17" class="mr-1" />HonoLink を許可
                    </v-btn>
                    <v-btn
                        v-else-if="session.honolink_enabled || (linkEnabled && session.capabilities.includes('honolink'))"
                        :color="session.honolink_enabled ? 'error' : 'primary'"
                        variant="tonal"
                        size="small"
                        class="sessions__action-btn"
                        @click="openLink(session)"
                    >
                        <Icon :icon="session.honolink_enabled ? 'fluent:link-dismiss-20-regular' : 'fluent:link-20-regular'" width="17" class="mr-1" />
                        {{session.honolink_enabled ? 'HonoLink を解除' : '外出先の PIN で連携'}}
                    </v-btn>
                    <v-btn
                        v-if="!session.is_current"
                        variant="text"
                        size="small"
                        class="sessions__action-btn sessions__logout-btn"
                        :disabled="loading"
                        :aria-label="`${session.device_name} をログアウト`"
                        @click="selected = session"
                    >
                        <Icon icon="fluent:sign-out-20-regular" width="17" class="mr-1" />ログアウト
                    </v-btn>
                </div>
            </li>
        </ul>

        <div class="sessions__footer">
            <v-btn color="secondary" variant="flat" height="42" class="sessions__footer-btn" to="/pair/">
                <Icon icon="fluent:tv-24-regular" width="20" class="mr-2" />Honorebi を連携
            </v-btn>
            <v-btn v-if="linkEnabled" color="primary" variant="tonal" height="42" class="sessions__footer-btn" @click="openLink(null)">
                <Icon icon="fluent:link-20-regular" width="20" class="mr-2" />外出先の端末を HonoLink で連携
            </v-btn>
        </div>

        <HonoLinkDialog v-if="linkOpen" :session="linkTarget" @close="linkOpen = false" @changed="linkChanged" />

        <v-dialog :model-value="selected !== null" max-width="460" :persistent="removing" @update:model-value="cancel">
            <v-card v-if="selected" class="sessions-dialog">
                <v-card-title class="d-flex justify-center pt-6 pb-0 font-weight-bold">端末をログアウト</v-card-title>
                <v-card-text class="pt-3 pb-0 sessions__confirm">
                    「<strong>{{selected.device_name}}</strong>」をログアウトしますか？<br>
                    この端末で再び利用するにはログインが必要です。
                </v-card-text>
                <v-card-actions class="pt-5 px-6 pb-6">
                    <v-spacer />
                    <v-btn variant="text" height="40" :disabled="removing" @click="cancel">
                        <Icon icon="fluent:dismiss-16-filled" /><span class="ml-1">キャンセル</span>
                    </v-btn>
                    <v-btn color="error" variant="flat" height="40" class="px-4" :loading="removing" @click="revoke">
                        <Icon icon="fluent:sign-out-20-regular" /><span class="ml-1">ログアウト</span>
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

import HonoLinkDialog from '@/components/Settings/HonoLinkDialog.vue';
import Message from '@/message';
import APIClient from '@/services/APIClient';
import { allowHonoLink, forgetHonoLink } from '@/services/HonoLink';
import Users, { type ILoginSession } from '@/services/Users';
import useUserStore from '@/stores/UserStore';
import { dayjs } from '@/utils';

const methods = {Password: 'パスワード', Pairing: '端末連携', Legacy: '移行前'};
const sessions = ref<ILoginSession[] | null>(null);
const selected = ref<ILoginSession | null>(null);
const loading = ref(false);
const removing = ref(false);
const linkOpen = ref(false);
const linkTarget = ref<ILoginSession | null>(null);
const userStore = useUserStore();
const isAdmin = computed(() => userStore.user?.is_admin === true);
const linkEnabled = ref<boolean | null>(null);
const switching = ref(false);
const disclaimer = ref(false);
const settingsPath = '/users/me/honolink-settings';
const authorizing = ref(false);

async function authorizeBrowser() {
    authorizing.value = true;
    try {
        await allowHonoLink();
        await refresh();
    } catch {
        Message.error('HonoLink を許可できませんでした。宅内でページを再読み込みして再度お試しください。');
    } finally {
        authorizing.value = false;
    }
}

async function linkChanged() {
    if (linkTarget.value?.is_current) await forgetHonoLink();
    await refresh();
}

function changeLinkSetting() {
    if (switching.value || loading.value || linkEnabled.value === null) return;
    if (linkEnabled.value) void setLinkEnabled(false);
    else disclaimer.value = true;
}

async function setLinkEnabled(enabled: boolean) {
    if (switching.value) return;
    switching.value = true;
    try {
        const response = await APIClient.put<{enabled: boolean}>(settingsPath, {enabled, accepted_disclaimer: enabled});
        if (response.type === 'error') {
            APIClient.showGenericError(response, 'HonoLink の設定を保存できませんでした。');
            return;
        }
        linkEnabled.value = response.data.enabled;
        disclaimer.value = false;
    } finally {
        switching.value = false;
    }
}

function openLink(target: ILoginSession | null) {
    linkTarget.value = target;
    linkOpen.value = true;
}

function formatTime(value: string) {
    return dayjs(value).format('YYYY/MM/DD HH:mm');
}

async function refresh() {
    if (loading.value) return;
    loading.value = true;
    try {
        const [logins, settings] = await Promise.all([Users.fetchSessions(), APIClient.get<{enabled: boolean}>(settingsPath)]);
        sessions.value = logins;
        linkEnabled.value = settings.type === 'success' ? settings.data.enabled : null;
    } finally {
        loading.value = false;
    }
}

function cancel() {
    if (!removing.value) selected.value = null;
}

async function revoke() {
    const target = selected.value;
    if (!target || removing.value) return;
    removing.value = true;
    try {
        if (await Users.revokeSession(target.id)) {
            if (sessions.value) sessions.value = sessions.value.filter(session => session.id !== target.id);
            selected.value = null;
            Message.success(`${target.device_name} をログアウトしました。`);
        }
    } finally {
        removing.value = false;
    }
}

onMounted(refresh);
</script>

<style lang="scss" scoped>
.sessions__link-setting {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 14px 16px;
    border-radius: 11px;
    background: rgb(var(--v-theme-background-lighten-2));
    border: 1px solid rgba(var(--v-theme-on-background), 0.08);
    @include smartphone-vertical {
        align-items: flex-start;
        padding: 12px 14px;
        border-radius: 10px;
    }

    &--enabled {
        border-color: rgba(var(--v-theme-primary), 0.35);
    }

    .v-switch {
        flex: 0 0 auto;
        margin-left: auto;
    }
}

.sessions__link-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 42px;
    height: 42px;
    border-radius: 10px;
    background: rgb(var(--v-theme-background-lighten-1));
    color: rgb(var(--v-theme-text-darken-1));

    &--enabled {
        background: rgba(var(--v-theme-primary), 0.16);
        color: rgb(var(--v-theme-primary-lighten-1));
    }
}

.sessions__link-info {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    gap: 4px;
}

.sessions__link-title {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 8px;

    h3 {
        margin: 0;
        font-size: 14.5px;
        font-weight: 700;
        color: rgb(var(--v-theme-text));
    }
}

.sessions__link-desc {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.55;
    color: rgb(var(--v-theme-text-darken-1));
}

.sessions__heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}

.sessions__refresh {
    flex-shrink: 0;
    color: rgb(var(--v-theme-text-darken-1));
}

.sessions__state {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 14px;
    padding: 16px;
    border-radius: 11px;
    background: rgb(var(--v-theme-background-lighten-2));
    font-size: 13.5px;
    color: rgb(var(--v-theme-text-darken-1));
}

.sessions__list {
    display: flex;
    flex-direction: column;
    gap: 10px;
    list-style: none;
    padding: 0;
    margin: 14px 0 0;
}

.sessions__card {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 14px 16px;
    border-radius: 11px;
    background: rgb(var(--v-theme-background-lighten-2));
    border: 1px solid rgba(var(--v-theme-on-background), 0.06);
    @include smartphone-horizontal {
        flex-wrap: wrap;
        padding: 12px 14px;
    }
    @include smartphone-vertical {
        flex-wrap: wrap;
        align-items: flex-start;
        padding: 12px 14px;
        border-radius: 10px;
    }

    &--honolink {
        border-color: rgba(var(--v-theme-success), 0.35);
    }
}

.sessions__icon {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 42px;
    height: 42px;
    border-radius: 10px;
    background: rgb(var(--v-theme-background-lighten-1));
    color: rgb(var(--v-theme-text-darken-1));

    &--honolink {
        background: rgba(var(--v-theme-success), 0.16);
        color: rgb(var(--v-theme-success-lighten-1));
    }
}

.sessions__info {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    gap: 4px;
    overflow-wrap: anywhere;
}

.sessions__name {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 8px;

    strong {
        font-size: 15px;
        font-weight: 700;
        color: rgb(var(--v-theme-text));
    }
}

.sessions__badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 5px;
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1.5;

    &--current {
        background: rgba(var(--v-theme-secondary), 0.22);
        color: rgb(var(--v-theme-secondary-lighten-3));
    }

    &--honolink {
        background: rgba(var(--v-theme-success), 0.18);
        color: rgb(var(--v-theme-success-lighten-2));
    }

    &--muted {
        background: rgba(var(--v-theme-on-background), 0.1);
        color: rgb(var(--v-theme-text-darken-1));
    }
}

.sessions__meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 12.5px;
    color: rgb(var(--v-theme-text-darken-1));
    line-height: 1.45;
}

.sessions__actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
    flex-shrink: 0;
    @include tablet-vertical {
        flex-direction: column;
        align-items: flex-end;
    }
    @include smartphone-horizontal {
        width: 100%;
        padding-top: 10px;
        border-top: 1px solid rgba(var(--v-theme-on-background), 0.08);
    }
    @include smartphone-vertical {
        width: 100%;
        padding-top: 10px;
        border-top: 1px solid rgba(var(--v-theme-on-background), 0.08);
    }
}

.sessions__action-btn {
    border-radius: 7px;
    letter-spacing: 0;
    font-weight: 600;
}

.sessions__logout-btn {
    color: rgb(var(--v-theme-text-darken-1));
}

.sessions__footer {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 14px;
    @include smartphone-vertical {
        flex-direction: column;
    }
}

.sessions__footer-btn {
    border-radius: 7px;
    letter-spacing: 0;
    font-size: 14px;
    font-weight: 600;
    @include smartphone-vertical {
        width: 100%;
    }
}

.sessions-dialog {
    border-radius: 14px !important;
    background: rgb(var(--v-theme-background-lighten-1)) !important;
    border: 1px solid rgba(var(--v-theme-on-background), 0.1);
}

.sessions-disclaimer {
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
        @include smartphone-vertical {
            padding-left: 18px !important;
            padding-right: 18px !important;
        }
    }

    &__lead {
        margin: 0;
        font-size: 14px;
        line-height: 1.7;
        color: rgb(var(--v-theme-text-darken-1));
    }

    &__box {
        padding: 12px 14px;
        border-radius: 10px;
        background: rgba(var(--v-theme-background), 0.55);
        border: 1px solid rgba(var(--v-theme-on-background), 0.08);
    }

    &__box-heading {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 6px;
        font-size: 12.5px;
        font-weight: 700;
        color: rgb(var(--v-theme-text));

        svg {
            color: rgb(var(--v-theme-primary-lighten-1));
        }
    }

    &__box-text {
        margin: 0;
        font-size: 12.5px;
        line-height: 1.65;
        color: rgb(var(--v-theme-text-darken-1));
    }

    &__actions {
        gap: 8px;
        @include smartphone-vertical {
            padding-left: 18px !important;
            padding-right: 18px !important;
        }
    }

    &__confirm {
        border-radius: 7px;
        font-weight: 600;
        letter-spacing: 0;
    }
}

.sessions__confirm {
    overflow-wrap: anywhere;
    line-height: 1.7;
    color: rgb(var(--v-theme-text-darken-1));
}
</style>
