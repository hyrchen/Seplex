import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import {
  addGroupMembersRequestSchema,
  clearGroupHistoryRequestSchema,
  createGroupRequestSchema,
  muteGroupMemberRequestSchema,
  updateGroupRequestSchema,
  updateGroupMemberRoleRequestSchema,
  transferGroupOwnerRequestSchema,
  joinGroupByInviteRequestSchema,
  postGroupSessionKeysRequestSchema,
  createGroupMessageRequestSchema,
  editGroupMessageRequestSchema,
  toggleReactionRequestSchema,
  historyQuerySchema,
  markReadRequestSchema,
  type BurnPolicy,
  type RetentionPolicy,
  type GroupDetail,
  type GroupMemberInfo,
  type GroupMessageEditItem,
  type GroupMessageMeta,
  type GroupSystemEvent,
  type GroupSystemEventType,
  type MessageReactionSummary,
  type MessageReaderInfo,
  type PinnedMessageInfo,
  type ReactionDetailItem,
  type ReactionDetailUser,
  type WsEventData,
} from '@seplex/shared';
import type { Db, GroupMessageRow } from './db.js';
import type { ServerConfig } from './config.js';
import type { PushDispatcher } from './push.js';
import type { WsHub } from './ws.js';
import { AppError } from './errors.js';
import { messageIdForSend } from './message-id.js';

type GroupRoute = { Params: { id: string } };
type MessageRoute = { Params: { id: string; messageId: string } };
type ExpiryRow = Pick<GroupMessageRow, 'expires_at' | 'revealed_at' | 'burn_mode' | 'burn_seconds'>;
interface Context<User> {
  db: Db;
  hub: WsHub;
  push: PushDispatcher;
  config: ServerConfig;
  nowMs(): number;
  requireUser(req: FastifyRequest): User;
  requireDevice(user: User, req: FastifyRequest): string;
  canCreateGroup(): boolean;
  saveAvatar(req: FastifyRequest): string;
  unlinkAvatar(id: string | null): void;
  parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S>;
  rowToBurn(row: GroupMessageRow): BurnPolicy;
  rowToRetention(row: GroupMessageRow): RetentionPolicy;
  bindAttachment(
    messageId: string | null,
    groupMessageId: string | null,
    attachmentId: string,
    ownerId: string,
    now: number,
  ): void;
  sweepExpired(): number;
  unlinkBlob(id: string): void;
  isMessageExpired(row: ExpiryRow, now: number): boolean;
  viewOnceFallbackMs: number;
}
const iso = (ms: number) => new Date(ms).toISOString();
const missing = () => new AppError(404, 'NOT_FOUND', '群组或资源不存在');
const gone = () => new AppError(409, 'MESSAGE_GONE', '消息已销毁、撤回或过期');
const invalid = (message: string) => new AppError(400, 'VALIDATION_ERROR', message);

