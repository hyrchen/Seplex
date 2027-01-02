import { z } from 'zod';

// 阅后即焚模式与预设秒数
export const BURN_MODES = ['off', 'view_once', 'seconds'] as const;
export type BurnMode = (typeof BURN_MODES)[number];
export const BURN_PRESET_SECONDS = [3, 5, 10, 30, 60] as const;
export const BURN_CUSTOM_SECONDS_MIN = 1;
export const BURN_CUSTOM_SECONDS_MAX = 86400;

// 保留策略预设（秒）与上限（10 年）
export const RETENTION_MODES = ['forever', 'duration', 'at'] as const;
export type RetentionMode = (typeof RETENTION_MODES)[number];
export const RETENTION_PRESET_SECONDS = [60, 300, 1800, 3600, 86400, 604800, 2592000] as const;
export const RETENTION_MAX_DURATION_SECONDS = 10 * 365 * 24 * 3600;

// 邀请与设备密钥限制
export const INVITE_DEFAULT_EXPIRES_SECONDS = 604800;
export const INVITE_MAX_EXPIRES_SECONDS = 2592000;
export const ONE_TIME_KEYS_MAX_PER_REQUEST = 100;
export const ONE_TIME_KEYS_POOL_MAX = 100;

// Cookie 与自定义安全请求头
export const SESSION_COOKIE_NAME = 'seplex_session';
export const CLIENT_HEADER = 'x-seplex-client';
export const CLIENT_HEADER_VALUE = 'web';
export const DEVICE_HEADER = 'x-seplex-device-id';

// WebSocket 事件名常量
export const WS_EVENTS = {
  MESSAGE_NEW: 'message.new',
  MESSAGE_READ: 'message.read',
  MESSAGE_EDITED: 'message.edited',
  MESSAGE_REACTION: 'message.reaction',
  MESSAGE_REVEALED: 'message.revealed',
  MESSAGE_DESTROYED: 'message.destroyed',
  MESSAGE_EXPIRED: 'message.expired',
  MESSAGE_RECALLED: 'message.recalled',
  DEVICE_KEY_CHANGED: 'device.key_changed',
  USER_UPDATED: 'user.updated',
  SYSTEM_PERMISSIONS: 'system.permissions',
  PRESENCE: 'presence',
  PONG: 'pong',
  TYPING: 'typing',
  GROUP_TYPING: 'group.typing',
  PIN_UPDATED: 'pin.updated',
  GROUP_UPDATED: 'group.updated',
  GROUP_DELETED: 'group.deleted',
  GROUP_EVENT: 'group.event',
  GROUP_HISTORY_CLEARED: 'group.history.cleared',
  GROUP_MESSAGE_NEW: 'group.message.new',
  GROUP_MESSAGE_READ: 'group.message.read',
  GROUP_MESSAGE_EDITED: 'group.message.edited',
  GROUP_MESSAGE_REACTION: 'group.message.reaction',
  GROUP_MESSAGE_REVEALED: 'group.message.revealed',
  GROUP_MESSAGE_DESTROYED: 'group.message.destroyed',
  GROUP_MESSAGE_RECALLED: 'group.message.recalled',
  GROUP_MESSAGE_EXPIRED: 'group.message.expired',
  GROUP_SESSION_KEY: 'group.session_key',
} as const;
export type WsEventName = (typeof WS_EVENTS)[keyof typeof WS_EVENTS];

// API 错误码常量
export const API_ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  RATE_LIMITED: 'RATE_LIMITED',
  INVITE_INVALID: 'INVITE_INVALID',
  INVITE_ACTIVE: 'INVITE_ACTIVE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SETUP_COMPLETED: 'SETUP_COMPLETED',
  CSRF_REJECTED: 'CSRF_REJECTED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  USERNAME_TAKEN: 'USERNAME_TAKEN',
  DEVICE_MISMATCH: 'DEVICE_MISMATCH',
  MESSAGE_GONE: 'MESSAGE_GONE',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  GROUP_LIMIT_EXCEEDED: 'GROUP_LIMIT_EXCEEDED',
} as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

export const ROLE_VALUES = ['admin', 'user'] as const;
export const userRoleSchema = z.enum(ROLE_VALUES);
export type UserRole = z.infer<typeof userRoleSchema>;

export const usernameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_]{3,32}$/, '用户名须为 3–32 位字母、数字或下划线');
export const passwordSchema = z.string().min(1, '请输入密码');
export const usernamePasswordSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
});

