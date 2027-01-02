import { z } from 'zod';
import {
  CLIENT_HEADER,
  CLIENT_HEADER_VALUE,
  DEVICE_HEADER,
  groupAutoClearDaysSchema,
  type UpdateGroupRequest,
} from '@seplex/shared';
import { ApiError } from '@/core/api';
import { api } from '@/lib/device';

// ApiClient 尚未暴露群目录与管理接口。统一沿用其同源、禁重定向和错误语义。
const key = z
  .string()
  .min(1)
  .refine((v) => v !== '.' && v !== '..');
const segment = (v: string) => encodeURIComponent(key.parse(v));
const summary = z.object({
  id: key,
  name: z.string().min(1).max(64),
  description: z.string().nullable(),
  avatarId: z.string().nullable(),
  autoClearDays: groupAutoClearDaysSchema,
  memberCount: z.number().int(),
  lastMessageAt: z.string().datetime({ offset: true }).nullable(),
  unreadCount: z.number().int().nonnegative(),
  pinnedAt: z.string().datetime({ offset: true }).nullable(),
  muted: z.boolean(),
  manualUnread: z.boolean(),
});
async function request(path: string, method = 'GET', body?: unknown) {
  const headers = new Headers({ [CLIENT_HEADER]: CLIENT_HEADER_VALUE });
  if (api.deviceId) headers.set(DEVICE_HEADER, api.deviceId);
  if (body) headers.set('Content-Type', 'application/json');
  const res = await fetch('/api/groups' + path, {
    method,
    headers,
    body: JSON.stringify(body),
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
  }).catch(() => {
    throw new ApiError('NETWORK_ERROR', '网络请求失败');
  });
  if (res.status === 204) return;
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = z
      .object({ error: z.object({ code: z.string(), message: z.string() }) })
      .safeParse(json).data?.error;
    throw new ApiError(
      e?.code ?? 'HTTP_ERROR',
      e?.code === 'GROUP_LIMIT_EXCEEDED' ? '超过群成员人数上限' : (e?.message ?? '群操作失败'),
      res.status,
    );
  }
  return json;
}
export async function listGroups() {
  return z.object({ groups: summary.array() }).parse(await request('')).groups;
}
export async function createGroup(
  name: string,
  memberIds: string[],
  autoClearDays: number | null = null,
) {
  return z
    .object({ group: summary.pick({ id: true, name: true }) })
    .parse(await request('', 'POST', { name, memberIds, autoClearDays })).group;
}
export const updateGroup = (id: string, body: UpdateGroupRequest) =>
  request('/' + segment(id), 'PATCH', body);
export const rename = (id: string, name: string) => updateGroup(id, { name });
export const add = (id: string, userIds: string[]) =>
  request(`/${segment(id)}/members`, 'POST', { userIds });
export const remove = (id: string, user: string) =>
  request(`/${segment(id)}/members/${segment(user)}`, 'DELETE');
