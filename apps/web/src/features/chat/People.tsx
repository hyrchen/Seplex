import { useState, useEffect } from 'react';
import type { GroupDetail } from '@sepril/shared';
import { ShieldCheck, Ellipsis } from 'lucide-react';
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
      hint={props.mode === 'direct' ? '选择聊天对象' : `选择成员 · 已选 ${ids.length} 人`}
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
      <div className="max-h-[45dvh] divide-y overflow-y-auto overscroll-contain">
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
          '正在加载用户…'
        ) : !list.length ? (
          '暂无可选用户'
        ) : (
          list.map((u) =>
            props.mode === 'direct' ? (
              <Button
                key={u.id}
                className="w-full justify-start"
                variant="ghost"
                onClick={() => props.enter({ group: false, id: u.id, name: u.username })}
              >
                {u.username}
              </Button>
            ) : (
              <label className="flex min-h-12 items-center gap-3" key={u.id}>
                <input
                  className="size-5 accent-primary"
                  type="checkbox"
                  checked={ids.includes(u.id)}
                  onChange={(e) =>
                    pick(e.target.checked ? [...ids, u.id] : ids.filter((id) => id !== u.id))
                  }
                />
                {u.username}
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
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" aria-label="群聊操作" className="px-0">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => show('members')}>查看成员</DropdownMenuItem>
          {owner && (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  change(group.name);
                  show('rename');
                }}
              >
                修改群名
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => show('add')}>添加成员</DropdownMenuItem>
            </>
          )}
          <DropdownMenuItem className="text-destructive" onSelect={() => show('leave')}>
            退出群聊
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {panel === 'members' && (
        <Panel
          title={`群成员 · ${group.members.length}`}
          close={close}
          hint="选择成员核验设备安全码"
        >
          <ul className="divide-y">
            {group.members.map((m) => (
              <li key={m.userId} className="flex items-center py-2">
                <button
                  className="flex min-h-12 min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() => {
                    choose(m.userId);
                    show('verify');
                  }}
                >
                  <ShieldCheck size={18} className="text-primary" />
                  <span>
                    {m.username}
                    {m.userId === self ? '（我）' : ''}
                    <small className="block text-muted-foreground">
                      {m.role === 'owner' ? '群主' : '成员'} · {m.devices.length} 台设备
                    </small>
                  </span>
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
          {owner && <Button onClick={() => show('add')}>添加成员</Button>}
        </Panel>
      )}
      {panel === 'verify' && member && (
        <Verify hub={hub} id={target} name={member.username} close={close} />
      )}
      {owner && panel === 'rename' && (
        <Panel
          title="修改群名"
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