export function registerGroups<User extends { id: string; role: 'admin' | 'user' }>(
  app: FastifyInstance,
  ctx: Context<User>,
) {
  const { db, hub, push, config, nowMs, requireUser, requireDevice, parseBody, sweepExpired } = ctx;
  const root = '/api/groups';
  const groupPath = root + '/:id';
  const keys = groupPath + '/session-keys';
  const messages = groupPath + '/messages';
  const item = messages + '/:messageId';
  const memberIds = db
    .prepare('SELECT user_id FROM group_members WHERE group_id=? ORDER BY joined_at,rowid')
    .pluck();
  function members(id: string) {
    return memberIds.all(id) as string[];
  }
  function notify<K extends keyof WsEventData>(ids: string[], event: K, data: WsEventData[K]) {
    for (const uid of ids) hub.sendToUser(uid, event, data);
  }
  function memberRole(groupId: string, userId: string): 'owner' | 'admin' | 'member' | null {
    const role = db
      .prepare('SELECT role FROM group_members WHERE group_id=? AND user_id=?')
      .pluck()
      .get(groupId, userId) as 'owner' | 'admin' | 'member' | undefined;
    return role ?? null;
  }
  // 必须先校验成员，再校验设备、管理员权限和业务参数，避免泄露群是否存在。
  function member(req: FastifyRequest<GroupRoute>, perm: boolean | 'owner' | 'manager' = false) {
    const user = requireUser(req);
    const role = memberRole(req.params.id, user.id);
    if (!role) throw missing();
    if (perm === true || perm === 'owner') {
      if (role !== 'owner') throw new AppError(403, 'FORBIDDEN', '仅群主可执行此操作');
    } else if (perm === 'manager') {
      if (role !== 'owner' && role !== 'admin')
        throw new AppError(403, 'FORBIDDEN', '仅群主或群管理员可管理群组');
    }
    return user;
  }
  function device(req: FastifyRequest<GroupRoute>) {
    const user = member(req);
    return { user, deviceId: requireDevice(user, req), groupId: req.params.id };
  }
  function checkSender(actual: string, expected: string) {
    if (actual !== expected) throw new AppError(403, 'DEVICE_MISMATCH', '发送设备与请求设备不一致');
  }
  const devices = db.prepare(
    'SELECT id,name,identity_key AS identityKey,created_at AS createdAt FROM devices WHERE user_id=? ORDER BY created_at',
  );
  function detail(id: string, includeInviteCode = false): GroupDetail {
    const raw = db
      .prepare(
        `SELECT id,name,description,announcement,announcement_updated_at AS announcementUpdatedAt,announcement_updated_by AS announcementUpdatedBy,owner_id AS ownerId,avatar_id AS avatarId,auto_clear_days AS autoClearDays,mute_all AS muteAll,allow_member_mention_all AS allowMemberMentionAll,allow_member_edit_name AS allowMemberEditName,allow_member_edit_description AS allowMemberEditDescription,invite_code AS inviteCode,created_at AS createdAt FROM groups WHERE id=?`,
      )
      .get(id) as Omit<
      GroupDetail,
      | 'members'
      | 'muteAll'
      | 'allowMemberMentionAll'
      | 'allowMemberEditName'
      | 'allowMemberEditDescription'
    > & {
      muteAll: number;
      allowMemberMentionAll: number;
      allowMemberEditName: number;
      allowMemberEditDescription: number;
      inviteCode: string | null;
    };
    const rows = db
      .prepare(
        `SELECT gm.user_id AS userId,u.username,u.display_name AS displayName,u.bio,u.avatar_id AS avatarId,gm.role,gm.muted_until AS mutedUntil,gm.joined_at AS joinedAt
      FROM group_members gm JOIN users u ON u.id=gm.user_id WHERE gm.group_id=? ORDER BY gm.joined_at,gm.rowid`,
      )
      .all(id) as Omit<GroupMemberInfo, 'devices'>[];
    return {
      ...raw,
      muteAll: raw.muteAll === 1,
      allowMemberMentionAll: raw.allowMemberMentionAll === 1,
      allowMemberEditName: raw.allowMemberEditName === 1,
      allowMemberEditDescription: raw.allowMemberEditDescription === 1,
      inviteCode: includeInviteCode ? raw.inviteCode : null,
      members: rows.map((m) => ({
        ...m,
        devices: devices.all(m.userId) as GroupMemberInfo['devices'],
      })),
    };
  }
  function updated(id: string, removed?: string) {
    const group = detail(id);
    const ids = group.members.map((m) => m.userId);
    notify(removed ? [...ids, removed] : ids, 'group.updated', {
      groupId: id,
      id,
      name: group.name,
      description: group.description,
      announcement: group.announcement,
      announcementUpdatedAt: group.announcementUpdatedAt,
      announcementUpdatedBy: group.announcementUpdatedBy,
      ownerId: group.ownerId,
      avatarId: group.avatarId,
      muteAll: group.muteAll,
      allowMemberMentionAll: group.allowMemberMentionAll,
      allowMemberEditName: group.allowMemberEditName,
      allowMemberEditDescription: group.allowMemberEditDescription,
      memberIds: ids,
    });
    return { group };
  }
  function recordEvent(
    groupId: string,
    actorId: string,
    eventType: GroupSystemEventType,
    detailObj: Record<string, unknown>,
    time = iso(nowMs()),
  ): GroupSystemEvent {
    const ev: GroupSystemEvent = {
      id: randomUUID(),
      groupId,
      actorId,
      eventType,
      detail: detailObj,
      createdAt: time,
    };
    db.prepare(
      'INSERT INTO group_events(id,group_id,actor_id,event_type,detail_json,created_at) VALUES (?,?,?,?,?,?)',
    ).run(ev.id, ev.groupId, ev.actorId, ev.eventType, JSON.stringify(ev.detail), ev.createdAt);
    notify(members(groupId), 'group.event', ev);
    return ev;
  }
  function addMembers(id: string, owner: string, requested: string[], time: string): string[] {
    const existing = new Set(members(id));
    const additions = [...new Set(requested)].filter((uid) => !existing.has(uid));
    if (existing.size + additions.length > config.maxGroupMembers)
      throw new AppError(400, 'GROUP_LIMIT_EXCEEDED', '群成员人数超过上限');
    const exists = db.prepare('SELECT 1 FROM users WHERE id=?');
    const insert = db.prepare(
      'INSERT INTO group_members(group_id,user_id,role,joined_at) VALUES (?,?,?,?)',
    );
    for (const uid of additions) {
      if (!exists.get(uid)) throw invalid('群成员用户不存在');
      insert.run(id, uid, uid === owner ? 'owner' : 'member', time);
    }
    return additions;
  }
  app.post(root, async (req, reply) => {
    const actor = requireUser(req);
    if (actor.role !== 'admin' && !ctx.canCreateGroup()) {
      throw new AppError(403, 'FORBIDDEN', '管理员已关闭普通成员创建群聊权限');
    }
    const owner = actor.id;
    const {
      name,
      memberIds = [],
      autoClearDays = null,
    } = parseBody(createGroupRequestSchema, req.body);
    const id = randomUUID(),
      time = iso(nowMs());
    db.transaction(() => {
      db.prepare(
        'INSERT INTO groups(id,name,owner_id,auto_clear_days,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      ).run(id, name, owner, autoClearDays, time, time);
      addMembers(id, owner, [owner, ...memberIds], time);
    })();
    recordEvent(id, owner, 'group_created', { name }, time);
    reply.code(201);
    return updated(id);
  });
  app.get(root, async (req) => {
    const user = requireUser(req);
    sweepExpired();
    const rows = db
      .prepare(
        `SELECT g.id,g.name,g.description,g.announcement,g.announcement_updated_at AS announcementUpdatedAt,g.announcement_updated_by AS announcementUpdatedBy,g.owner_id AS ownerId,g.avatar_id AS avatarId,g.auto_clear_days AS autoClearDays,g.mute_all AS muteAll,g.allow_member_mention_all AS allowMemberMentionAll,g.allow_member_edit_name AS allowMemberEditName,g.allow_member_edit_description AS allowMemberEditDescription,g.created_at AS createdAt,
      (SELECT count(*) FROM group_members WHERE group_id=g.id) AS memberCount,
      (SELECT max(created_at) FROM group_messages WHERE group_id=g.id) AS lastMessageAt,
      (SELECT count(*) FROM group_messages m
        WHERE m.group_id=g.id AND m.sender_id!=? AND m.status IN ('active','viewed')
          AND m.burn_mode='off'
          AND NOT EXISTS (SELECT 1 FROM group_message_reads r WHERE r.message_id=m.id AND r.user_id=?)) AS unreadCount,
      rp.pinned_at AS pinnedAt,
      COALESCE(rp.muted, 0) AS muted,
      COALESCE(rp.manual_unread, 0) AS manualUnread,
      COALESCE(rp.archived, 0) AS archived
      FROM groups g
      JOIN group_members gm ON gm.group_id=g.id
      LEFT JOIN room_preferences rp ON rp.user_id=? AND rp.room_key=('group:' || g.id)
      WHERE gm.user_id=?
      ORDER BY (rp.pinned_at IS NULL) ASC, rp.pinned_at DESC, lastMessageAt DESC,g.created_at DESC,g.rowid DESC`,
      )
      .all(user.id, user.id, user.id, user.id) as Array<{
      id: string;
      name: string;
      description: string | null;
      announcement: string | null;
      announcementUpdatedAt: string | null;
      announcementUpdatedBy: string | null;
      ownerId: string;
      avatarId: string | null;
      autoClearDays: number | null;
      muteAll: number;
      allowMemberMentionAll: number;
      allowMemberEditName: number;
      allowMemberEditDescription: number;
      createdAt: string;
      memberCount: number;
      lastMessageAt: string | null;
      unreadCount: number;
      pinnedAt: string | null;
      muted: number;
      manualUnread: number;
      archived: number;
    }>;
    return {
      groups: rows.map((r) => ({
        ...r,
        muteAll: r.muteAll === 1,
        allowMemberMentionAll: r.allowMemberMentionAll === 1,
        allowMemberEditName: r.allowMemberEditName === 1,
        allowMemberEditDescription: r.allowMemberEditDescription === 1,
        unreadCount: Number(r.unreadCount),
        muted: r.muted === 1,
        manualUnread: r.manualUnread === 1,
        archived: r.archived === 1,
      })),
    };
  });
  app.put<GroupRoute>(groupPath + '/avatar', async (req) => {
    const user = member(req);
    const r = memberRole(req.params.id, user.id);
    if (r !== 'owner' && r !== 'admin' && user.role !== 'admin') {
      throw new AppError(403, 'FORBIDDEN', '仅群主或管理员可修改群头像');
    }
    const oldAvatar = db
      .prepare('SELECT avatar_id FROM groups WHERE id=?')
      .pluck()
      .get(req.params.id) as string | null | undefined;
    const avatarId = ctx.saveAvatar(req);
    db.prepare('UPDATE groups SET avatar_id=?,updated_at=? WHERE id=?').run(
      avatarId,
      iso(nowMs()),
      req.params.id,
    );
    ctx.unlinkAvatar(oldAvatar ?? null);
    recordEvent(req.params.id, user.id, 'group_avatar_updated', { removed: false });
    return updated(req.params.id);
  });
  app.delete<GroupRoute>(groupPath + '/avatar', async (req) => {
    const user = member(req);
    const r = memberRole(req.params.id, user.id);
    if (r !== 'owner' && r !== 'admin' && user.role !== 'admin') {
      throw new AppError(403, 'FORBIDDEN', '仅群主或管理员可移除群头像');
    }
    const oldAvatar = db
      .prepare('SELECT avatar_id FROM groups WHERE id=?')
      .pluck()
      .get(req.params.id) as string | null | undefined;
    db.prepare('UPDATE groups SET avatar_id=NULL,updated_at=? WHERE id=?').run(
      iso(nowMs()),
      req.params.id,
    );
    ctx.unlinkAvatar(oldAvatar ?? null);
    recordEvent(req.params.id, user.id, 'group_avatar_updated', { removed: true });
    return updated(req.params.id);
  });
  app.get<GroupRoute>(groupPath, async (req) => {
    const user = member(req);
    const role = memberRole(req.params.id, user.id);
    return { group: detail(req.params.id, role === 'owner' || role === 'admin') };
  });

  app.post(root + '/join-by-invite', async (req) => {
    const user = requireUser(req);
    const { code } = parseBody(joinGroupByInviteRequestSchema, req.body);
    const row = db
      .prepare('SELECT id, owner_id FROM groups WHERE invite_code = ?')
      .get(code) as { id: string; owner_id: string } | undefined;
    if (!row) throw new AppError(404, 'NOT_FOUND', '群邀请链接无效或已失效');
    const time = iso(nowMs());
    let added: string[] = [];
    db.transaction(() => {
      added = addMembers(row.id, row.owner_id, [user.id], time);
      if (added.length > 0) {
        db.prepare('UPDATE groups SET updated_at=? WHERE id=?').run(time, row.id);
      }
    })();
    if (added.length > 0) {
      recordEvent(row.id, user.id, 'members_added', { userIds: [user.id], viaInvite: true }, time);
      return updated(row.id);
    }
    const role = memberRole(row.id, user.id);
    return { group: detail(row.id, role === 'owner' || role === 'admin') };
  });
  app.patch<GroupRoute>(groupPath, async (req) => {
    const actor = member(req);
    const actorRole = memberRole(req.params.id, actor.id);
    const isManager = actorRole === 'owner' || actorRole === 'admin';
    const {
      name,
      description,
      announcement,
      autoClearDays,
      applyToExisting,
      muteAll,
      allowMemberMentionAll,
      allowMemberEditName,
      allowMemberEditDescription,
    } = parseBody(updateGroupRequestSchema, req.body);
    if (autoClearDays !== undefined && actorRole !== 'owner') {
      throw new AppError(403, 'FORBIDDEN', '仅群主可修改定时清空策略');
    }
    if (
      !isManager &&
      (muteAll !== undefined ||
        allowMemberMentionAll !== undefined ||
        allowMemberEditName !== undefined ||
        allowMemberEditDescription !== undefined ||
        announcement !== undefined)
    ) {
      throw new AppError(403, 'FORBIDDEN', '仅群主或群管理员可管理群设置与群公告');
    }
    const prev = db
      .prepare(
        'SELECT name, description, announcement, mute_all, allow_member_mention_all, allow_member_edit_name, allow_member_edit_description FROM groups WHERE id=?',
      )
      .get(req.params.id) as
      | {
          name: string;
          description: string | null;
          announcement: string | null;
          mute_all: number;
          allow_member_mention_all: number;
          allow_member_edit_name: number;
          allow_member_edit_description: number;
        }
      | undefined;
    if (!prev) throw missing();
    if (name !== undefined && !isManager && prev.allow_member_edit_name !== 1) {
      throw new AppError(403, 'FORBIDDEN', '仅群主或群管理员可修改群名称');
    }
    if (description !== undefined && !isManager && prev.allow_member_edit_description !== 1) {
      throw new AppError(403, 'FORBIDDEN', '仅群主或群管理员可修改群简介');
    }
    const time = iso(nowMs());
    const cleanDesc =
      description !== undefined
        ? description && description.trim()
          ? description.trim()
          : null
        : undefined;
    const cleanAnn =
      announcement !== undefined
        ? announcement && announcement.trim()
          ? announcement.trim()
          : null
        : undefined;
    db.transaction(() => {
      if (name !== undefined) {
        db.prepare('UPDATE groups SET name=?,updated_at=? WHERE id=?').run(
          name,
          time,
          req.params.id,
        );
      }
      if (cleanDesc !== undefined) {
        db.prepare('UPDATE groups SET description=?,updated_at=? WHERE id=?').run(
          cleanDesc,
          time,
          req.params.id,
        );
      }
      if (cleanAnn !== undefined) {
        if (cleanAnn !== null) {
          db.prepare(
            'UPDATE groups SET announcement=?,announcement_updated_at=?,announcement_updated_by=?,updated_at=? WHERE id=?',
          ).run(cleanAnn, time, actor.id, time, req.params.id);
        } else {
          db.prepare(
            'UPDATE groups SET announcement=NULL,announcement_updated_at=NULL,announcement_updated_by=NULL,updated_at=? WHERE id=?',
          ).run(time, req.params.id);
        }
      }
      if (muteAll !== undefined) {
        db.prepare('UPDATE groups SET mute_all=?,updated_at=? WHERE id=?').run(
          muteAll ? 1 : 0,
          time,
          req.params.id,
        );
      }
      if (allowMemberMentionAll !== undefined) {
        db.prepare('UPDATE groups SET allow_member_mention_all=?,updated_at=? WHERE id=?').run(
          allowMemberMentionAll ? 1 : 0,
          time,
          req.params.id,
        );
      }
      if (allowMemberEditName !== undefined) {
        db.prepare('UPDATE groups SET allow_member_edit_name=?,updated_at=? WHERE id=?').run(
          allowMemberEditName ? 1 : 0,
          time,
          req.params.id,
        );
      }
      if (allowMemberEditDescription !== undefined) {
        db.prepare('UPDATE groups SET allow_member_edit_description=?,updated_at=? WHERE id=?').run(
          allowMemberEditDescription ? 1 : 0,
          time,
          req.params.id,
        );
      }
      if (autoClearDays !== undefined) {
        db.prepare('UPDATE groups SET auto_clear_days=?,updated_at=? WHERE id=?').run(
          autoClearDays,
          time,
          req.params.id,
        );
        if (applyToExisting && autoClearDays !== null) {
          const ttlMs = autoClearDays * 86_400_000;
          const existingRows = db
            .prepare(
              `SELECT id,created_at,expires_at FROM group_messages WHERE group_id=? AND status IN ('active','viewed')`,
            )
            .all(req.params.id) as Array<{
            id: string;
            created_at: string;
            expires_at: string | null;
          }>;
          const updateExp = db.prepare('UPDATE group_messages SET expires_at=? WHERE id=?');
          for (const row of existingRows) {
            const candidate = Date.parse(row.created_at) + ttlMs;
            const current = row.expires_at ? Date.parse(row.expires_at) : Infinity;
            if (candidate < current) updateExp.run(iso(candidate), row.id);
          }
        }
      }
    })();
    if (name !== undefined && name !== prev.name) {
      recordEvent(req.params.id, actor.id, 'group_renamed', { name }, time);
    }
    if (cleanDesc !== undefined && cleanDesc !== prev.description) {
      recordEvent(
        req.params.id,
        actor.id,
        'group_description_updated',
        { removed: cleanDesc === null },
        time,
      );
    }
    if (cleanAnn !== undefined && cleanAnn !== prev.announcement) {
      recordEvent(
        req.params.id,
        actor.id,
        'group_announcement_updated',
        { announcement: cleanAnn },
        time,
      );
    }
    if (muteAll !== undefined && (muteAll ? 1 : 0) !== prev.mute_all) {
      recordEvent(req.params.id, actor.id, 'group_mute_updated', { muteAll }, time);
    }
    const permChanges: Record<string, boolean> = {};
    if (
      allowMemberMentionAll !== undefined &&
      (allowMemberMentionAll ? 1 : 0) !== prev.allow_member_mention_all
    ) {
      permChanges.allowMemberMentionAll = allowMemberMentionAll;
    }
    if (
      allowMemberEditName !== undefined &&
      (allowMemberEditName ? 1 : 0) !== prev.allow_member_edit_name
    ) {
      permChanges.allowMemberEditName = allowMemberEditName;
    }
    if (
      allowMemberEditDescription !== undefined &&
      (allowMemberEditDescription ? 1 : 0) !== prev.allow_member_edit_description
    ) {
      permChanges.allowMemberEditDescription = allowMemberEditDescription;
    }
    if (Object.keys(permChanges).length > 0) {
      recordEvent(req.params.id, actor.id, 'group_permissions_updated', permChanges, time);
    }
    if (applyToExisting && autoClearDays !== null && autoClearDays !== undefined) {
      sweepExpired();
    }
    return updated(req.params.id);
  });
  app.post<GroupRoute>(groupPath + '/members', async (req) => {
    const manager = member(req, 'manager');
    const { userIds } = parseBody(addGroupMembersRequestSchema, req.body);
    const { id } = req.params;
    const ownerId = db.prepare('SELECT owner_id FROM groups WHERE id=?').pluck().get(id) as string;
    const time = iso(nowMs());
    let added: string[] = [];
    db.transaction(() => {
      added = addMembers(id, ownerId, userIds, time);
      db.prepare('UPDATE groups SET updated_at=? WHERE id=?').run(time, id);
    })();
    if (added.length > 0) {
      recordEvent(id, manager.id, 'members_added', { userIds: added }, time);
    }
    return updated(id);
  });
  app.patch<{ Params: { id: string; userId: string } }>(
    groupPath + '/members/:userId/role',
    async (req) => {
      const owner = member(req, 'owner');
      const { id, userId } = req.params;
      if (userId === owner.id) throw invalid('不能修改群主自身角色');
      const { role } = parseBody(updateGroupMemberRoleRequestSchema, req.body);
      const current = memberRole(id, userId);
      if (!current) throw missing();
      const time = iso(nowMs());
      db.prepare('UPDATE group_members SET role=? WHERE group_id=? AND user_id=?').run(
        role,
        id,
        userId,
      );
      db.prepare('UPDATE groups SET updated_at=? WHERE id=?').run(time, id);
      if (current !== role) {
        recordEvent(id, owner.id, 'member_role_updated', { targetUserId: userId, role }, time);
      }
      return updated(id);
    },
  );
  app.patch<{ Params: { id: string; userId: string } }>(
    groupPath + '/members/:userId/mute',
    async (req) => {
      const actor = member(req, 'manager');
      const { id, userId } = req.params;
      if (userId === actor.id) throw invalid('不能禁言自己');
      const actorRole = memberRole(id, actor.id);
      const targetRole = memberRole(id, userId);
      if (!targetRole) throw missing();
      if (targetRole === 'owner') throw new AppError(403, 'FORBIDDEN', '不能禁言群主');
      if (actorRole !== 'owner' && targetRole === 'admin') {
        throw new AppError(403, 'FORBIDDEN', '群管理员无权禁言其他群管理员');
      }
      const body = parseBody(muteGroupMemberRequestSchema, req.body);
      const now = nowMs();
      const time = iso(now);
      const mutedUntil =
        body.mode === 'off'
          ? null
          : body.mode === 'permanent'
            ? '9999-12-31T23:59:59.999Z'
            : iso(now + (body.seconds ?? 600) * 1000);
      db.prepare('UPDATE group_members SET muted_until=? WHERE group_id=? AND user_id=?').run(
        mutedUntil,
        id,
        userId,
      );
      db.prepare('UPDATE groups SET updated_at=? WHERE id=?').run(time, id);
      recordEvent(
        id,
        actor.id,
        'member_muted',
        { targetUserId: userId, mutedUntil, mode: body.mode },
        time,
      );
      return updated(id);
    },
  );
  /**
   * 留痕清理指定时间点之前的群聊历史（原文与附件彻底销毁，状态记为 destroyed 并在群时间线留下不可删除的系统清理记录）
   */
  function clearGroupHistory(
    groupId: string,
    actorId: string,
    params: { beforeDays?: number | null; beforeAt?: string | null },
  ) {
    const now = nowMs();
    const time = iso(now);
    let cutoffIso: string | null = null;
    if (params.beforeAt) {
      const parsed = Date.parse(params.beforeAt);
      if (!Number.isFinite(parsed)) throw invalid('清理截止时间格式无效');
      cutoffIso = iso(parsed);
    } else if (params.beforeDays !== undefined && params.beforeDays !== null && params.beforeDays > 0) {
      cutoffIso = iso(now - params.beforeDays * 86_400_000);
    }

    const targets = (
      cutoffIso
        ? db
            .prepare(
              `SELECT id FROM group_messages WHERE group_id=? AND status IN ('active','viewed') AND created_at <= ?`,
            )
            .all(groupId, cutoffIso)
        : db
            .prepare(
              `SELECT id FROM group_messages WHERE group_id=? AND status IN ('active','viewed')`,
            )
            .all(groupId)
    ) as Array<{ id: string }>;

    const blobIds: string[] = [];
    db.transaction(() => {
      for (const { id: msgId } of targets) {
        const files = removeFiles.all(msgId) as string[];
        blobIds.push(...files);
        db.prepare(
          "UPDATE group_messages SET status='destroyed', destroyed_at=?, ciphertext=NULL WHERE id=?",
        ).run(time, msgId);
        db.prepare('DELETE FROM pinned_messages WHERE message_id=?').run(msgId);
        db.prepare('DELETE FROM group_message_edits WHERE message_id=?').run(msgId);
        db.prepare('DELETE FROM group_message_reactions WHERE message_id=?').run(msgId);
      }
      db.prepare('UPDATE groups SET updated_at=? WHERE id=?').run(time, groupId);
    })();
    for (const f of blobIds) ctx.unlinkBlob(f);

    recordEvent(
      groupId,
      actorId,
      'group_history_cleared',
      {
        clearedCount: targets.length,
        beforeDays: params.beforeDays ?? null,
        beforeAt: cutoffIso,
      },
      time,
    );
    notify(members(groupId), 'group.history.cleared', {
      groupId,
      clearedCount: targets.length,
      beforeAt: cutoffIso,
      actorId,
    });
    return { clearedCount: targets.length, beforeAt: cutoffIso };
  }

  app.post<GroupRoute>(groupPath + '/clear-history', async (req) => {
    const actor = member(req);
    const role = memberRole(req.params.id, actor.id);
    if (role !== 'owner' && actor.role !== 'admin') {
      throw new AppError(403, 'FORBIDDEN', '仅群主或系统管理员可按时间清理群聊历史');
    }
    const body = parseBody(clearGroupHistoryRequestSchema, req.body);
    return clearGroupHistory(req.params.id, actor.id, body);
  });
  app.post<GroupRoute>(groupPath + '/transfer-owner', async (req) => {
    const owner = member(req, 'owner');
    const { id } = req.params;
    const { targetUserId } = parseBody(transferGroupOwnerRequestSchema, req.body);
    if (targetUserId === owner.id) throw invalid('目标成员已是群主');
    if (!memberRole(id, targetUserId)) throw missing();
    const time = iso(nowMs());
    db.transaction(() => {
      db.prepare("UPDATE group_members SET role='admin' WHERE group_id=? AND user_id=?").run(
        id,
        owner.id,
      );
      db.prepare("UPDATE group_members SET role='owner' WHERE group_id=? AND user_id=?").run(
        id,
        targetUserId,
      );
      db.prepare('UPDATE groups SET owner_id=?, updated_at=? WHERE id=?').run(
        targetUserId,
        time,
        id,
      );
    })();
    recordEvent(id, owner.id, 'owner_transferred', { targetUserId }, time);
    return updated(id);
  });
  app.post<GroupRoute>(groupPath + '/invite-link', async (req) => {
    member(req, 'manager');
    const { id } = req.params;
    const code = randomBytes(14).toString('base64url');
    db.prepare('UPDATE groups SET invite_code=?, updated_at=? WHERE id=?').run(
      code,
      iso(nowMs()),
      id,
    );
    return { inviteCode: code };
  });
  app.delete<GroupRoute>(groupPath + '/invite-link', async (req) => {
    member(req, 'manager');
    const { id } = req.params;
    db.prepare('UPDATE groups SET invite_code=NULL, updated_at=? WHERE id=?').run(
      iso(nowMs()),
      id,
    );
    return { inviteCode: null };
  });
  const removeFiles = db
    .prepare('DELETE FROM attachments WHERE group_message_id=? RETURNING id')
    .pluck();
  function removeAttachments(messageId: string) {
    for (const id of removeFiles.all(messageId) as string[]) ctx.unlinkBlob(id);
  }
  function purge(messageId: string, status: 'destroyed' | 'recalled', time: string) {
    db.prepare(`UPDATE group_messages SET status=?,${status}_at=?,ciphertext=NULL WHERE id=?`).run(
      status,
      time,
      messageId,
    );
    db.prepare('DELETE FROM pinned_messages WHERE message_id=?').run(messageId);
    removeAttachments(messageId);
  }
  const pending = db.prepare(
    'SELECT 1 FROM group_message_views WHERE message_id=? AND destroyed_at IS NULL LIMIT 1',
  );
  // 在同一事务内标记账号销毁，并在最后一位有资格的成员退出或销毁后清除共享内容。
  const destroyView = db.transaction((messageId: string, userId: string, time: string) => {
    const result = db
      .prepare(
        'UPDATE group_message_views SET destroyed_at=? WHERE message_id=? AND user_id=? AND destroyed_at IS NULL',
      )
      .run(time, messageId, userId);
    if (!result.changes) return false;
    if (!pending.get(messageId)) purge(messageId, 'destroyed', time);
    return true;
  });
  app.delete<{ Params: { id: string; userId: string } }>(
    groupPath + '/members/:userId',
    async (req, reply) => {
      const { id, userId } = req.params;
      const user = member(req);
      if (user.id !== userId) {
        const actorRole = memberRole(id, user.id);
        const targetRole = memberRole(id, userId);
        if (actorRole !== 'owner' && !(actorRole === 'admin' && targetRole === 'member')) {
          throw new AppError(403, 'FORBIDDEN', '无权移除该成员');
        }
      }
      const deleted = db.transaction(() => {
        const role = db
          .prepare('DELETE FROM group_members WHERE group_id=? AND user_id=? RETURNING role')
          .pluck()
          .get(id, userId);
        if (!role) throw missing();
        // 退群时删除发给该用户的信封，重新加入也不重新发放历史密钥。
        db.prepare(
          `DELETE FROM group_session_keys WHERE group_id=? AND recipient_device_id IN (SELECT id FROM devices WHERE user_id=?)`,
        ).run(id, userId);
        const next = members(id)[0];
        if (!next) {
          const oldAvatar = db
            .prepare('SELECT avatar_id FROM groups WHERE id=?')
            .pluck()
            .get(id) as string | null | undefined;
          const files = db
            .prepare(
              `DELETE FROM attachments WHERE group_message_id IN (SELECT id FROM group_messages WHERE group_id=?) RETURNING id`,
            )
            .pluck()
            .all(id) as string[];
          db.prepare('DELETE FROM pinned_messages WHERE room_key=?').run('group:' + id);
          db.prepare('DELETE FROM room_preferences WHERE room_key=?').run('group:' + id);
          db.prepare('DELETE FROM groups WHERE id=?').run(id);
          for (const file of files) ctx.unlinkBlob(file);
          ctx.unlinkAvatar(oldAvatar ?? null);
          return true;
        }
        const outstanding = db
          .prepare(
            `SELECT m.id FROM group_messages m JOIN group_message_views v ON v.message_id=m.id
           WHERE m.group_id=? AND m.status='active' AND v.user_id=? AND v.destroyed_at IS NULL`,
          )
          .pluck()
          .all(id, userId) as string[];
        for (const messageId of outstanding) destroyView(messageId, userId, iso(nowMs()));
        if (role === 'owner') {
          db.prepare("UPDATE group_members SET role='owner' WHERE group_id=? AND user_id=?").run(
            id,
            next,
          );
          db.prepare('UPDATE groups SET owner_id=? WHERE id=?').run(next, id);
        }
        db.prepare('UPDATE groups SET updated_at=? WHERE id=?').run(iso(nowMs()), id);
        return false;
      })();
      if (deleted) {
        hub.sendToUser(userId, 'group.deleted', { groupId: id, id });
        return reply.code(204).send();
      }
      recordEvent(
        id,
        user.id,
        user.id === userId ? 'member_left' : 'member_removed',
        { targetUserId: userId },
      );
      return updated(id, userId);
    },
  );

  app.post<GroupRoute>(keys, async (req, reply) => {
    const { deviceId, groupId } = device(req);
    const { senderDeviceId, sessionId, envelopes } = parseBody(
      postGroupSessionKeysRequestSchema,
      req.body,
    );
    checkSender(deviceId, senderDeviceId);
    const recipient = db
      .prepare(
        `SELECT d.user_id FROM devices d JOIN group_members gm ON gm.user_id=d.user_id WHERE gm.group_id=? AND d.id=?`,
      )
      .pluck();
    const insert =
      db.prepare(`INSERT INTO group_session_keys(id,group_id,session_id,sender_device_id,recipient_device_id,olm_type,ciphertext,created_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(group_id,session_id,sender_device_id,recipient_device_id) DO NOTHING`);
    const targets = new Set<string>();
    const time = iso(nowMs());
    let stored = 0;
    db.transaction(() => {
      for (const e of envelopes) {
        const uid = recipient.get(groupId, e.recipientDeviceId) as string | undefined;
        if (!uid || e.recipientDeviceId === deviceId)
          throw invalid('收件设备必须是群成员的其他设备');
        if (
          insert.run(
            randomUUID(),
            groupId,
            sessionId,
            deviceId,
            e.recipientDeviceId,
            e.olmType,
            e.ciphertext,
            time,
          ).changes
        ) {
          stored++;
          targets.add(uid);
        }
      }
    })();
    notify([...targets], 'group.session_key', { groupId, sessionId, senderDeviceId });
    reply.code(201);
    return { stored };
  });
  app.get<GroupRoute>(keys, async (req) => {
    const { deviceId, groupId } = device(req);
    return {
      sessionKeys: db
        .prepare(
          `SELECT id,session_id AS sessionId,sender_device_id AS senderDeviceId,olm_type AS olmType,ciphertext,created_at AS createdAt
      FROM group_session_keys WHERE group_id=? AND recipient_device_id=? ORDER BY created_at,rowid`,
        )
        .all(groupId, deviceId),
    };
  });

  const attachment = db.prepare('SELECT 1 FROM attachments WHERE group_message_id=? LIMIT 1');
  const groupReadCountStmt = db.prepare(
    'SELECT COUNT(*) FROM group_message_reads WHERE message_id=? AND user_id!=?',
  );
  const groupReplyCountStmt = db.prepare(
    'SELECT COUNT(*) FROM group_messages WHERE reply_to_id=?',
  );
  const groupReactionsStmt = db.prepare(
    `SELECT emoji, COUNT(*) AS count, MAX(CASE WHEN user_id=? THEN 1 ELSE 0 END) AS reacted
     FROM group_message_reactions WHERE message_id=?
     GROUP BY emoji ORDER BY count DESC, MIN(created_at) ASC`,
  );
  function readReactions(messageId: string, viewerId: string): MessageReactionSummary[] {
    return (
      groupReactionsStmt.all(viewerId, messageId) as Array<{
        emoji: string;
        count: number;
        reacted: number;
      }>
    ).map((r) => ({ emoji: r.emoji, count: Number(r.count), reacted: r.reacted === 1 }));
  }
  function metadata(m: GroupMessageRow, viewerId?: string): GroupMessageMeta {
    const others = Number(groupReadCountStmt.pluck().get(m.id, m.sender_id) ?? 0);
    const replyCount = Number(groupReplyCountStmt.pluck().get(m.id) ?? 0);
    return {
      id: m.id,
      groupId: m.group_id,
      senderId: m.sender_id,
      senderDeviceId: m.sender_device_id,
      sessionId: m.session_id,
      replyToId: m.reply_to_id,
      replyCount,
      createdAt: m.created_at,
      editedAt: m.edited_at,
      editCount: m.edit_count,
      expiresAt: m.expires_at,
      burn: ctx.rowToBurn(m),
      retention: ctx.rowToRetention(m),
      status: m.status,
      revealedAt: m.revealed_at,
      destroyedAt: m.destroyed_at,
      recalledAt: m.recalled_at,
      hasAttachments: !m.destroyed_at && !m.recalled_at && Boolean(attachment.get(m.id)),
      readCount: 1 + others,
      reactions: viewerId ? readReactions(m.id, viewerId) : [],
    };
  }
  const read = db.prepare('SELECT * FROM group_messages WHERE group_id=? AND id=?');
  app.post<GroupRoute>(messages, async (req, reply) => {
    const { user, deviceId, groupId } = device(req);
    const muteAll = db.prepare('SELECT mute_all FROM groups WHERE id=?').pluck().get(groupId) as
      | number
      | undefined;
    if (muteAll === 1 && user.role !== 'admin') {
      const r = memberRole(groupId, user.id);
      if (r !== 'owner' && r !== 'admin') {
        throw new AppError(403, 'FORBIDDEN', '群聊已开启全员禁言，仅群主和管理员可发言');
      }
    }
    if (user.role !== 'admin') {
      const mutedUntil = db
        .prepare('SELECT muted_until FROM group_members WHERE group_id=? AND user_id=?')
        .pluck()
        .get(groupId, user.id) as string | null | undefined;
      if (mutedUntil && Date.parse(mutedUntil) > nowMs()) {
        throw new AppError(403, 'FORBIDDEN', '你已被禁言，暂无法在此群发言');
      }
    }
    const body = parseBody(createGroupMessageRequestSchema, req.body);
    checkSender(deviceId, body.senderDeviceId);
    const id = messageIdForSend('group', user.id, deviceId, groupId, body.clientMessageId);
    const existing = read.get(groupId, id) as GroupMessageRow | undefined;
    if (existing && existing.sender_id === user.id && existing.sender_device_id === deviceId) {
      if (existing.status === 'destroyed' || existing.status === 'recalled' || ctx.isMessageExpired(existing, nowMs())) {
        throw new AppError(409, 'MESSAGE_GONE', '消息已过期、销毁或撤回');
      }
      reply.code(201);
      return { message: metadata(existing, user.id) };
    }
    const { retention, burn } = body;
    const replyToId = body.replyToId ?? null;
    if (replyToId) {
      const target = read.get(groupId, replyToId) as GroupMessageRow | undefined;
      if (!target) throw invalid('被引用的消息不存在');
    }
    const now = nowMs();
    const requestedExpiry =
      retention.mode === 'duration'
        ? now + retention.seconds * 1000
        : retention.mode === 'at'
          ? Date.parse(retention.at)
          : null;
    if (requestedExpiry !== null && (!Number.isFinite(requestedExpiry) || requestedExpiry <= now))
      throw invalid('指定过期时间必须晚于当前时间');
    const groupAutoClearDays = db
      .prepare('SELECT auto_clear_days FROM groups WHERE id=?')
      .pluck()
      .get(groupId) as number | null | undefined;
    const groupExpiry =
      groupAutoClearDays != null ? now + groupAutoClearDays * 86_400_000 : null;
    const expiry =
      requestedExpiry !== null && groupExpiry !== null
        ? Math.min(requestedExpiry, groupExpiry)
        : (requestedExpiry ?? groupExpiry);
    db.transaction(() => {
      db.prepare(
        `INSERT INTO group_messages(id,group_id,sender_id,sender_device_id,session_id,ciphertext,reply_to_id,created_at,expires_at,
        retention_mode,retention_seconds,retention_at,burn_mode,burn_seconds) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        groupId,
        user.id,
        deviceId,
        body.sessionId,
        body.ciphertext,
        replyToId,
        iso(now),
        expiry === null ? null : iso(expiry),
        retention.mode,
        retention.mode === 'duration' ? retention.seconds : null,
        retention.mode === 'at' ? retention.at : null,
        burn.mode,
        burn.mode === 'seconds' ? burn.seconds : null,
      );
      if (burn.mode !== 'off') {
        db.prepare(
          `INSERT INTO group_message_views(message_id,user_id)
           SELECT ?,user_id FROM group_members WHERE group_id=?`,
        ).run(id, groupId);
      }
      for (const aid of new Set(body.attachmentIds)) {
        ctx.bindAttachment(null, id, aid, user.id, now);
        db.prepare(
          'INSERT INTO group_message_attachments(group_message_id,attachment_id) VALUES (?,?)',
        ).run(id, aid);
      }
    })();
    const message = metadata(read.get(groupId, id) as GroupMessageRow, user.id);
    const allMembers = members(groupId);
    notify(allMembers, 'group.message.new', { ...message, silent: !!body.silent });
    if (!body.silent) {
      push.notifyUsers(
        allMembers.filter((uid) => uid !== user.id),
        'group:' + groupId,
        {
          title: 'Seplex',
          body: '群聊收到一条新的加密消息',
          url: `/#/chat?room=${encodeURIComponent('group:' + groupId)}`,
          tag: 'group:' + groupId,
        },
      );
    }
    reply.code(201);
    return { message };
  });
  app.get<GroupRoute>(messages, async (req) => {
    const { groupId, user } = device(req);
    sweepExpired();
    const { limit, before } = parseBody(historyQuerySchema, req.query);
    const rows = db
      .prepare(
        `SELECT m.*,v.revealed_at AS viewed,v.destroyed_at AS destroyed
         FROM group_messages m LEFT JOIN group_message_views v ON v.message_id=m.id AND v.user_id=?
         WHERE m.group_id=? AND m.created_at<? AND (m.burn_mode='off' OR v.user_id IS NOT NULL)
         ORDER BY m.created_at DESC,m.rowid DESC LIMIT ?`,
      )
      .all(
        user.id,
        groupId,
        before ? iso(Date.parse(before)) : '9999-12-31T23:59:59.999Z',
        limit,
      ) as (GroupMessageRow & { viewed: string | null; destroyed: string | null })[];
    return {
      messages: rows.map((m) => {
        m.revealed_at = m.viewed;
        m.destroyed_at = m.destroyed ?? m.destroyed_at;
        if (m.status === 'active') {
          if (m.destroyed) m.status = 'destroyed';
          else if (m.viewed) m.status = 'viewed';
        }
        return {
          ...metadata(m, user.id),
          ciphertext: m.status === 'active' && m.burn_mode === 'off' ? m.ciphertext : null,
        };
      }),
    };
  });
  app.post<GroupRoute>(groupPath + '/read', async (req) => {
    const user = member(req);
    const { messageIds } = parseBody(markReadRequestSchema, req.body);
    const uniqueIds = [...new Set(messageIds)];
    const groupId = req.params.id;
    const nowIso = iso(nowMs());
    const selectMsg = db.prepare(
      `SELECT id,sender_id FROM group_messages
       WHERE id=? AND group_id=? AND sender_id!=? AND burn_mode='off' AND status IN ('active','viewed')`,
    );
    const insertRead = db.prepare(
      'INSERT OR IGNORE INTO group_message_reads(message_id,user_id,read_at) VALUES (?,?,?)',
    );
    const updatedItems: Array<{ id: string; messageId: string; readCount: number }> = [];
    db.transaction(() => {
      for (const mid of uniqueIds) {
        const row = selectMsg.get(mid, groupId, user.id) as
          | { id: string; sender_id: string }
          | undefined;
        if (!row) continue;
        const res = insertRead.run(row.id, user.id, nowIso);
        if (res.changes > 0) {
          const others = Number(groupReadCountStmt.pluck().get(row.id, row.sender_id) ?? 0);
          updatedItems.push({ id: row.id, messageId: row.id, readCount: 1 + others });
        }
      }
      db.prepare('UPDATE room_preferences SET manual_unread=0 WHERE user_id=? AND room_key=?').run(
        user.id,
        'group:' + groupId,
      );
    })();
    if (updatedItems.length > 0) {
      notify(members(groupId), 'group.message.read', {
        groupId,
        readerId: user.id,
        items: updatedItems,
      });
    }
    return { items: updatedItems };
  });
  function ids(groupId: string, id: string) {
    return { groupId, id, messageId: id };
  }
  const view = db.prepare(
    'SELECT revealed_at,destroyed_at FROM group_message_views WHERE message_id=? AND user_id=?',
  );
  for (const action of ['prepare', 'reveal']) {
    app.post<MessageRoute>(item + '/' + action, async (req) => {
      const { groupId, user } = device(req);
      sweepExpired();
      const m = read.get(groupId, req.params.messageId) as GroupMessageRow | undefined;
      if (!m?.ciphertext || m.status !== 'active') throw gone();
      const burn = ctx.rowToBurn(m);
      if (burn.mode === 'off') throw invalid('非阅后即焚消息无需 reveal');
      const state = view.get(m.id, user.id) as
        Pick<GroupMessageRow, 'revealed_at' | 'destroyed_at'> | undefined;
      if (!state || state.destroyed_at) throw gone();
      const revealedAt = state.revealed_at ?? (action === 'reveal' ? iso(nowMs()) : null);
      const destroyAt =
        revealedAt && burn.mode === 'seconds'
          ? iso(Date.parse(revealedAt) + burn.seconds * 1000)
          : null;
      if (revealedAt && !state.revealed_at) {
        db.prepare(
          'UPDATE group_message_views SET revealed_at=? WHERE message_id=? AND user_id=?',
        ).run(revealedAt, m.id, user.id);
        hub.sendToUser(user.id, 'group.message.revealed', {
          ...ids(groupId, m.id),
          revealedAt,
          destroyAt,
        });
        if (user.id !== m.sender_id) {
          const readRes = db
            .prepare(
              'INSERT OR IGNORE INTO group_message_reads(message_id,user_id,read_at) VALUES (?,?,?)',
            )
            .run(m.id, user.id, revealedAt);
          if (readRes.changes > 0) {
            const others = Number(groupReadCountStmt.pluck().get(m.id, m.sender_id) ?? 0);
            notify(members(groupId), 'group.message.read', {
              groupId,
              readerId: user.id,
              items: [{ id: m.id, messageId: m.id, readCount: 1 + others }],
            });
          }
        }
      }
      return { ciphertext: m.ciphertext, sessionId: m.session_id, revealedAt, burn, destroyAt };
    });
  }
  function clearMessage(req: FastifyRequest<MessageRoute>, status: 'destroyed' | 'recalled') {
    const user = status === 'destroyed' ? device(req).user : member(req);
    sweepExpired();
    const { id: groupId, messageId } = req.params;
    const m = read.get(groupId, messageId) as GroupMessageRow | undefined;
    if (!m) throw missing();
    if (status === 'recalled' && m.sender_id !== user.id)
      throw new AppError(403, 'FORBIDDEN', '仅发送者可撤回消息');
    if (status === 'destroyed' && m.burn_mode === 'off') throw invalid('非阅后即焚消息不可销毁');
    if (m.status === status) return;
    if (m.status !== 'active') throw gone();
    const time = iso(nowMs());
    const data = ids(groupId, messageId);
    if (status === 'destroyed') {
      if (!view.get(messageId, user.id)) throw gone();
      if (destroyView(messageId, user.id, time))
        hub.sendToUser(user.id, 'group.message.destroyed', { ...data, destroyedAt: time });
    } else {
      db.transaction(() => purge(messageId, status, time))();
      notify(members(groupId), 'group.message.recalled', { ...data, recalledAt: time });
    }
  }
  app.post<MessageRoute>(item + '/destroy', async (req, reply) => {
    clearMessage(req, 'destroyed');
    return reply.code(204).send();
  });
  app.delete<MessageRoute>(item, async (req, reply) => {
    clearMessage(req, 'recalled');
    return reply.code(204).send();
  });

  app.patch<MessageRoute>(item, async (req) => {
    const { user, deviceId, groupId } = device(req);
    sweepExpired();
    const body = parseBody(editGroupMessageRequestSchema, req.body);
    checkSender(deviceId, body.senderDeviceId);
    const m = read.get(groupId, req.params.messageId) as GroupMessageRow | undefined;
    if (!m) throw missing();
    if (m.sender_id !== user.id) throw new AppError(403, 'FORBIDDEN', '仅发送者可编辑消息');
    if (m.burn_mode !== 'off') throw invalid('阅后即焚消息不支持编辑');
    if (m.status !== 'active' || !m.ciphertext) throw gone();
    const nowIso = iso(nowMs());
    const nextCount = m.edit_count + 1;
    db.transaction(() => {
      db.prepare(
        `INSERT INTO group_message_edits(id,message_id,version,sender_device_id,session_id,ciphertext,edited_at)
         VALUES (?,?,?,?,?,?,?)`,
      ).run(randomUUID(), m.id, nextCount, m.sender_device_id, m.session_id, m.ciphertext, nowIso);
      db.prepare(
        `UPDATE group_messages SET sender_device_id=?,session_id=?,ciphertext=?,edited_at=?,edit_count=? WHERE id=?`,
      ).run(deviceId, body.sessionId, body.ciphertext, nowIso, nextCount, m.id);
    })();
    const updatedRow = read.get(groupId, m.id) as GroupMessageRow;
    notify(members(groupId), 'group.message.edited', {
      groupId,
      id: m.id,
      messageId: m.id,
      senderDeviceId: deviceId,
      sessionId: body.sessionId,
      editedAt: nowIso,
      editCount: nextCount,
    });
    return { message: metadata(updatedRow, user.id) };
  });

  app.get<MessageRoute>(item + '/edits', async (req) => {
    const user = member(req);
    if (user.role !== 'admin') throw new AppError(403, 'FORBIDDEN', '仅管理员可查看编辑历史');
    const m = read.get(req.params.id, req.params.messageId) as GroupMessageRow | undefined;
    if (!m) throw missing();
    const edits = db
      .prepare(
        `SELECT id,version,sender_device_id AS senderDeviceId,session_id AS sessionId,ciphertext,edited_at AS editedAt
         FROM group_message_edits WHERE message_id=? ORDER BY version ASC`,
      )
      .all(m.id) as GroupMessageEditItem[];
    return { edits };
  });

  app.post<MessageRoute>(item + '/reactions', async (req) => {
    const user = member(req);
    sweepExpired();
    const { emoji } = parseBody(toggleReactionRequestSchema, req.body);
    const { id: groupId, messageId } = req.params;
    const m = read.get(groupId, messageId) as GroupMessageRow | undefined;
    if (!m) throw missing();
    if (m.status === 'recalled' || m.status === 'destroyed') throw gone();
    const exists = db
      .prepare('SELECT 1 FROM group_message_reactions WHERE message_id=? AND user_id=? AND emoji=?')
      .get(messageId, user.id, emoji);
    let active = false;
    if (exists) {
      db.prepare(
        'DELETE FROM group_message_reactions WHERE message_id=? AND user_id=? AND emoji=?',
      ).run(messageId, user.id, emoji);
    } else {
      db.prepare(
        'INSERT INTO group_message_reactions(message_id,user_id,emoji,created_at) VALUES (?,?,?,?)',
      ).run(messageId, user.id, emoji, iso(nowMs()));
      active = true;
    }
    notify(members(groupId), 'group.message.reaction', {
      groupId,
      id: messageId,
      messageId,
      userId: user.id,
      emoji,
      active,
    });
    return { reactions: readReactions(messageId, user.id), active };
  });

  const listGroupPins = (groupId: string): PinnedMessageInfo[] =>
    db
      .prepare(
        `SELECT message_id AS messageId, pinned_by AS pinnedBy, pinned_at AS pinnedAt
         FROM pinned_messages WHERE room_key=? ORDER BY pinned_at DESC`,
      )
      .all('group:' + groupId) as PinnedMessageInfo[];

  app.get<GroupRoute>(groupPath + '/pins', async (req) => {
    member(req);
    return { pins: listGroupPins(req.params.id) };
  });

  app.post<MessageRoute>(item + '/pin', async (req) => {
    const user = member(req);
    const { id: groupId, messageId } = req.params;
    const m = read.get(groupId, messageId) as GroupMessageRow | undefined;
    if (!m) throw missing();
    if (m.status === 'recalled' || m.status === 'destroyed') throw gone();
    const rk = 'group:' + groupId;
    const pinnedAt = iso(nowMs());
    db.prepare(
      'INSERT OR REPLACE INTO pinned_messages(room_key,message_id,pinned_by,pinned_at) VALUES (?,?,?,?)',
    ).run(rk, messageId, user.id, pinnedAt);
    notify(members(groupId), 'pin.updated', {
      roomKey: rk,
      messageId,
      pinned: true,
      pinnedBy: user.id,
      pinnedAt,
    });
    recordEvent(groupId, user.id, 'message_pinned', { messageId }, pinnedAt);
    return { pins: listGroupPins(groupId) };
  });

  app.delete<MessageRoute>(item + '/pin', async (req) => {
    const user = member(req);
    const { id: groupId, messageId } = req.params;
    const rk = 'group:' + groupId;
    const removedPin = db
      .prepare('DELETE FROM pinned_messages WHERE room_key=? AND message_id=?')
      .run(rk, messageId);
    notify(members(groupId), 'pin.updated', {
      roomKey: rk,
      messageId,
      pinned: false,
      pinnedBy: user.id,
      pinnedAt: null,
    });
    if (removedPin.changes > 0) {
      recordEvent(groupId, user.id, 'message_unpinned', { messageId });
    }
    return { pins: listGroupPins(groupId) };
  });

  app.get<GroupRoute>(groupPath + '/events', async (req) => {
    member(req);
    const rows = db
      .prepare(
        `SELECT id, group_id AS groupId, actor_id AS actorId, event_type AS eventType, detail_json AS detailJson, created_at AS createdAt
         FROM group_events WHERE group_id=? ORDER BY created_at DESC LIMIT 100`,
      )
      .all(req.params.id) as Array<{
      id: string;
      groupId: string;
      actorId: string;
      eventType: GroupSystemEventType;
      detailJson: string;
      createdAt: string;
    }>;
    const events: GroupSystemEvent[] = rows.reverse().map((r) => {
      let detailObj: Record<string, unknown> = {};
      try {
        detailObj = JSON.parse(r.detailJson) as Record<string, unknown>;
      } catch {
        detailObj = {};
      }
      return {
        id: r.id,
        groupId: r.groupId,
        actorId: r.actorId,
        eventType: r.eventType,
        detail: detailObj,
        createdAt: r.createdAt,
      };
    });
    return { events };
  });

  app.get<MessageRoute>(item + '/readers', async (req) => {
    member(req);
    const m = read.get(req.params.id, req.params.messageId) as GroupMessageRow | undefined;
    if (!m) throw missing();
    const readers = db
      .prepare(
        `SELECT u.id AS userId, u.username, u.display_name AS displayName, u.avatar_id AS avatarId, r.read_at AS readAt
         FROM group_message_reads r JOIN users u ON u.id = r.user_id
         WHERE r.message_id = ? ORDER BY r.read_at ASC`,
      )
      .all(m.id) as MessageReaderInfo[];
    return { readers };
  });

  app.get<MessageRoute>(item + '/reactions', async (req) => {
    member(req);
    const m = read.get(req.params.id, req.params.messageId) as GroupMessageRow | undefined;
    if (!m) throw missing();
    const rows = db
      .prepare(
        `SELECT r.emoji, u.id AS userId, u.username, u.display_name AS displayName, u.avatar_id AS avatarId
         FROM group_message_reactions r JOIN users u ON u.id = r.user_id
         WHERE r.message_id = ? ORDER BY r.created_at ASC`,
      )
      .all(m.id) as Array<{ emoji: string } & ReactionDetailUser>;
    const byEmoji = new Map<string, ReactionDetailUser[]>();
    for (const r of rows) {
      const list = byEmoji.get(r.emoji) ?? [];
      list.push({
        userId: r.userId,
        username: r.username,
        displayName: r.displayName ?? null,
        avatarId: r.avatarId ?? null,
      });
      byEmoji.set(r.emoji, list);
    }
    const reactions: ReactionDetailItem[] = [...byEmoji.entries()].map(([emoji, users]) => ({
      emoji,
      users,
    }));
    return { reactions };
  });

  // 清扫只读取计时信息，避免将大批群密文加载到内存。
  const retention = db.prepare(
    `SELECT id,group_id FROM group_messages WHERE status='active' AND expires_at<=?`,
  );
  const candidates = db.prepare(
    `SELECT m.id,m.group_id,m.expires_at,m.burn_mode,m.burn_seconds,v.revealed_at,v.user_id
     FROM group_message_views v JOIN group_messages m ON m.id=v.message_id
     WHERE v.destroyed_at IS NULL AND v.revealed_at<=? AND m.status='active'`,
  );
  function sweepGroups(now: number): number {
    const time = iso(now);
    const expired = retention.all(time) as { id: string; group_id: string }[];
    for (const row of expired) {
      db.transaction(() => purge(row.id, 'destroyed', time))();
      notify(members(row.group_id), 'group.message.expired', ids(row.group_id, row.id));
    }
    const rows = candidates.all(
      iso(now - Math.min(ctx.viewOnceFallbackMs, config.burnGraceSeconds * 1000)),
    ) as (ExpiryRow & { id: string; group_id: string; user_id: string })[];
    let count = expired.length;
    for (const row of rows) {
      if (!ctx.isMessageExpired(row, now)) continue;
      if (!destroyView(row.id, row.user_id, time)) continue;
      hub.sendToUser(row.user_id, 'group.message.expired', ids(row.group_id, row.id));
      count++;
    }
    return count;
  }
  return { sweep: sweepGroups, clearGroupHistory };
}
