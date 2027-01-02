import { z } from 'zod';
import * as shared from '@seplex/shared';
const id = z.string().min(1),
  date = z.string().datetime({ offset: true }),
  nullable = date.nullable();
const auth = z.object({ user: shared.publicUserSchema });
const invite = z.object({
  id,
  code: id,
  note: z.string().nullable(),
  expiresAt: date,
  createdAt: date,
  maxUses: z.number().int().positive(),
  usedCount: z.number().int().nonnegative(),
  remainingUses: z.number().int().nonnegative(),
});
const inviteInfo = invite.extend({
  usedAt: nullable,
  usedBy: id.nullable(),
  usedByUsername: z.string().nullable(),
  revokedAt: nullable,
});
const inviteUsageItem = z.object({
  id,
  seq: z.number().int().positive(),
  userId: id.nullable(),
  username: z.string().nullable(),
  displayName: z.string().nullable(),
  usedAt: date,
});
const inviteUsages = z.object({
  inviteId: id,
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  firstUsedAt: nullable,
  lastUsedAt: nullable,
  usages: inviteUsageItem.array(),
});
const adminStorageFile = z.object({
  key: z.enum(['database', 'wal', 'shm']),
  name: id,
  size: z.number().int().nonnegative(),
  exists: z.boolean(),
});
const adminOverview = z.object({
  generatedAt: date,
  system: z.object({ title: id, publicRegistration: z.boolean() }),
  counts: z.object({
    users: z.number().int().nonnegative(),
    admins: z.number().int().nonnegative(),
    devices: z.number().int().nonnegative(),
    groups: z.number().int().nonnegative(),
    messages: z.object({
      private: z.number().int().nonnegative(),
      group: z.number().int().nonnegative(),
      active: z.number().int().nonnegative(),
    }),
    invitesActive: z.number().int().nonnegative(),
    attachments: z.number().int().nonnegative(),
  }),
  storage: z.object({
    totalBytes: z.number().int().nonnegative(),
    blobsBytes: z.number().int().nonnegative(),
    blobFiles: z.number().int().nonnegative(),
    attachmentCount: z.number().int().nonnegative(),
    missingFiles: z.number().int().nonnegative(),
    orphanFiles: z.number().int().nonnegative(),
    systemFiles: adminStorageFile.array(),
  }),
});
const adminFile = z.object({
  id,
  ownerId: id.nullable(),
  ownerName: id.nullable(),
  size: z.number().int().nonnegative(),
  recordedSize: z.number().int().nonnegative().nullable(),
  actualSize: z.number().int().nonnegative().nullable(),
  createdAt: date,
  scope: z.enum(['private', 'group', 'unlinked']),
  messageId: id.nullable(),
  groupId: id.nullable(),
  groupName: id.nullable(),
  status: z.enum(['ok', 'missing', 'orphan']),
});
const adminFiles = z.object({
  files: adminFile.array(),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
const adminUser = z.object({
  id,
  username: id,
  role: shared.userRoleSchema,
  avatarId: id.nullable(),
  createdAt: date,
  deviceCount: z.number().int().nonnegative(),
  groupCount: z.number().int().nonnegative(),
  messageCount: z.number().int().nonnegative(),
});
const adminGroup = z.object({
  id,
  name: id,
  ownerId: id,
  ownerName: z.string(),
  avatarId: id.nullable(),
  createdAt: date,
  updatedAt: date,
  autoClearDays: shared.groupAutoClearDaysSchema,
  memberCount: z.number().int().nonnegative(),
  messageCount: z.number().int().nonnegative(),
  activeMessageCount: z.number().int().nonnegative(),
  attachmentCount: z.number().int().nonnegative(),
  storageBytes: z.number().int().nonnegative(),
  lastMessageAt: nullable,
});
const adminGroups = z.object({
  groups: adminGroup.array(),
  summary: z.object({
    totalGroups: z.number().int().nonnegative(),
    totalMessages: z.number().int().nonnegative(),
    activeMessages: z.number().int().nonnegative(),
    totalStorageBytes: z.number().int().nonnegative(),
  }),
});
const device = z.object({ id, name: id, identityKey: shared.base64Key32Schema, createdAt: date });
const devices = device.extend({ lastSeenAt: date }).array();
const envelope = shared.messageEnvelopeInputSchema.omit({ recipientDeviceId: true });
const prepared = z.object({
  revealedAt: nullable,
  burn: shared.burnPolicySchema,
  destroyAt: nullable,
});
const privatePrepared = prepared.extend({ envelope });
const groupPrepared = prepared.extend({ ciphertext: shared.base64CiphertextSchema, sessionId: id });
const reactionSummary = z.object({
  emoji: id,
  count: z.number().int().positive(),
  reacted: z.boolean(),
});
const meta = z.object({
  id,
  senderId: id,
  senderDeviceId: id,
  recipientId: id,
  replyToId: id.nullable(),
  replyCount: z.number().int().nonnegative(),
  createdAt: date,
  editedAt: nullable,
  editCount: z.number().int().nonnegative(),
  expiresAt: nullable,
  burn: shared.burnPolicySchema,
  retention: shared.retentionPolicySchema,
  status: z.enum(['active', 'viewed', 'destroyed', 'recalled']),
  revealedAt: nullable,
  recalledAt: nullable,
  destroyedAt: nullable,
  hasAttachments: z.boolean(),
  readCount: z.number().int().min(1),
  reactions: reactionSummary.array(),
});
const groupMeta = meta.omit({ recipientId: true }).extend({ groupId: id, sessionId: id });
const groupDetail = z.object({
  id,
  name: id,
  description: z.string().nullable(),
  announcement: z.string().nullable(),
  announcementUpdatedAt: nullable,
  announcementUpdatedBy: id.nullable(),
  ownerId: id,
  avatarId: id.nullable(),
  autoClearDays: shared.groupAutoClearDaysSchema,
  muteAll: z.boolean(),
  allowMemberMentionAll: z.boolean(),
  allowMemberEditName: z.boolean(),
  allowMemberEditDescription: z.boolean(),
  inviteCode: z.string().nullable().optional(),
  createdAt: date,
  members: z
    .object({
      userId: id,
      username: id,
      displayName: z.string().nullable(),
      bio: z.string().nullable(),
      avatarId: id.nullable(),
      role: z.enum(['owner', 'admin', 'member']),
      mutedUntil: nullable.default(null),
      joinedAt: date,
      devices: device.array(),
    })
    .array(),
});
const pinnedMessage = z.object({
  messageId: id,
  pinnedBy: id,
  pinnedAt: date,
});
const chatFolder = z.object({
  id,
  name: id,
  roomKeys: id.array(),
  sortOrder: z.number().int().nonnegative(),
  createdAt: date,
});
const roomPreference = z.object({
  roomKey: id,
  pinnedAt: nullable,
  muted: z.boolean(),
  manualUnread: z.boolean(),
  archived: z.boolean(),
});
const messageReader = z.object({
  userId: id,
  username: id,
  displayName: z.string().nullable(),
  avatarId: id.nullable(),
  readAt: date,
});
const reactionDetailUser = z.object({
  userId: id,
  username: id,
  displayName: z.string().nullable(),
  avatarId: id.nullable(),
});
const reactionDetail = z.object({
  emoji: id,
  users: reactionDetailUser.array(),
});
const groupSystemEvent = z.object({
  id,
  groupId: id,
  actorId: id,
  eventType: z.enum([
    'group_created',
    'members_added',
    'member_removed',
    'member_left',
    'group_renamed',
    'group_description_updated',
    'group_announcement_updated',
    'group_avatar_updated',
    'member_role_updated',
    'member_muted',
    'owner_transferred',
    'group_mute_updated',
    'group_permissions_updated',
    'group_history_cleared',
    'message_pinned',
    'message_unpinned',
  ]),
  detail: z.record(z.string(), z.unknown()),
  createdAt: date,
});
const groupKey = envelope.extend({ id, senderDeviceId: id, sessionId: id, createdAt: date });
const groupPath = (key: string) => `/api/groups/${segment(key)}`;
const item = meta.extend({ direction: z.enum(['in', 'out']), envelope: envelope.nullable() });
const segment = (s: string) => {
  if (!s || s === '.' || s === '..') throw new Error('标识无效');
  return encodeURIComponent(s);
};
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}
export class ApiClient {
  constructor(
    public deviceId?: string,
    private request: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}
  private async raw(path: string, method = 'GET', data?: unknown, signal?: AbortSignal) {
    const headers = new Headers({ [shared.CLIENT_HEADER]: shared.CLIENT_HEADER_VALUE });
    if (this.deviceId) headers.set(shared.DEVICE_HEADER, this.deviceId);
    const init: RequestInit & { duplex?: 'half' } = {
      method,
      headers,
      credentials: 'include',
      signal,
      redirect: 'error',
      cache: 'no-store',
    };
    if (data instanceof Blob || data instanceof ReadableStream) {
      const blobType =
        data instanceof Blob && /^image\/(png|jpeg|webp)$/.test(data.type)
          ? data.type
          : 'application/octet-stream';
      headers.set('Content-Type', blobType);
      init.body = data;
      if (data instanceof ReadableStream) init.duplex = 'half';
    } else if (data !== undefined) {
      headers.set('Content-Type', 'application/json');
      init.body = JSON.stringify(data);
    }
    let res: Response;
    try {
      res = await this.request(path, init);
    } catch {
      throw new ApiError('NETWORK_ERROR', '网络请求失败');
    }
    if (!res.ok) {
      const parsed = z
        .object({ error: z.object({ code: id, message: id }) })
        .safeParse(await res.json().catch(() => null));
      const error = parsed.data?.error;
      throw new ApiError(error?.code ?? 'HTTP_ERROR', error?.message ?? '服务请求失败', res.status);
    }
    return res;
  }
  private async json<T>(schema: z.ZodType<T>, path: string, method = 'GET', data?: unknown) {
    // 历史、群详情和密钥读取也可能在响应体阶段挂起，不能无限占用聊天队列。
    const signal =
      /^\/api\/(groups|conversations|messages|users|devices\/keys|devices\/[^/]+\/one-time-keys)(\/|$)/.test(
        path,
      )
        ? AbortSignal.timeout(30000)
        : undefined;
    const res = await this.raw(path, method, data, signal);
    const parsed = schema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new ApiError('INVALID_RESPONSE', '响应格式错误', res.status);
    return parsed.data;
  }
  private async empty(path: string, method = 'POST') {
    const r = await this.raw(path, method);
    if (r.status !== 204) throw new ApiError('INVALID_RESPONSE', '预期空响应', r.status);
  }
  health() {
    return this.json(z.object({ status: z.literal('ok') }), '/healthz');
  }
  setupStatus() {
    return this.json(shared.setupStatusSchema, '/api/setup/status');
  }
  setRegistration(publicRegistration: boolean) {
    return this.json(shared.registrationSettingsSchema, '/api/settings/registration', 'PUT', {
      publicRegistration,
    });
  }
  setupAdmin(body: shared.SetupAdminRequest) {
    return this.json(auth, '/api/setup/admin', 'POST', body);
  }
  login(body: shared.LoginRequest) {
    return this.json(auth, '/api/auth/login', 'POST', body);
  }
  register(body: shared.RegisterRequest) {
    return this.json(auth, '/api/auth/register', 'POST', body);
  }
  me() {
    return this.json(auth, '/api/auth/me');
  }
  logout() {
    return this.empty('/api/auth/logout');
  }
  uploadMyAvatar(blob: Blob) {
    return this.json(auth, '/api/users/me/avatar', 'PUT', blob);
  }
  deleteMyAvatar() {
    return this.json(auth, '/api/users/me/avatar', 'DELETE');
  }
  updateMyProfile(body: shared.UpdateProfileRequest) {
    return this.json(
      auth,
      '/api/users/me/profile',
      'PATCH',
      shared.updateProfileRequestSchema.parse(body),
    );
  }
  presence() {
    return this.json(z.object({ onlineUserIds: id.array() }), '/api/presence');
  }
  updateRoomPreference(rk: string, body: shared.UpdateRoomPreferenceRequest) {
    return this.json(
      z.object({ preference: roomPreference }),
      `/api/rooms/${segment(rk)}/preference`,
      'PUT',
      shared.updateRoomPreferenceRequestSchema.parse(body),
    );
  }
  folders() {
    return this.json(z.object({ folders: chatFolder.array() }), '/api/folders');
  }
  createFolder(body: shared.SaveChatFolderRequest) {
    return this.json(
      z.object({ folder: chatFolder }),
      '/api/folders',
      'POST',
      shared.saveChatFolderRequestSchema.parse(body),
    );
  }
  updateFolder(folderId: string, body: shared.SaveChatFolderRequest) {
    return this.json(
      z.object({ folder: chatFolder }),
      `/api/folders/${segment(folderId)}`,
      'PUT',
      shared.saveChatFolderRequestSchema.parse(body),
    );
  }
  deleteFolder(folderId: string) {
    return this.empty(`/api/folders/${segment(folderId)}`, 'DELETE');
  }
  reorderFolders(folderIds: string[]) {
    return this.json(
      z.object({ folders: chatFolder.array() }),
      '/api/folders/order',
      'PUT',
      shared.reorderFoldersRequestSchema.parse({ folderIds }),
    );
  }
  pushPublicKey() {
    return this.json(z.object({ publicKey: id }), '/api/push/public-key');
  }
  subscribePush(body: shared.PushSubscriptionRequest) {
    return this.json(
      z.object({ ok: z.literal(true) }),
      '/api/push/subscribe',
      'POST',
      shared.pushSubscriptionRequestSchema.parse(body),
    );
  }
  async unsubscribePush(endpoint?: string) {
    const r = await this.raw(
      '/api/push/subscribe',
      'DELETE',
      endpoint ? { endpoint } : undefined,
    );
    if (r.status !== 204) throw new ApiError('INVALID_RESPONSE', '预期空响应', r.status);
  }
  adminOverview() {
    return this.json(adminOverview, '/api/admin/overview');
  }
  adminAbout() {
    return this.json(shared.adminAboutSchema, '/api/admin/about');
  }
  checkAdminUpdate() {
    return this.json(shared.adminUpdateCheckSchema, '/api/admin/about/check-update', 'POST');
  }
  adminFiles(limit = 50, offset = 0) {
    return this.json(adminFiles, `/api/admin/files?limit=${limit}&offset=${offset}`);
  }
  adminSettings() {
    return this.json(shared.adminSettingsSchema, '/api/admin/settings');
  }
  updateAdminSettings(body: shared.AdminSettings) {
    return this.json(
      shared.adminSettingsSchema,
      '/api/admin/settings',
      'PUT',
      shared.adminSettingsSchema.parse(body),
    );
  }
  adminUsers() {
    return this.json(z.object({ users: adminUser.array() }), '/api/admin/users');
  }
  updateAdminUserRole(userId: string, role: shared.UserRole) {
    return this.json(
      z.object({ user: adminUser }),
      `/api/admin/users/${segment(userId)}/role`,
      'PATCH',
      shared.updateAdminUserRoleRequestSchema.parse({ role }),
    );
  }
  updateAdminUserUsername(userId: string, username: string) {
    return this.json(
      z.object({ user: adminUser }),
      `/api/admin/users/${segment(userId)}/username`,
      'PATCH',
      shared.updateAdminUserUsernameRequestSchema.parse({ username }),
    );
  }
  deleteAdminUser(userId: string) {
    return this.empty(`/api/admin/users/${segment(userId)}`, 'DELETE');
  }
  adminGroups() {
    return this.json(adminGroups, '/api/admin/groups');
  }
  updateAdminGroup(groupId: string, body: shared.UpdateAdminGroupRequest) {
    return this.json(
      z.object({ group: adminGroup }),
      `/api/admin/groups/${segment(groupId)}`,
      'PATCH',
      shared.updateAdminGroupRequestSchema.parse(body),
    );
  }
  deleteAdminGroup(groupId: string) {
    return this.empty(`/api/admin/groups/${segment(groupId)}`, 'DELETE');
  }
  clearAdminGroupHistory(groupId: string, body: shared.ClearGroupHistoryRequest) {
    return this.json(
      z.object({
        clearedCount: z.number().int().nonnegative(),
        beforeAt: nullable,
        group: adminGroup,
      }),
      `/api/admin/groups/${segment(groupId)}/clear-history`,
      'POST',
      shared.clearGroupHistoryRequestSchema.parse(body),
    );
  }
  invites() {
    return this.json(
      z.object({
        invites: inviteInfo.array(),
      }),
      '/api/invites',
    );
  }
  createInvite(body: shared.CreateInviteRequest) {
    return this.json(
      z.object({ invite, invites: invite.array() }),
      '/api/invites',
      'POST',
      shared.createInviteRequestSchema.parse(body),
    );
  }
  revokeInvite(key: string) {
    return this.json(
      z.object({ invite: inviteInfo }),
      '/api/invites/' + segment(key) + '/revoke',
      'POST',
    );
  }
  deleteInvite(key: string) {
    return this.empty('/api/invites/' + segment(key), 'DELETE');
  }
  cleanupInvites(scope: shared.CleanupInviteScope) {
    return this.json(
      z.object({ deletedCount: z.number().int().nonnegative() }),
      '/api/invites/cleanup',
      'POST',
      shared.cleanupInvitesRequestSchema.parse({ scope }),
    );
  }
  inviteUsages(key: string, query?: shared.InviteUsagesQuery) {
    const params = new URLSearchParams();
    if (query?.limit !== undefined) params.set('limit', String(query.limit));
    if (query?.offset !== undefined) params.set('offset', String(query.offset));
    if (query?.q?.trim()) params.set('q', query.q.trim());
    const qs = params.toString();
    return this.json(
      inviteUsages,
      `/api/invites/${segment(key)}/usages${qs ? `?${qs}` : ''}`,
    );
  }
  users() {
    return this.json(
      z.object({ users: shared.publicUserSchema.extend({ devices }).array() }),
      '/api/users',
    );
  }
  devices() {
    return this.json(z.object({ devices }), '/api/devices');
  }
  createDevice(body: shared.CreateDeviceRequest) {
    return this.json(
      z.object({ device: device.extend({ userId: id }) }),
      '/api/devices',
      'POST',
      body,
    );
  }
  claim(body: shared.ClaimKeysRequest) {
    return this.json(
      z.object({
        devices: z
          .object({
            id,
            userId: id,
            identityKey: shared.base64Key32Schema,
            oneTimeKey: shared.oneTimeKeySchema.nullable(),
          })
          .array(),
      }),
      '/api/devices/keys/claim',
      'POST',
      body,
    );
  }
  replenish(key: string, oneTimeKeys: shared.OneTimeKeyInput[]) {
    return this.json(
      z.object({ count: z.number().int().nonnegative() }),
      `/api/devices/${segment(key)}/one-time-keys`,
      'POST',
      { oneTimeKeys },
    );
  }
  revokeDevice(key: string) {
    return this.empty('/api/devices/' + segment(key), 'DELETE');
  }
  renameDevice(key: string, name: string) {
    return this.json(
      z.object({ device: device.extend({ lastSeenAt: date }) }),
      '/api/devices/' + segment(key),
      'PATCH',
      shared.renameDeviceRequestSchema.parse({ name }),
    );
  }
  revokeOtherDevices() {
    return this.json(
      z.object({ removedCount: z.number().int().nonnegative() }),
      '/api/devices/others',
      'DELETE',
    );
  }
  group(key: string) {
    return this.json(z.object({ group: groupDetail }), groupPath(key));
  }
  uploadGroupAvatar(key: string, blob: Blob) {
    return this.json(z.object({ group: groupDetail }), groupPath(key) + '/avatar', 'PUT', blob);
  }
  deleteGroupAvatar(key: string) {
    return this.json(z.object({ group: groupDetail }), groupPath(key) + '/avatar', 'DELETE');
  }
  groupSessionKeys(key: string) {
    return this.json(z.object({ sessionKeys: groupKey.array() }), groupPath(key) + '/session-keys');
  }
  postGroupSessionKeys(key: string, body: shared.PostGroupSessionKeysRequest) {
    return this.json(
      z.object({ stored: z.number().int().nonnegative() }),
      groupPath(key) + '/session-keys',
      'POST',
      shared.postGroupSessionKeysRequestSchema.parse(body),
    );
  }
  groupMessages(key: string, query: shared.HistoryQuery = {}) {
    const q = new URLSearchParams();
    if (query.before) q.set('before', query.before);
    if (query.limit !== undefined) q.set('limit', String(query.limit));
    return this.json(
      z.object({
        messages: groupMeta
          .extend({ ciphertext: shared.base64CiphertextSchema.nullable() })
          .array(),
      }),
      groupPath(key) + '/messages' + (q.size ? '?' + q : ''),
    );
  }
  sendGroupMessage(key: string, body: shared.CreateGroupMessageRequest) {
    return this.json(
      z.object({ message: groupMeta }),
      groupPath(key) + '/messages',
      'POST',
      shared.createGroupMessageRequestSchema.parse(body),
    );
  }
  prepareGroupMessage(key: string, mid: string) {
    return this.json(groupPrepared, `${groupPath(key)}/messages/${segment(mid)}/prepare`, 'POST');
  }
  revealGroupMessage(key: string, mid: string) {
    return this.json(
      groupPrepared.extend({ revealedAt: date }),
      `${groupPath(key)}/messages/${segment(mid)}/reveal`,
      'POST',
    );
  }
  destroyGroupMessage(key: string, mid: string) {
    return this.empty(`${groupPath(key)}/messages/${segment(mid)}/destroy`);
  }
  recallGroupMessage(key: string, mid: string) {
    return this.empty(`${groupPath(key)}/messages/${segment(mid)}`, 'DELETE');
  }
  editGroupMessage(key: string, mid: string, body: shared.EditGroupMessageRequest) {
    return this.json(
      z.object({ message: groupMeta }),
      `${groupPath(key)}/messages/${segment(mid)}`,
      'PATCH',
      shared.editGroupMessageRequestSchema.parse(body),
    );
  }
  groupMessageEdits(key: string, mid: string) {
    return this.json(
      z.object({
        edits: z
          .object({
            id,
            version: z.number().int().positive(),
            senderDeviceId: id,
            sessionId: id,
            ciphertext: shared.base64CiphertextSchema,
            editedAt: date,
          })
          .array(),
      }),
      `${groupPath(key)}/messages/${segment(mid)}/edits`,
    );
  }
  toggleGroupMessageReaction(key: string, mid: string, emoji: string) {
    return this.json(
      z.object({ reactions: reactionSummary.array(), active: z.boolean() }),
      `${groupPath(key)}/messages/${segment(mid)}/reactions`,
      'POST',
      shared.toggleReactionRequestSchema.parse({ emoji }),
    );
  }
  groupPins(key: string) {
    return this.json(z.object({ pins: pinnedMessage.array() }), `${groupPath(key)}/pins`);
  }
  groupEvents(key: string) {
    return this.json(z.object({ events: groupSystemEvent.array() }), `${groupPath(key)}/events`);
  }
  groupMessageReaders(key: string, mid: string) {
    return this.json(
      z.object({ readers: messageReader.array() }),
      `${groupPath(key)}/messages/${segment(mid)}/readers`,
    );
  }
  groupMessageReactionDetails(key: string, mid: string) {
    return this.json(
      z.object({ reactions: reactionDetail.array() }),
      `${groupPath(key)}/messages/${segment(mid)}/reactions`,
    );
  }
  changeMyPassword(body: shared.ChangePasswordRequest) {
    return this.json(
      z.object({ ok: z.literal(true) }),
      '/api/users/me/password',
      'POST',
      shared.changePasswordRequestSchema.parse(body),
    );
  }
  adminResetUserPassword(userId: string, body: shared.AdminResetPasswordRequest) {
    return this.json(
      z.object({ ok: z.literal(true) }),
      `/api/admin/users/${segment(userId)}/reset-password`,
      'POST',
      shared.adminResetPasswordRequestSchema.parse(body),
    );
  }
  pinGroupMessage(key: string, mid: string) {
    return this.json(
      z.object({ pins: pinnedMessage.array() }),
      `${groupPath(key)}/messages/${segment(mid)}/pin`,
      'POST',
    );
  }
  unpinGroupMessage(key: string, mid: string) {
    return this.json(
      z.object({ pins: pinnedMessage.array() }),
      `${groupPath(key)}/messages/${segment(mid)}/pin`,
      'DELETE',
    );
  }
  markGroupMessagesRead(key: string, messageIds: string[]) {
    return this.json(
      z.object({
        items: z
          .object({ id, messageId: id, readCount: z.number().int().min(1) })
          .array(),
      }),
      groupPath(key) + '/read',
      'POST',
      shared.markReadRequestSchema.parse({ messageIds }),
    );
  }
  conversations() {
    return this.json(
      z.object({
        conversations: z
          .object({
            peer: z.object({
              id,
              username: id,
              displayName: z.string().nullable(),
              bio: z.string().nullable(),
              role: shared.userRoleSchema,
              avatarId: id.nullable(),
            }),
            lastMessageAt: date,
            unreadCount: z.number().int().nonnegative(),
            pinnedAt: nullable,
            muted: z.boolean(),
            manualUnread: z.boolean(),
            archived: z.boolean(),
          })
          .array(),
        selfPreference: z
          .object({
            pinnedAt: nullable,
            muted: z.boolean(),
            manualUnread: z.boolean(),
            archived: z.boolean(),
          })
          .nullable()
          .optional(),
      }),
      '/api/conversations',
    );
  }
  messages(peer: string, query: shared.HistoryQuery = {}) {
    const q = new URLSearchParams();
    if (query.before) q.set('before', query.before);
    if (query.limit !== undefined) q.set('limit', String(query.limit));
    return this.json(
      z.object({ messages: item.array() }),
      `/api/conversations/${segment(peer)}/messages${q.size ? '?' + q : ''}`,
    );
  }
  send(body: shared.CreateMessageRequest) {
    return this.json(
      z.object({ message: meta }),
      '/api/messages',
      'POST',
      shared.createMessageRequestSchema.parse(body),
    );
  }
  prepare(key: string) {
    return this.json(privatePrepared, `/api/messages/${segment(key)}/prepare`, 'POST');
  }
  reveal(key: string) {
    return this.json(
      privatePrepared.extend({ revealedAt: date }),
      `/api/messages/${segment(key)}/reveal`,
      'POST',
    );
  }
  destroy(key: string) {
    return this.empty(`/api/messages/${segment(key)}/destroy`);
  }
  recall(key: string) {
    return this.empty('/api/messages/' + segment(key), 'DELETE');
  }
  editMessage(key: string, body: shared.EditMessageRequest) {
    return this.json(
      z.object({ message: meta }),
      '/api/messages/' + segment(key),
      'PATCH',
      shared.editMessageRequestSchema.parse(body),
    );
  }
  messageEdits(key: string) {
    return this.json(
      z.object({
        edits: z
          .object({
            id,
            version: z.number().int().positive(),
            editedAt: date,
            envelope: envelope.nullable(),
          })
          .array(),
      }),
      `/api/messages/${segment(key)}/edits`,
    );
  }
  toggleMessageReaction(key: string, emoji: string) {
    return this.json(
      z.object({ reactions: reactionSummary.array(), active: z.boolean() }),
      `/api/messages/${segment(key)}/reactions`,
      'POST',
      shared.toggleReactionRequestSchema.parse({ emoji }),
    );
  }
  messageReactionDetails(key: string) {
    return this.json(
      z.object({ reactions: reactionDetail.array() }),
      `/api/messages/${segment(key)}/reactions`,
    );
  }
  conversationPins(peerId: string) {
    return this.json(
      z.object({ pins: pinnedMessage.array() }),
      `/api/conversations/${segment(peerId)}/pins`,
    );
  }
  pinMessage(key: string) {
    return this.json(
      z.object({ pins: pinnedMessage.array() }),
      `/api/messages/${segment(key)}/pin`,
      'POST',
    );
  }
  unpinMessage(key: string) {
    return this.json(
      z.object({ pins: pinnedMessage.array() }),
      `/api/messages/${segment(key)}/pin`,
      'DELETE',
    );
  }
  markMessagesRead(peer: string, messageIds: string[]) {
    return this.json(
      z.object({
        items: z
          .object({ id, messageId: id, readCount: z.number().int().min(1) })
          .array(),
      }),
      `/api/conversations/${segment(peer)}/read`,
      'POST',
      shared.markReadRequestSchema.parse({ messageIds }),
    );
  }
  upload(
    body: Blob | ReadableStream<Uint8Array>,
    opts?: { onProgress?: (pct: number) => void; signal?: AbortSignal },
  ) {
    if (
      body instanceof Blob &&
      (opts?.onProgress || opts?.signal) &&
      typeof XMLHttpRequest !== 'undefined'
    ) {
      return new Promise<{ id: string; size: number }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const onAbort = () => {
          xhr.abort();
          reject(new ApiError('ABORTED', '已取消上传'));
        };
        if (opts.signal?.aborted) {
          onAbort();
          return;
        }
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        xhr.open('POST', '/api/attachments');
        xhr.withCredentials = true;
        xhr.setRequestHeader(shared.CLIENT_HEADER, shared.CLIENT_HEADER_VALUE);
        if (this.deviceId) xhr.setRequestHeader(shared.DEVICE_HEADER, this.deviceId);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            opts.onProgress?.(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
          }
        };
        xhr.onerror = () => {
          opts.signal?.removeEventListener('abort', onAbort);
          reject(new ApiError('NETWORK_ERROR', '网络请求失败'));
        };
        xhr.onabort = () => {
          opts.signal?.removeEventListener('abort', onAbort);
          reject(new ApiError('ABORTED', '已取消上传'));
        };
        xhr.onload = () => {
          opts.signal?.removeEventListener('abort', onAbort);
          let parsedJson: unknown = null;
          try {
            parsedJson = JSON.parse(xhr.responseText);
          } catch {
            parsedJson = null;
          }
          if (xhr.status < 200 || xhr.status >= 300) {
            const err = z
              .object({ error: z.object({ code: id, message: id }) })
              .safeParse(parsedJson).data?.error;
            reject(
              new ApiError(err?.code ?? 'HTTP_ERROR', err?.message ?? '服务请求失败', xhr.status),
            );
            return;
          }
          const ok = z.object({ id, size: z.number().int().positive() }).safeParse(parsedJson);
          if (!ok.success) {
            reject(new ApiError('INVALID_RESPONSE', '响应格式错误', xhr.status));
            return;
          }
          opts.onProgress?.(100);
          resolve(ok.data);
        };
        xhr.send(body);
      });
    }
    return this.json(
      z.object({ id, size: z.number().int().positive() }),
      '/api/attachments',
      'POST',
      body,
    );
  }
  download(key: string, signal?: AbortSignal) {
    return this.raw('/api/attachments/' + segment(key), 'GET', undefined, signal);
  }
}
const frame = <T extends shared.WsEventName, D extends z.ZodTypeAny>(type: T, data: D) =>
  z.object({ type: z.literal(type), data });
