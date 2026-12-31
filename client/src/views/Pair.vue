<template>
    <div class="route-container">
        <HeaderBar />
        <main>
            <Navigation />
            <SPHeaderBar :hide-on-smartphone-vertical="true" />
            <div class="pair-page">
                <section class="pair-content" aria-labelledby="pair-title">
                    <img class="pair-logo" src="/assets/images/logo.svg" alt="HonomiTV">
                    <div v-if="success" class="pair-complete" role="status" aria-live="polite">
                        <div class="pair-complete__icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="56" height="56" fill="currentColor">
                                <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.28 7.28-5.15 5.15a.75.75 0 0 1-1.06 0l-2.35-2.35a.75.75 0 1 1 1.06-1.06l1.82 1.82 4.62-4.62a.75.75 0 1 1 1.06 1.06Z" />
                            </svg>
                        </div>
                        <h1 id="pair-title">連携が完了しました</h1>
                        <p class="pair-complete__message">
                            <strong>{{userStore.user?.name}}</strong> として「{{device?.device_name}}」を許可しました。<br>
                            テレビの画面に戻ってください。このページは閉じて問題ありません。
                        </p>
                        <p v-if="closeBlocked" class="pair-complete__hint">
                            ブラウザの制限により自動で閉じられませんでした。そのままこのタブを閉じてください。
                        </p>
                        <div class="pair-complete__actions">
                            <v-btn class="pair-close-btn" color="secondary" variant="flat" height="52" @click="closePage">
                                このページを閉じる
                            </v-btn>
                            <div class="pair-complete__sub-actions">
                                <v-btn variant="tonal" to="/settings/account/">
                                    ログイン中の端末を管理
                                </v-btn>
                                <v-btn class="pair-home-btn" variant="tonal" to="/tv/">
                                    HonomiTV を開く
                                </v-btn>
                                <v-btn class="pair-another-btn" variant="text" @click="pairAnother">
                                    別のテレビを連携
                                </v-btn>
                            </div>
                        </div>
                    </div>
                    <div v-else class="pair-body">
                        <h1 id="pair-title">Honorebi を連携</h1>
                        <div class="pair-profile" aria-live="polite" :aria-busy="checkingAccount">
                            <template v-if="checkingAccount">
                                <img class="pair-profile__icon" src="/assets/images/account-icon-default.png" alt="">
                                <span>アカウントを読み込んでいます…</span>
                            </template>
                            <template v-else-if="userStore.user !== null">
                                <img class="pair-profile__icon" :src="userStore.user_icon_url || '/assets/images/account-icon-default.png'" alt="">
                                <div class="pair-profile__info">
                                    <strong>{{userStore.user.name}}</strong>
                                    <span>User ID: {{userStore.user.id}}</span>
                                </div>
                                <v-btn class="pair-signout" variant="text" :disabled="loading" @click="signOut">アカウント切替</v-btn>
                            </template>
                            <template v-else-if="accountError">
                                <div class="pair-profile__info">
                                    <span>{{accountError}}</span>
                                    <v-btn variant="text" @click="loadAccount">再試行</v-btn>
                                </div>
                            </template>
                            <template v-else>
                                <img class="pair-profile__icon" src="/assets/images/account-icon-default.png" alt="">
                                <div class="pair-profile__info">
                                    <strong>ログインしていません</strong>
                                    <span>HonomiTV アカウントでログインしてください。</span>
                                </div>
                            </template>
                        </div>
                        <form class="pair-form" @submit.prevent="approve">
                            <p>テレビに表示された 8 文字のコードと照らし合わせて、連携する端末を確認してください。</p>
                            <v-text-field v-model="formattedCode" class="pair-code-input" label="ペアリングコード"
                                placeholder="ABCD EFGH" autocomplete="one-time-code" autocapitalize="characters"
                                color="primary" variant="outlined" :disabled="checkingAccount || loading"
                                :spellcheck="false" hide-details />
                            <div class="pair-feedback" aria-live="polite">
                                <div v-if="device && !success" class="pair-device">
                                    <Icon icon="fluent:tv-24-regular" width="32" aria-hidden="true" />
                                    <div>
                                        <strong>{{device.device_name}}</strong>
                                        <span v-if="device.ip_address">接続元 {{device.ip_address}}</span>
                                        <span>有効期限 {{dayjs(device.expires_at).format('HH:mm:ss')}}</span>
                                    </div>
                                </div>
                                <v-alert v-if="device?.different_ip" type="warning" variant="tonal" density="compact">
                                    接続元の IP アドレスが異なります。ご自身が操作している端末か確認してください。
                                </v-alert>
                                <p v-if="device" class="pair-note">許可すると、この端末からアカウントの視聴履歴や設定にアクセスできます。</p>
                                <span v-if="checkingDevice">端末を確認しています…</span>
                                <v-alert v-if="message" type="error">{{message}}</v-alert>
                                <v-btn v-if="message && !device" variant="text" @click="checkDevice">再試行</v-btn>
                            </div>
                            <v-btn v-if="!checkingAccount && !userStore.is_logged_in && !accountError" class="pair-submit"
                                color="secondary" variant="flat" height="52" :to="loginPath">ログイン</v-btn>
                            <v-btn v-else class="pair-submit" color="secondary" variant="flat" height="52" type="submit"
                                :loading="loading" :disabled="checkingAccount || !userStore.is_logged_in || !device">
                                この端末を許可
                            </v-btn>
                            <div class="pair-exit">
                                <v-btn variant="text" class="pair-exit__btn" :disabled="loading" :to="backPath">
                                    <Icon icon="fluent:arrow-left-20-regular" width="18" class="mr-1" />
                                    {{userStore.is_logged_in ? 'アカウント設定に戻る' : 'HonomiTV に戻る'}}
                                </v-btn>
                            </div>
                        </form>
                    </div>
                </section>
            </div>
        </main>
    </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

