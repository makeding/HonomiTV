import { ref, shallowRef } from 'vue';


// リモート操作メニュー本体は App.vue に1つだけ置き、各ヘッダーは現在表示中の位置だけを共有する。
// 常駐 WatchShell と通常ページの HeaderBar が同時にマウントされることがあるため、複数候補から可視要素を選ぶ。
const registeredActivators = new Set<HTMLElement>();

export const remoteDeviceActivatorElement = shallowRef<HTMLElement | null>(null);
export const remoteDeviceMenuOpenRequest = ref(0);
export const selectedRemoteDeviceName = ref<string | null>(null);

export function syncRemoteDeviceActivator(): void {
    const candidates = [...registeredActivators].reverse();
    for (const element of candidates) {
        if (element.isConnected && element.getClientRects().length > 0) {
            remoteDeviceActivatorElement.value = element;
            return;
        }
    }
    remoteDeviceActivatorElement.value = null;
}

export function requestRemoteDeviceMenuOpen(): void {
    if (
        remoteDeviceActivatorElement.value === null ||
        remoteDeviceActivatorElement.value.isConnected === false ||
        remoteDeviceActivatorElement.value.getClientRects().length === 0
    ) {
        syncRemoteDeviceActivator();
    }
    remoteDeviceMenuOpenRequest.value += 1;
}

export function registerRemoteDeviceActivator(element: HTMLElement): void {
    registeredActivators.add(element);
    if (element.getClientRects().length > 0) {
        remoteDeviceActivatorElement.value = element;
    }
}

export function unregisterRemoteDeviceActivator(element: HTMLElement): void {
    registeredActivators.delete(element);
    if (remoteDeviceActivatorElement.value === element) {
        syncRemoteDeviceActivator();
    }
}