const message = z.object({ id, messageId: id });
const groupEvent = message.extend({ groupId: id });
const readItem = z.object({ id, messageId: id, readCount: z.number().int().min(1) });
const events = z.discriminatedUnion('type', [
  frame(
    'group.updated',
    z.object({
      groupId: id,
      id,
      name: id,
      description: z.string().nullable(),
      announcement: z.string().nullable(),
      announcementUpdatedAt: nullable,
      announcementUpdatedBy: id.nullable(),
      ownerId: id,
      avatarId: id.nullable(),
      muteAll: z.boolean(),
      allowMemberMentionAll: z.boolean(),
      allowMemberEditName: z.boolean(),
      allowMemberEditDescription: z.boolean(),
      memberIds: id.array(),
    }),
  ),
  frame('group.deleted', z.object({ groupId: id, id })),
  frame('group.event', groupSystemEvent),
  frame(
    'group.history.cleared',
    z.object({
      groupId: id,
      clearedCount: z.number().int().nonnegative(),
      beforeAt: nullable,
      actorId: id,
    }),
  ),
  frame('group.session_key', z.object({ groupId: id, sessionId: id, senderDeviceId: id })),
  frame('group.message.new', groupMeta.extend({ silent: z.boolean().optional() })),
  frame(
    'group.message.read',
    z.object({ groupId: id, readerId: id, items: readItem.array() }),
  ),
  frame(
    'group.message.edited',
    groupEvent.extend({
      senderDeviceId: id,
      sessionId: id,
      editedAt: date,
      editCount: z.number().int().positive(),
    }),
  ),
  frame(
    'group.message.reaction',
    groupEvent.extend({ userId: id, emoji: id, active: z.boolean() }),
  ),
  frame('group.message.revealed', groupEvent.extend({ revealedAt: date, destroyAt: nullable })),
  frame('group.message.destroyed', groupEvent.extend({ destroyedAt: date })),
  frame('group.message.recalled', groupEvent.extend({ recalledAt: date })),
  frame('group.message.expired', groupEvent),
  frame(
    'message.new',
    meta.extend({ recipientDeviceIds: id.array(), silent: z.boolean().optional() }),
  ),
  frame('message.read', z.object({ peerId: id, readerId: id, items: readItem.array() })),
  frame(
    'message.edited',
    message.extend({
      senderId: id,
      recipientId: id,
      editedAt: date,
      editCount: z.number().int().positive(),
    }),
  ),
  frame(
    'message.reaction',
    message.extend({ peerId: id, userId: id, emoji: id, active: z.boolean() }),
  ),
  frame('message.revealed', message.extend({ recipientId: id, revealedAt: date })),
  frame('message.destroyed', message.extend({ destroyedAt: date })),
  frame('message.recalled', message.extend({ recalledAt: date })),
  frame('message.expired', message.extend({ senderId: id, recipientId: id })),
  frame(
    'device.key_changed',
    z.object({ userId: id, deviceId: id, reason: z.enum(['device_added', 'device_removed']) }),
  ),
  frame(
    'user.updated',
    z.object({
      userId: id,
      username: id,
      displayName: z.string().nullable(),
      bio: z.string().nullable(),
      avatarId: id.nullable(),
      role: shared.userRoleSchema,
    }),
  ),
  frame('system.permissions', shared.memberPermissionsSchema),
  frame('presence', z.object({ userId: id, online: z.boolean() })),
  frame('typing', z.object({ fromUserId: id, toUserId: id })),
  frame('group.typing', z.object({ groupId: id, fromUserId: id })),
  frame(
    'pin.updated',
    z.object({
      roomKey: id,
      messageId: id,
      pinned: z.boolean(),
      pinnedBy: id,
      pinnedAt: nullable,
    }),
  ),
  frame('pong', z.record(z.string(), z.never())),
]);
export type WsEvent = shared.WsServerFrame;
export function parseWsEvent(text: string): WsEvent | null {
  try {
    return events.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
export type WsConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';
// 连接与消息实例独立创建；断线期间可能漏掉设备变更，重连时也要丢弃旧快照。
const deviceWatchers = new Map<string, Set<() => void>>();
export function watchDeviceConnection(deviceId: string, invalidate: () => void) {
  const watchers = deviceWatchers.get(deviceId) ?? new Set<() => void>();
  deviceWatchers.set(deviceId, watchers);
  watchers.add(invalidate);
  return () => {
    watchers.delete(invalidate);
    if (!watchers.size) deviceWatchers.delete(deviceId);
  };
}

// 原生 ping/pong 由浏览器响应；应用层心跳额外检测半开连接。
export function connectWebSocket(
  deviceId: string,
  onEvent: (event: WsEvent) => void,
  onOpen?: () => void,
  onStatus?: (status: WsConnectionStatus) => void,
) {
  const url = new URL('/ws', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('deviceId', deviceId);
  let socket: WebSocket,
    closed = false,
    hasOpened = false,
    retries = 0,
    retry: ReturnType<typeof setTimeout>,
    pulse: ReturnType<typeof setInterval>;

  function setStatus(next: WsConnectionStatus) {
    if (closed) return;
    for (const invalidate of deviceWatchers.get(deviceId) ?? []) invalidate();
    onStatus?.(next);
  }

  function open() {
    if (closed) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setStatus('offline');
      return;
    }
    setStatus(hasOpened ? 'reconnecting' : 'connecting');
    const ws = (socket = new WebSocket(url));
    let last = Date.now();
    ws.onopen = () => {
      if (closed) return;
      hasOpened = true;
      last = Date.now();
      retries = 0;
      setStatus('connected');
      pulse = setInterval(() => {
        if (Date.now() - last > 60000) ws.close();
        else if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', data: {} }));
      }, 25000);
      onOpen?.();
    };
    ws.onmessage = (e) => {
      if (closed) return;
      last = Date.now();
      retries = 0;
      const event = parseWsEvent(e.data);
      if (event && event.type !== 'pong') onEvent(event);
    };
    ws.onclose = () => {
      clearInterval(pulse);
      if (closed) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setStatus('offline');
        return;
      }
      setStatus('reconnecting');
      retry = setTimeout(open, Math.min(30000, 500 * 2 ** retries++));
    };
  }

  const handleOffline = () => {
    clearTimeout(retry);
    setStatus('offline');
  };
  const handleOnline = () => {
    clearTimeout(retry);
    retries = 0;
    if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
      open();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
  }

  open();
  return {
    typing(toUserId: string) {
      if (socket?.readyState === 1)
        socket.send(JSON.stringify({ type: 'typing', data: { toUserId } }));
    },
    groupTyping(groupId: string) {
      if (socket?.readyState === 1)
        socket.send(JSON.stringify({ type: 'group.typing', data: { groupId } }));
    },
    close() {
      closed = true;
      for (const invalidate of deviceWatchers.get(deviceId) ?? []) invalidate();
      clearTimeout(retry);
      clearInterval(pulse);
      if (typeof window !== 'undefined') {
        window.removeEventListener('offline', handleOffline);
        window.removeEventListener('online', handleOnline);
      }
      socket?.close();
    },
  };
}