import HeaderBar from '@/components/HeaderBar.vue';
import Navigation from '@/components/Navigation.vue';
import SPHeaderBar from '@/components/SPHeaderBar.vue';
import DeviceAuth, { type IDeviceAuthPreview } from '@/services/DeviceAuth';
import useUserStore from '@/stores/UserStore';
import Utils, { dayjs } from '@/utils';

const route = useRoute();
const userStore = useUserStore();
const code = ref(String(route.query.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8));
const formattedCode = computed({
    get: () => code.value.length > 4 ? `${code.value.slice(0, 4)} ${code.value.slice(4)}` : code.value,
    set: (value: string) => {
        // TV 側と同じ 4 文字区切りで表示しつつ、内部では区切りを含まない 8 文字だけを保持する。
        // これにより、小文字入力や空白・ハイフンを含む貼り付けでも末尾の文字が欠けない。
        code.value = value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
        message.value = '';
    },
});
const loginPath = computed(() => {
    const original = String(route.query.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const path = original === code.value ? route.fullPath : `/pair/?code=${code.value}`;
    return `/login/?return=${encodeURIComponent(path)}`;
});
const backPath = computed(() => (userStore.is_logged_in ? '/settings/account/' : '/tv/'));
const checkingAccount = ref(true);
const accountError = ref('');
const loading = ref(false);
const message = ref('');
const success = ref(false);
const closeBlocked = ref(false);
const device = ref<IDeviceAuthPreview | null>(null);
const checkingDevice = ref(false);
let lookup = 0;

onMounted(loadAccount);
watch([code, checkingAccount, () => userStore.user?.id], checkDevice, {flush: 'sync'});

async function checkDevice() {
    const request = ++lookup;
    device.value = null;
    checkingDevice.value = false;
    if (checkingAccount.value || !userStore.user || code.value.length !== 8) return;
    checkingDevice.value = true;
    message.value = '';
    try {
        const preview = await DeviceAuth.preview(code.value);
        if (request !== lookup) return;
        device.value = preview;
        if (!preview) message.value = 'コードが無効か、有効期限が切れています。テレビで連携画面を開き直してください。';
    } catch {
        if (request === lookup) message.value = '端末を確認できませんでした。接続を確認して再試行してください。';
    } finally {
        if (request === lookup) checkingDevice.value = false;
    }
}

async function loadAccount() {
    checkingAccount.value = true;
    accountError.value = '';
    try {
        await userStore.fetchUser();
        // トークンを保持したまま取得に失敗した場合、未ログインと誤表示せず再試行を案内する。
        if (Utils.getAccessToken() !== null && userStore.user === null) {
            accountError.value = 'アカウントを読み込めませんでした。再試行してください。';
        }
    } catch {
        accountError.value = 'アカウントを読み込めませんでした。再試行してください。';
    } finally {
        checkingAccount.value = false;
    }
}

async function signOut() {
    if (loading.value) return;
    // 設定画面と同じストア処理を使い、コードとログイン後の戻り先は保持する。
    loading.value = true;
    try {
        await userStore.logout();
    } finally {
        loading.value = false;
    }
    success.value = false;
    closeBlocked.value = false;
    message.value = '';
}

async function approve() {
    if (!device.value || checkingAccount.value || !userStore.is_logged_in || loading.value || success.value) return;
    loading.value = true;
    message.value = '';
    closeBlocked.value = false;
    try {
        success.value = await DeviceAuth.approve(code.value);
        if (!success.value) {
            message.value = 'コードが無効か、有効期限が切れています。テレビで連携画面を開き直してください。';
        }
    } catch {
        message.value = 'テレビを連携できませんでした。接続を確認して再試行してください。';
    } finally {
        loading.value = false;
    }
}

function closePage() {
    window.close();
    // ユーザーが開いたタブではブラウザが window.close() を無視するため、タブを閉じる案内を表示する。
    closeBlocked.value = true;
}

function pairAnother() {
    success.value = false;
    closeBlocked.value = false;
    code.value = '';
    message.value = '';
}
</script>

<style lang="scss" scoped>
.pair-page {
    flex: 1;
    min-width: 0;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 36px 24px 56px;
    @include smartphone-horizontal {
        padding: 20px 16px;
    }
    @include smartphone-vertical {
        padding: 24px 12px 32px;
    }
}
.pair-content {
    width: 100%;
    max-width: 480px;
    padding: 32px 28px;
    border-radius: 12px;
    background: rgb(var(--v-theme-background-lighten-1));
    border: 1px solid rgba(var(--v-theme-on-background), 0.08);
    @include smartphone-vertical {
        padding: 24px 18px;
    }
}
.pair-logo { display: block; width: 168px; max-width: 60%; height: auto; margin: 0 auto 20px; }
h1 { font-size: 1.55rem; font-weight: 700; text-align: center; margin-bottom: 20px; }
.pair-complete {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 12px 4px 4px;
}
.pair-complete__icon {
    color: rgb(var(--v-theme-success), 1);
    margin-bottom: 16px;
    line-height: 0;
}
.pair-complete h1 {
    margin-bottom: 14px;
}
.pair-complete__message {
    margin: 0 0 16px;
    line-height: 1.75;
    color: rgb(var(--v-theme-on-background), 0.88);
}
.pair-complete__hint {
    margin: 0 0 18px;
    font-size: 0.875rem;
    line-height: 1.6;
    color: rgb(var(--v-theme-on-background), 0.7);
}
.pair-complete__actions {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 8px;
}
.pair-close-btn { width: 100%; }
.pair-complete__sub-actions {
    display: flex;
    justify-content: center;
    gap: 12px;
    flex-wrap: wrap;
}
.pair-profile {
    display: flex;
    align-items: center;
    gap: 16px;
    min-height: 96px;
    padding: 16px 0;
    border-top: 1px solid rgb(var(--v-theme-on-background), 0.2);
    border-bottom: 1px solid rgb(var(--v-theme-on-background), 0.2);
}
.pair-profile__icon { width: 56px; height: 56px; border-radius: 50%; object-fit: cover; flex-shrink: 0; }
.pair-profile__info { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; overflow-wrap: anywhere; }
.pair-profile__info strong { font-size: 1.1rem; }
.pair-profile__info span { color: rgb(var(--v-theme-on-background), 0.72); font-size: 0.875rem; }
.pair-signout { flex-shrink: 0; }
.pair-form { margin-top: 28px; }
.pair-form > p { min-height: 48px; margin-bottom: 16px; line-height: 1.7; }
.pair-code-input :deep(input) {
    font-family: monospace;
    font-size: 1.5rem;
    font-weight: 700;
    letter-spacing: 0.18em;
    text-align: center;
    text-transform: uppercase;
}
.pair-feedback { padding: 16px 0; display: grid; gap: 12px; }
.pair-device { display: flex; gap: 16px; align-items: center; overflow-wrap: anywhere; }
.pair-device > div { display: grid; gap: 3px; }
.pair-device > svg { flex-shrink: 0; }
.pair-device span, .pair-note { color: rgb(var(--v-theme-on-background), 0.76); font-size: 0.875rem; }
.pair-complete__message { overflow-wrap: anywhere; }
.pair-submit { width: 100%; }
.pair-exit {
    display: flex;
    justify-content: center;
    margin-top: 12px;
}
.pair-exit__btn {
    color: rgb(var(--v-theme-text-darken-1));
    letter-spacing: 0;
}
@media (max-width: 400px) {
    .pair-profile { flex-wrap: wrap; align-content: center; min-height: 144px; }
    .pair-profile__info { flex-basis: calc(100% - 72px); }
    .pair-signout { margin-left: auto; }
}
</style>