// 32 字节 base64，兼容 Olm 的无填充编码。
export const base64Key32Schema = z
  .string()
  .regex(/^[A-Za-z0-9+/]{43}=?$/, '须为 32 字节 base64 编码');
export const base64CiphertextSchema = z
  .string()
  .min(2)
  .max(32 * 1024 * 1024)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, '须为合法 base64 密文')
  .refine((v) => (v.endsWith('=') ? v.length % 4 === 0 : v.length % 4 !== 1));

export const burnPolicySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('off') }),
  z.object({ mode: z.literal('view_once') }),
  z.object({
    mode: z.literal('seconds'),
    seconds: z.number().int().min(BURN_CUSTOM_SECONDS_MIN).max(BURN_CUSTOM_SECONDS_MAX),
  }),
]);
export type BurnPolicy = z.infer<typeof burnPolicySchema>;

export const retentionPolicySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('forever') }),
  z.object({
    mode: z.literal('duration'),
    seconds: z.number().int().positive().max(RETENTION_MAX_DURATION_SECONDS),
  }),
  z.object({
    mode: z.literal('at'),
    at: z.string().datetime({ offset: true }),
  }),
]);
export type RetentionPolicy = z.infer<typeof retentionPolicySchema>;

export const publicUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string().nullable(),
  bio: z.string().nullable(),
  role: userRoleSchema,
  avatarId: z.string().nullable(),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

export const updateProfileRequestSchema = z
  .object({
    username: usernameSchema.optional(),
    displayName: z.string().trim().max(48).nullable().optional(),
    bio: z.string().trim().max(200).nullable().optional(),
  })
  .refine(
    (v) => v.username !== undefined || v.displayName !== undefined || v.bio !== undefined,
    {
      message: '请至少修改一项个人资料',
    },
  );
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

