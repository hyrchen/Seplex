import type { PublicUser } from '@seplex/shared';
import { ApiClient, ApiError } from '@/core/api';
import { openStorage, type LocalDevice } from '@/core/storage';
import { OlmDevice } from '@/core/olm';
import { deviceName } from './account';

export const api = new ApiClient();
export type Device = Awaited<ReturnType<ApiClient['devices']>>['devices'][number];
export type Session = Awaited<ReturnType<typeof prepare>>;

export async function prepare(user: PublicUser) {
  const storage = await openStorage(user.id);
  try {
    const saved = await storage.load();
    if (saved) {
      const { devices } = await api.devices();
      const active = devices.find((d) => d.id === saved.deviceId);
      if (!active) {
        await storage.clearAll();
        throw new Error('本机设备已被移除，本地密钥已清除。重试将注册新设备。');
      }
      const olm = await OlmDevice.open(saved.snapshot);
      try {
        if (
          saved.user.id !== user.id ||
          active.identityKey !== olm.identityKey ||
          saved.identityKey !== olm.identityKey
        )
          throw new Error('设备身份不匹配，无法恢复本机密钥');
      } finally {
        olm.free();
      }
      api.deviceId = saved.deviceId;
      return { user, storage, deviceId: saved.deviceId };
    }
    const olm = await OlmDevice.open();
    try {
      const { device } = await api.createDevice(olm.registration(deviceName(navigator.userAgent)));
      try {
        if (device.userId !== user.id || device.identityKey !== olm.identityKey)
          throw new Error('注册时账号或设备身份发生变化，请刷新');
        olm.published();
        const local: LocalDevice = {
          user,
          deviceId: device.id,
          identityKey: olm.identityKey,
          snapshot: olm.snapshot(),
          revision: 0,
        };
        await storage.save(local);
      } catch (error) {
        // 服务器已接收公钥但本地事务失败时，不留下无法收件的设备。
        try {
          await api.revokeDevice(device.id);
        } catch {
          throw new Error('设备保存和回滚均失败，请重试后在设置中核查设备列表');
        }
        throw error;
      }
      api.deviceId = device.id;
      return { user, storage, deviceId: device.id };
    } finally {
      olm.free();
    }
  } catch (error) {
    storage.close();
    throw error;
  }
}
export async function signOut() {
  try {
    await api.logout();
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) throw error;
  }
}
