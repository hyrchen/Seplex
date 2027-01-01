import { useState, useEffect } from 'react';
import type { GroupDetail } from '@sepril/shared';
import { ShieldCheck, Ellipsis, Pencil, UserPlus, LogOut, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { api } from '@/lib/device';
import { explain } from '@/lib/account';
import { add, createGroup, remove, rename } from './groups';
import type { Hub, Room, Person } from './model';
import { Panel } from './Panel';
import { Verify } from './Verify';

function Avatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary"
    >
      {Array.from(name)[0]?.toUpperCase()}
    </span>
  );
}

type Picker = { self: string; close: () => void } & (
  | { mode: 'create' | 'direct'; enter: (room: Room) => void }
  | { mode: 'add'; group: GroupDetail; updated: () => void }
);
export function People(props: Picker) {
  const [users, set] = useState<Person[]>(),
    [ids, pick] = useState<string[]>([]),
    [name, change] = useState(''),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    api
      .users()
      .then((r) => {
        if (live) set(r.users);
      })
      .catch((e) => {
        if (live) fail(explain(e));
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  const list = users?.filter(
    (u) =>
      u.id !== props.self &&
      (props.mode !== 'add' || !props.group.members.some((m) => m.userId === u.id)),
  );
  const title = { create: '创建群聊', direct: '发起私聊', add: '添加成员' }[props.mode];
  return (
    <Panel
      title={title}
      label={title}
      close={props.close}
      hint={props.mode === 'direct' ? '选择聊天对象' : `选择成员，已选 ${ids.length} 人`}
      disabled={props.mode === 'create' ? !name.trim() : !ids.length}
      submit={
        props.mode === 'direct'
          ? undefined
          : async () => {
              if (props.mode === 'add') {
                await add(props.group.id, ids);
                props.updated();
              } else if (props.mode === 'create')
                props.enter({ ...(await createGroup(name.trim(), ids)), group: true });
            }
      }
    >
      {props.mode === 'create' && (
        <Input
          placeholder="群名（1–64 字）"
          aria-label="群名"
          value={name}
          onChange={(e) => change(e.target.value)}
          maxLength={64}
          required
        />
      )}
      <div className="max-h-[45dvh] min-w-0 divide-y overflow-y-auto overscroll-contain text-sm">
        {error ? (
          <p role="alert">
            {error}
            <Button
              type="button"
              variant="link"
              onClick={() => {
                fail('');
                retry((n) => n + 1);
              }}
            >
              重试
            </Button>
          </p>
        ) : !list ? (
          <p role="status" className="py-6 text-center text-sm text-muted-foreground">
            正在加载用户…
          </p>
        ) : !list.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">暂无可选用户</p>
        ) : (
          list.map((u) =>
            props.mode === 'direct' ? (
              <Button
                key={u.id}
                className="min-h-12 w-full justify-start gap-3 px-2"
                variant="ghost"
                onClick={() => props.enter({ group: false, id: u.id, name: u.username })}
              >
                <Avatar name={u.username} />
                <span className="min-w-0 truncate" title={u.username}>
                  {u.username}
                </span>
              </Button>
            ) : (
              <label
                className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-muted has-checked:bg-primary/5"
                key={u.id}
              >
                <input
                  className="order-last ml-auto size-4 shrink-0 accent-primary"
                  type="checkbox"
                  checked={ids.includes(u.id)}
                  onChange={(e) =>
                    pick(e.target.checked ? [...ids, u.id] : ids.filter((id) => id !== u.id))
                  }
                />
                <Avatar name={u.username} />
                <span className="min-w-0 truncate" title={u.username}>
                  {u.username}
                </span>
              </label>
            ),
          )
        )}
      </div>
    </Panel>
  );
}
export function Management({
  group,
  hub,
  self,
  back,
  updated,
}: {
  group: GroupDetail;
  hub: Hub;
  self: string;
  back: () => void;
  updated: () => void;
}) {
  const [panel, show] = useState<'members' | 'rename' | 'add' | 'remove' | 'leave' | 'verify'>(),
    [name, change] = useState(''),
    [target, choose] = useState('');
  const owner = group.ownerId === self,
    member = group.members.find((m) => m.userId === target),
    close = () => show(undefined);
  function editName() {
    change(group.name);
    show('rename');
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" aria-label="群聊操作" className="px-0">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => show('members')}>
            <Users size={16} />
            查看成员
          </DropdownMenuItem>
          {owner && (
            <>
              <DropdownMenuItem onSelect={editName}>
                <Pencil size={16} />
                修改群名
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => show('add')}>
                <UserPlus size={16} />
                添加成员
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuItem className="text-destructive" onSelect={() => show('leave')}>
            <LogOut size={16} />
            退出群聊
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {panel === 'members' && (
        <Panel
          drawer
          title={group.name}
          close={close}
          hint={`${group.members.length} 名成员，点击成员核验设备`}
        >
          {owner && (
            <div className="grid grid-cols-2 gap-2">
              <Button variant="outline" onClick={editName}>
                <Pencil />
                修改群名
              </Button>
              <Button onClick={() => show('add')}>
                <UserPlus />
                添加成员
              </Button>
            </div>
          )}
          <ul className="min-w-0 divide-y text-sm">
            {group.members.map((m) => (
              <li key={m.userId} className="flex items-center gap-1 py-1">
                <button
                  className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left hover:bg-muted"
                  onClick={() => {
                    choose(m.userId);
                    show('verify');
                  }}
                >
                  <Avatar name={m.username} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium" title={m.username}>
                      {m.username}
                      {m.userId === self ? '（我）' : ''}
                    </span>
                    <small className="block text-muted-foreground">
                      {m.role === 'owner' ? '群主' : '成员'}，{m.devices.length} 台设备
                    </small>
                  </span>
                  <ShieldCheck
                    aria-hidden="true"
                    size={16}
                    className="ml-auto shrink-0 text-primary"
                  />
                  <span className="sr-only">核验设备</span>
                </button>
                {owner && m.userId !== self && (
                  <Button
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => {
                      choose(m.userId);
                      show('remove');
                    }}
                  >
                    移除
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <div className="border-t pt-3">
            <Button
              variant="ghost"
              className="w-full text-destructive"
              onClick={() => show('leave')}
            >
              <LogOut />
              退出群聊
            </Button>
          </div>
        </Panel>
      )}
      {panel === 'verify' && member && (
        <Verify hub={hub} id={target} name={member.username} close={close} />
      )}
      {owner && panel === 'rename' && (
        <Panel
          title="修改群名"
          label="保存"
          close={close}
          disabled={!name.trim()}
          submit={async () => {
            await rename(group.id, name.trim());
            updated();
          }}
        >
          <Input
            aria-label="群名"
            required
            maxLength={64}
            value={name}
            onChange={(e) => change(e.target.value)}
          />
        </Panel>
      )}
      {owner && panel === 'add' && (
        <People mode="add" group={group} self={self} updated={updated} close={close} />
      )}
      {owner && panel === 'remove' && member && (
        <Panel
          title={`移除 ${member.username}？`}
          hint="移除后将无法继续接收群消息。"
          close={close}
          danger
          label="移除"
          submit={async () => {
            await remove(group.id, target);
            updated();
          }}
        />
      )}
      {panel === 'leave' && (
        <Panel
          title="退出群聊？"
          hint="退出后将无法读取群消息。群主退出时，群主身份自动转给最早加入的剩余成员；无人留群时群聊将删除。"
          close={close}
          danger
          label="退出群聊"
          submit={async () => {
            await remove(group.id, self);
            hub.refresh();
            back();
          }}
        />
      )}
    </>
  );
}