export const updateRoomPreferenceRequestSchema = z
  .object({
    pinned: z.boolean().optional(),
    muted: z.boolean().optional(),
    manualUnread: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.pinned !== undefined ||
      v.muted !== undefined ||
      v.manualUnread !== undefined ||
      v.archived !== undefined,
    {
      message: '请至少指定一项会话偏好',
    },
  );
export type UpdateRoomPreferenceRequest = z.infer<typeof updateRoomPreferenceRequestSchema>;

export const saveChatFolderRequestSchema = z.object({
  name: z.string().trim().min(1).max(24),
  roomKeys: z.array(z.string().min(1)).max(200),
});
export type SaveChatFolderRequest = z.infer<typeof saveChatFolderRequestSchema>;

export interface ChatFolder {
  id: string;
  name: string;
  roomKeys: string[];
  sortOrder: number;
  createdAt: string;
}

export interface PinnedMessageInfo {
  messageId: string;
  pinnedBy: string;
  pinnedAt: string;
}

// 普通成员权限开关
export const memberPermissionsSchema = z.object({
  allowMemberPrivateChat: z.boolean(),
  allowMemberAdminChat: z.boolean(),
  allowGroupCreate: z.boolean(),
});
export type MemberPermissions = z.infer<typeof memberPermissionsSchema>;

// 请求 schema
export const MAX_UPLOAD_MB_MIN = 1;
export const MAX_UPLOAD_MB_MAX = 4096;
export const MAX_GROUP_MEMBERS_MIN = 1;
export const MAX_GROUP_MEMBERS_MAX = 1000;
export const SESSION_DAYS_MIN = 1;
export const SESSION_DAYS_MAX = 365;
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

export const systemTitleSchema = z.string().trim().min(1).max(64);
export const registrationSettingsSchema = z.object({ publicRegistration: z.boolean() });
export const adminSettingsSchema = memberPermissionsSchema.extend({
  title: systemTitleSchema,
  trustProxy: z.boolean(),
  maxUploadMb: z.number().int().min(MAX_UPLOAD_MB_MIN).max(MAX_UPLOAD_MB_MAX),
  maxGroupMembers: z.number().int().min(MAX_GROUP_MEMBERS_MIN).max(MAX_GROUP_MEMBERS_MAX),
  sessionDays: z.number().int().min(SESSION_DAYS_MIN).max(SESSION_DAYS_MAX),
});
export type AdminSettings = z.infer<typeof adminSettingsSchema>;
export const setupStatusSchema = registrationSettingsSchema.merge(memberPermissionsSchema).extend({
  title: systemTitleSchema,
  needsSetup: z.boolean(),
});
export type SetupStatus = z.infer<typeof setupStatusSchema>;
export const setupAdminRequestSchema = usernamePasswordSchema.extend({
  title: systemTitleSchema.optional(),
});
export type SetupAdminRequest = z.infer<typeof setupAdminRequestSchema>;

export const loginRequestSchema = usernamePasswordSchema;
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const registerRequestSchema = usernamePasswordSchema.extend({
  inviteCode: z.string().min(1).max(128).optional(),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const INVITE_MAX_USES = 1000;
export const INVITE_MAX_BATCH_COUNT = 50;
export const INVITE_NOTE_MAX_LENGTH = 80;
export const createInviteRequestSchema = z.object({
  maxUses: z.number().int().positive().max(INVITE_MAX_USES).default(1),
  expiresInSeconds: z
    .number()
    .int()
    .positive()
    .max(INVITE_MAX_EXPIRES_SECONDS)
    .default(INVITE_DEFAULT_EXPIRES_SECONDS),
  count: z.number().int().min(1).max(INVITE_MAX_BATCH_COUNT).default(1),
  note: z
    .string()
    .trim()
    .max(INVITE_NOTE_MAX_LENGTH)
    .transform((v) => v || null)
    .nullable()
    .optional(),
});
export type CreateInviteRequest = z.input<typeof createInviteRequestSchema>;

export const inviteUsagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  q: z.string().trim().max(64).optional(),
});
export type InviteUsagesQuery = z.input<typeof inviteUsagesQuerySchema>;

export const CLEANUP_INVITE_SCOPES = ['revoked', 'inactive'] as const;
export type CleanupInviteScope = (typeof CLEANUP_INVITE_SCOPES)[number];
export const cleanupInvitesRequestSchema = z.object({
  scope: z.enum(CLEANUP_INVITE_SCOPES).default('inactive'),
});
export type CleanupInvitesRequest = z.input<typeof cleanupInvitesRequestSchema>;

export const oneTimeKeySchema = z.object({
  keyId: z.string().min(1).max(128),
  key: base64Key32Schema,
});
export type OneTimeKeyInput = z.infer<typeof oneTimeKeySchema>;

const keyPoolSchema = z
  .array(oneTimeKeySchema)
  .min(1)
  .max(ONE_TIME_KEYS_MAX_PER_REQUEST)
  .refine((keys) => new Set(keys.map((k) => k.keyId)).size === keys.length);
export const createDeviceRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  identityKey: base64Key32Schema,
  oneTimeKeys: keyPoolSchema,
});
export type CreateDeviceRequest = z.infer<typeof createDeviceRequestSchema>;

export const renameDeviceRequestSchema = z.object({
  name: z.string().trim().min(1).max(64),
});
export type RenameDeviceRequest = z.infer<typeof renameDeviceRequestSchema>;

export const replenishOneTimeKeysRequestSchema = z.object({
  oneTimeKeys: keyPoolSchema,
});
export type ReplenishOneTimeKeysRequest = z.infer<typeof replenishOneTimeKeysRequestSchema>;

export const claimKeysRequestSchema = z.object({
  userId: z.string().min(1),
  deviceIds: z.array(z.string().min(1)).min(1).max(200),
});
export type ClaimKeysRequest = z.infer<typeof claimKeysRequestSchema>;

export const messageEnvelopeInputSchema = z.object({
  recipientDeviceId: z.string().min(1),
  olmType: z.union([z.literal(0), z.literal(1)]),
  ciphertext: base64CiphertextSchema,
});
export type MessageEnvelopeInput = z.infer<typeof messageEnvelopeInputSchema>;

export const createMessageRequestSchema = z.object({
  clientMessageId: z.uuid(),
  toUserId: z.string().min(1),
  senderDeviceId: z.string().min(1),
  burn: burnPolicySchema,
  retention: retentionPolicySchema,
  envelopes: z.array(messageEnvelopeInputSchema).max(200),
  attachmentIds: z.array(z.string().min(1)).max(50).optional(),
  replyToId: z.string().min(1).nullable().optional(),
  silent: z.boolean().optional(),
});
export type CreateMessageRequest = z.infer<typeof createMessageRequestSchema>;

