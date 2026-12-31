import APIClient from '@/services/APIClient';

export interface IDeviceAuthPreview {
    device_name: string;
    ip_address: string | null;
    different_ip: boolean;
    expires_at: string;
}

export default class DeviceAuth {
    static async preview(user_code: string): Promise<IDeviceAuthPreview | null> {
        const response = await APIClient.post<IDeviceAuthPreview>('/users/device-auth/preview', {user_code});
        if (response.type === 'error') {
            if (response.status === 404) return null;
            APIClient.showGenericError(response, '端末を確認できませんでした。');
            throw response.error;
        }
        return response.data;
    }

    static async approve(user_code: string): Promise<boolean> {
        const response = await APIClient.post('/users/device-auth/approve', {user_code});
        if (response.type === 'error') {
            if (response.status === 404 || response.status === 409) return false;
            APIClient.showGenericError(response, '端末を連携できませんでした。');
            throw response.error;
        }
        return true;
    }
}