export const editMessageRequestSchema = z.object({
  senderDeviceId: z.string().min(1),
  envelopes: z.array(messageEnvelopeInputSchema).max(200),
});
export type EditMessageRequest = z.infer<typeof editMessageRequestSchema>;

export const reactionEmojiSchema = z.string().trim().min(1).max(16);
export const toggleReactionRequestSchema = z.object({
  emoji: reactionEmojiSchema,
});
export type ToggleReactionRequest = z.infer<typeof toggleReactionRequestSchema>;

export const typingRequestSchema = z.object({
  toUserId: z.string().min(1),
});
export type TypingRequest = z.infer<typeof typingRequestSchema>;

export const groupTypingRequestSchema = z.object({
  groupId: z.string().min(1),
});
export type GroupTypingRequest = z.infer<typeof groupTypingRequestSchema>;

export const markReadRequestSchema = z.object({
  messageIds: z.array(z.string().min(1)).min(1).max(200),
});
export type MarkReadRequest = z.infer<typeof markReadRequestSchema>;

// 群聊请求 schema
export const GROUP_AUTO_CLEAR_DAYS_MIN = 1;
export const GROUP_AUTO_CLEAR_DAYS_MAX = 3650;
export const GROUP_ANNOUNCEMENT_MAX = 2000;
export const groupAutoClearDaysSchema = z
  .number()
  .int()
  .min(GROUP_AUTO_CLEAR_DAYS_MIN)
  .max(GROUP_AUTO_CLEAR_DAYS_MAX)
  .nullable();

export const createGroupRequestSchema = z.object({
  name: z.string().trim().min(1).max(64),
  memberIds: z.array(z.string().min(1)).optional(),
  autoClearDays: groupAutoClearDaysSchema.optional(),
});
export type CreateGroupRequest = z.infer<typeof createGroupRequestSchema>;

export const updateGroupRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    description: z.string().trim().max(300).nullable().optional(),
    announcement: z.string().trim().max(GROUP_ANNOUNCEMENT_MAX).nullable().optional(),
    autoClearDays: groupAutoClearDaysSchema.optional(),
    applyToExisting: z.boolean().optional(),
    muteAll: z.boolean().optional(),
    allowMemberMentionAll: z.boolean().optional(),
    allowMemberEditName: z.boolean().optional(),
    allowMemberEditDescription: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.description !== undefined ||
      v.announcement !== undefined ||
      v.autoClearDays !== undefined ||
      v.muteAll !== undefined ||
      v.allowMemberMentionAll !== undefined ||
      v.allowMemberEditName !== undefined ||
      v.allowMemberEditDescription !== undefined,
    {
      message: '请至少指定一项群设置',
    },
  );
export type UpdateGroupRequest = z.infer<typeof updateGroupRequestSchema>;

export const updateGroupMemberRoleRequestSchema = z.object({
  role: z.enum(['admin', 'member']),
});
export type UpdateGroupMemberRoleRequest = z.infer<typeof updateGroupMemberRoleRequestSchema>;

export const transferGroupOwnerRequestSchema = z.object({
  targetUserId: z.string().min(1),
});
export type TransferGroupOwnerRequest = z.infer<typeof transferGroupOwnerRequestSchema>;

export const joinGroupByInviteRequestSchema = z.object({
  code: z.string().trim().min(6).max(64),
});
export type JoinGroupByInviteRequest = z.infer<typeof joinGroupByInviteRequestSchema>;

export const muteGroupMemberRequestSchema = z
  .object({
    mode: z.enum(['off', 'duration', 'permanent']),
    seconds: z.number().int().min(60).max(31_536_000).optional(),
  })
  .refine((v) => v.mode !== 'duration' || typeof v.seconds === 'number', {
    message: '定时禁言须提供有效时长',
  });
export type MuteGroupMemberRequest = z.infer<typeof muteGroupMemberRequestSchema>;

export const clearGroupHistoryRequestSchema = z.object({
  beforeDays: z.number().int().min(0).max(3650).nullable().optional(),
  beforeAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type ClearGroupHistoryRequest = z.infer<typeof clearGroupHistoryRequestSchema>;

export const reorderFoldersRequestSchema = z.object({
  folderIds: z.array(z.string().min(1)).min(1).max(100),
});
export type ReorderFoldersRequest = z.infer<typeof reorderFoldersRequestSchema>;

export const pushSubscriptionRequestSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(16).max(256),
    auth: z.string().min(8).max(128),
  }),
});
export type PushSubscriptionRequest = z.infer<typeof pushSubscriptionRequestSchema>;

export const updateAdminUserRoleRequestSchema = z.object({
  role: userRoleSchema,
});
export type UpdateAdminUserRoleRequest = z.infer<typeof updateAdminUserRoleRequestSchema>;

export const updateAdminUserUsernameRequestSchema = z.object({
  username: usernameSchema,
});
export type UpdateAdminUserUsernameRequest = z.infer<typeof updateAdminUserUsernameRequestSchema>;

export const changePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: passwordSchema,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

export const adminResetPasswordRequestSchema = z.object({
  newPassword: passwordSchema,
});
export type AdminResetPasswordRequest = z.infer<typeof adminResetPasswordRequestSchema>;

export interface MessageReaderInfo {
  userId: string;
  username: string;
  displayName: string | null;
  avatarId: string | null;
  readAt: string;
}

export interface ReactionDetailUser {
  userId: string;
  username: string;
  displayName: string | null;
  avatarId: string | null;
}

export interface ReactionDetailItem {
  emoji: string;
  users: ReactionDetailUser[];
}

export type GroupSystemEventType =
  | 'group_created'
  | 'members_added'
  | 'member_removed'
  | 'member_left'
  | 'member_role_updated'
  | 'member_muted'
  | 'owner_transferred'
  | 'group_renamed'
  | 'group_description_updated'
  | 'group_announcement_updated'
  | 'group_avatar_updated'
  | 'group_mute_updated'
  | 'group_permissions_updated'
  | 'group_history_cleared'
  | 'message_pinned'
  | 'message_unpinned';

export interface GroupSystemEvent {
  id: string;
  groupId: string;
  actorId: string;
  eventType: GroupSystemEventType;
  detail: Record<string, unknown>;
  createdAt: string;
}

export const updateAdminGroupRequestSchema = z.object({
  autoClearDays: groupAutoClearDaysSchema,
  applyToExisting: z.boolean().optional(),
});
export type UpdateAdminGroupRequest = z.infer<typeof updateAdminGroupRequestSchema>;

export const addGroupMembersRequestSchema = z.object({
  userIds: z.array(z.string().min(1)).min(1),
});
export type AddGroupMembersRequest = z.infer<typeof addGroupMembersRequestSchema>;

export const groupSessionKeyEnvelopeSchema = messageEnvelopeInputSchema;

export const postGroupSessionKeysRequestSchema = z.object({
  senderDeviceId: z.string().min(1),
  sessionId: z.string().min(1).max(512),
  envelopes: z.array(groupSessionKeyEnvelopeSchema).min(1),
});
export type PostGroupSessionKeysRequest = z.infer<typeof postGroupSessionKeysRequestSchema>;

export const createGroupMessageRequestSchema = z.object({
  clientMessageId: z.uuid(),
  senderDeviceId: z.string().min(1),
  sessionId: z.string().min(1).max(512),
  ciphertext: base64CiphertextSchema,
  burn: burnPolicySchema,
  retention: retentionPolicySchema,
  attachmentIds: z.array(z.string().min(1)).max(50).optional(),
  replyToId: z.string().min(1).nullable().optional(),
  silent: z.boolean().optional(),
});
export type CreateGroupMessageRequest = z.infer<typeof createGroupMessageRequestSchema>;

export const editGroupMessageRequestSchema = z.object({
  senderDeviceId: z.string().min(1),
  sessionId: z.string().min(1).max(512),
  ciphertext: base64CiphertextSchema,
});
export type EditGroupMessageRequest = z.infer<typeof editGroupMessageRequestSchema>;

export const wsClientFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ping'),
    data: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    type: z.literal(WS_EVENTS.TYPING),
    data: typingRequestSchema,
  }),
  z.object({
    type: z.literal(WS_EVENTS.GROUP_TYPING),
    data: groupTypingRequestSchema,
  }),
]);
export type WsClientFrame = z.infer<typeof wsClientFrameSchema>;

// 响应与元数据类型
export interface DeviceInfo {
  id: string;
  name: string;
  identityKey: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface UserWithDevices extends PublicUser {
  devices: DeviceInfo[];
}

export interface InviteInfo {
  maxUses: number;
  usedCount: number;
  remainingUses: number;
  id: string;
  code: string;
  note: string | null;
  expiresAt: string;
  usedAt: string | null;
  usedBy: string | null;
  usedByUsername: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface InviteUsageItem {
  id: string;
  seq: number;
  userId: string | null;
  username: string | null;
  displayName: string | null;
  usedAt: string;
}

export interface InviteUsagesResponse {
  inviteId: string;
  total: number;
  limit: number;
  offset: number;
  firstUsedAt: string | null;
  lastUsedAt: string | null;
  usages: InviteUsageItem[];
}

export type MessageStatus = 'active' | 'viewed' | 'destroyed' | 'recalled';

export interface MessageReactionSummary {
  emoji: string;
  count: number;
  reacted: boolean;
}

export interface MessageMeta {
  id: string;
  senderId: string;
  senderDeviceId: string;
  recipientId: string;
  replyToId: string | null;
  replyCount: number;
  createdAt: string;
  editedAt: string | null;
  editCount: number;
  expiresAt: string | null;
  burn: BurnPolicy;
  retention: RetentionPolicy;
  status: MessageStatus;
  revealedAt: string | null;
  recalledAt: string | null;
  destroyedAt: string | null;
  hasAttachments: boolean;
  readCount: number;
  reactions: MessageReactionSummary[];
}

export interface MessageListItem extends MessageMeta {
  direction: 'in' | 'out';
  envelope: { olmType: 0 | 1; ciphertext: string } | null;
}

export interface PrivateMessageEditItem {
  id: string;
  version: number;
  editedAt: string;
  envelope: { olmType: 0 | 1; ciphertext: string } | null;
}

export interface ConversationSummary {
  peer: {
    id: string;
    username: string;
    displayName: string | null;
    bio: string | null;
    role: UserRole;
    avatarId: string | null;
  };
  lastMessageAt: string;
  unreadCount: number;
  pinnedAt: string | null;
  muted: boolean;
  manualUnread: boolean;
  archived: boolean;
}

export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string };
}

export const historyQuerySchema = z.object({
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type HistoryQuery = z.input<typeof historyQuerySchema>;
export const adminFilesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type AdminFilesQuery = z.input<typeof adminFilesQuerySchema>;

export type AdminFileScope = 'private' | 'group' | 'unlinked';
export type AdminFileStatus = 'ok' | 'missing' | 'orphan';
export interface AdminStorageFile {
  key: 'database' | 'wal' | 'shm';
  name: string;
  size: number;
  exists: boolean;
}
export interface AdminFileInfo {
  id: string;
  ownerId: string | null;
  ownerName: string | null;
  size: number;
  recordedSize: number | null;
  actualSize: number | null;
  createdAt: string;
  scope: AdminFileScope;
  messageId: string | null;
  groupId: string | null;
  groupName: string | null;
  status: AdminFileStatus;
}
export interface AdminOverview {
  generatedAt: string;
  system: { title: string; publicRegistration: boolean };
  counts: {
    users: number;
    admins: number;
    devices: number;
    groups: number;
    messages: { private: number; group: number; active: number };
    invitesActive: number;
    attachments: number;
  };
  storage: {
    totalBytes: number;
    blobsBytes: number;
    blobFiles: number;
    attachmentCount: number;
    missingFiles: number;
    orphanFiles: number;
    systemFiles: AdminStorageFile[];
  };
}
export interface AdminFilesResponse {
  files: AdminFileInfo[];
  total: number;
  limit: number;
  offset: number;
}
export interface AdminUserInfo {
  id: string;
  username: string;
  role: UserRole;
  avatarId: string | null;
  createdAt: string;
  deviceCount: number;
  groupCount: number;
  messageCount: number;
}
export interface AdminUsersResponse {
  users: AdminUserInfo[];
}
export interface AdminGroupInfo {
  id: string;
  name: string;
  ownerId: string;
  ownerName: string;
  avatarId: string | null;
  createdAt: string;
  updatedAt: string;
  autoClearDays: number | null;
  memberCount: number;
  messageCount: number;
  activeMessageCount: number;
  attachmentCount: number;
  storageBytes: number;
  lastMessageAt: string | null;
}
export interface AdminGroupsResponse {
  groups: AdminGroupInfo[];
  summary: {
    totalGroups: number;
    totalMessages: number;
    activeMessages: number;
    totalStorageBytes: number;
  };
}
export type AuthResponse = { user: PublicUser };
export type UsersResponse = { users: UserWithDevices[] };
export type InvitesResponse = { invites: InviteInfo[] };
export type CreatedInviteInfo = Omit<
  InviteInfo,
  'usedAt' | 'usedBy' | 'usedByUsername' | 'revokedAt'
>;
export type CreateInviteResponse = {
  invite: CreatedInviteInfo;
  invites: CreatedInviteInfo[];
};
export type RevokeInviteResponse = { invite: InviteInfo };
export type CleanupInvitesResponse = { deletedCount: number };
export type DevicesResponse = { devices: DeviceInfo[] };
export type CreateDeviceResponse = { device: Omit<DeviceInfo, 'lastSeenAt'> & { userId: string } };
export type ClaimKeysResponse = {
  devices: Array<{
    id: string;
    userId: string;
    identityKey: string;
    oneTimeKey: OneTimeKeyInput | null;
  }>;
};
export type ReplenishOneTimeKeysResponse = { count: number };
export type CreateMessageResponse = { message: MessageMeta };
export type ConversationsResponse = { conversations: ConversationSummary[] };
export type MessagesResponse = { messages: MessageListItem[] };
export type RevealResponse = {
  envelope: NonNullable<MessageListItem['envelope']>;
  revealedAt: string;
  burn: BurnPolicy;
  destroyAt: string | null;
};
export type AttachmentResponse = { id: string; size: number };
export type HealthResponse = { status: 'ok' };
export interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  announcement: string | null;
  announcementUpdatedAt: string | null;
  announcementUpdatedBy: string | null;
  ownerId: string;
  avatarId: string | null;
  autoClearDays: number | null;
  muteAll: boolean;
  allowMemberMentionAll: boolean;
  allowMemberEditName: boolean;
  allowMemberEditDescription: boolean;
  createdAt: string;
  memberCount: number;
  lastMessageAt: string | null;
  unreadCount: number;
  pinnedAt: string | null;
  muted: boolean;
  manualUnread: boolean;
  archived: boolean;
}

export interface GroupMemberInfo {
  userId: string;
  username: string;
  displayName: string | null;
  bio: string | null;
  avatarId: string | null;
  role: 'owner' | 'admin' | 'member';
  mutedUntil: string | null;
  joinedAt: string;
  devices: Array<Omit<DeviceInfo, 'lastSeenAt'>>;
}

export interface GroupDetail {
  id: string;
  name: string;
  description: string | null;
  announcement: string | null;
  announcementUpdatedAt: string | null;
  announcementUpdatedBy: string | null;
  ownerId: string;
  avatarId: string | null;
  autoClearDays: number | null;
  muteAll: boolean;
  allowMemberMentionAll: boolean;
  allowMemberEditName: boolean;
  allowMemberEditDescription: boolean;
  inviteCode?: string | null;
  createdAt: string;
  members: GroupMemberInfo[];
}

export interface GroupMessageMeta {
  id: string;
  groupId: string;
  senderId: string;
  senderDeviceId: string;
  sessionId: string;
  replyToId: string | null;
  replyCount: number;
  createdAt: string;
  editedAt: string | null;
  editCount: number;
  expiresAt: string | null;
  retention: RetentionPolicy;
  burn: BurnPolicy;
  status: MessageStatus;
  revealedAt: string | null;
  recalledAt: string | null;
  destroyedAt: string | null;
  hasAttachments: boolean;
  readCount: number;
  reactions: MessageReactionSummary[];
}

export interface GroupMessageListItem extends GroupMessageMeta {
  ciphertext: string | null;
}

export interface GroupMessageEditItem {
  id: string;
  version: number;
  senderDeviceId: string;
  sessionId: string;
  ciphertext: string;
  editedAt: string;
}

export type GroupSessionKey = Omit<MessageEnvelopeInput, 'recipientDeviceId'> & {
  id: string;
  sessionId: string;
  senderDeviceId: string;
  createdAt: string;
};
export type GroupSessionKeysResponse = { sessionKeys: GroupSessionKey[] };
export type GroupRevealResponse = Omit<RevealResponse, 'envelope'> & {
  ciphertext: string;
  sessionId: string;
};
export type GroupsResponse = { groups: GroupSummary[] };
export type GroupResponse = { group: GroupDetail };
export type GroupMessagesResponse = { messages: GroupMessageListItem[] };
export interface WsEventData {
  'message.new': MessageMeta & { recipientDeviceIds: string[]; silent?: boolean };
  'message.read': {
    peerId: string;
    readerId: string;
    items: Array<{ id: string; messageId: string; readCount: number }>;
  };
  'message.edited': {
    id: string;
    messageId: string;
    senderId: string;
    recipientId: string;
    editedAt: string;
    editCount: number;
  };
  'message.reaction': {
    id: string;
    messageId: string;
    peerId: string;
    userId: string;
    emoji: string;
    active: boolean;
  };
  'message.revealed': { id: string; messageId: string; recipientId: string; revealedAt: string };
  'message.destroyed': { id: string; messageId: string; destroyedAt: string };
  'message.recalled': { id: string; messageId: string; recalledAt: string };
  'message.expired': { id: string; messageId: string; senderId: string; recipientId: string };
  'device.key_changed': {
    userId: string;
    deviceId: string;
    reason: 'device_added' | 'device_removed';
  };
  'user.updated': {
    userId: string;
    username: string;
    displayName: string | null;
    bio: string | null;
    avatarId: string | null;
    role: UserRole;
  };
  'system.permissions': MemberPermissions;
  presence: { userId: string; online: boolean };
  pong: Record<string, unknown>;
  typing: { fromUserId: string; toUserId: string };
  'group.typing': { groupId: string; fromUserId: string };
  'pin.updated': {
    roomKey: string;
    messageId: string;
    pinned: boolean;
    pinnedBy: string;
    pinnedAt: string | null;
  };
  'group.updated': {
    groupId: string;
    id: string;
    name: string;
    description: string | null;
    announcement: string | null;
    announcementUpdatedAt: string | null;
    announcementUpdatedBy: string | null;
    ownerId: string;
    avatarId: string | null;
    muteAll: boolean;
    allowMemberMentionAll: boolean;
    allowMemberEditName: boolean;
    allowMemberEditDescription: boolean;
    memberIds: string[];
  };
  'group.deleted': { groupId: string; id: string };
  'group.event': GroupSystemEvent;
  'group.history.cleared': {
    groupId: string;
    clearedCount: number;
    beforeAt: string | null;
    actorId: string;
  };
  'group.message.new': GroupMessageMeta & { silent?: boolean };
  'group.message.read': {
    groupId: string;
    readerId: string;
    items: Array<{ id: string; messageId: string; readCount: number }>;
  };
  'group.message.edited': {
    groupId: string;
    id: string;
    messageId: string;
    senderDeviceId: string;
    sessionId: string;
    editedAt: string;
    editCount: number;
  };
  'group.message.reaction': {
    groupId: string;
    id: string;
    messageId: string;
    userId: string;
    emoji: string;
    active: boolean;
  };
  'group.message.revealed': {
    groupId: string;
    id: string;
    messageId: string;
    revealedAt: string;
    destroyAt: string | null;
  };
  'group.message.destroyed': {
    groupId: string;
    id: string;
    messageId: string;
    destroyedAt: string;
  };
  'group.message.recalled': {
    groupId: string;
    id: string;
    messageId: string;
    recalledAt: string;
  };
  'group.message.expired': { groupId: string; id: string; messageId: string };
  'group.session_key': { groupId: string; sessionId: string; senderDeviceId: string };
}
export type WsServerFrame = { [K in WsEventName]: { type: K; data: WsEventData[K] } }[WsEventName];

// 平台关于与更新检查
export const REPOSITORY_URL = 'https://github.com/hyrchen/Seplex';

export const updateCheckStatusSchema = z.enum([
  'up_to_date',
  'update_available',
  'ahead',
  'unknown',
]);
export type UpdateCheckStatus = z.infer<typeof updateCheckStatusSchema>;

export const adminUpdateCheckSchema = z.object({
  checkedAt: z.string().datetime({ offset: true }),
  currentVersion: z.string().min(1),
  latestVersion: z.string().min(1).nullable(),
  status: updateCheckStatusSchema,
  releaseName: z.string().min(1).nullable(),
  releaseUrl: z.string().url().nullable(),
  publishedAt: z.string().datetime({ offset: true }).nullable(),
  releaseNotes: z.string().nullable(),
  cached: z.boolean(),
});
export type AdminUpdateCheckResult = z.infer<typeof adminUpdateCheckSchema>;

export const adminAboutSchema = z.object({
  version: z.string().min(1),
  repositoryUrl: z.string().url(),
  lastUpdateCheck: adminUpdateCheckSchema.nullable(),
});
export type AdminAboutInfo = z.infer<typeof adminAboutSchema>;
