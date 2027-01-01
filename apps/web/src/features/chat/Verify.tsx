import { useEffect, useState } from 'react';
import { createSas } from '@/core/olm';
import { api } from '@/lib/device';
import { explain } from '@/lib/account';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Hub, Person, Signal } from './model';
import { Panel } from './Panel';

export function Verify({
  hub,
  id,
  name,
  close,
}: {
  hub: Hub;
  id: string;
  name: string;
  close: () => void;
}) {
  const [person, set] = useState<Person>(),
    [identity, pick] = useState(''),
    [error, fail] = useState('');
  useEffect(() => {
    let live = true;
    api
      .users()
      .then(({ users }) => {
        if (live) set(users.find((u) => u.id === id));
      })
      .catch((e) => {
        if (live) fail(explain(e));
      });
    const changed = (e: Signal) => {
      if (e.type === 'device.key_changed' && e.data.userId === id) close();
    };
    hub.listeners.add(changed);
    return () => {
      live = false;
      hub.listeners.delete(changed);
    };
  }, [id, hub]);
  return (
    <Panel
      title={`核验设备 ${name}`}
      close={close}
      hint="请通过当面或可信语音通道逐项核对，指纹不符时停止发送敏感信息。"
    >
      <p className="rounded-lg bg-primary/5 p-3 text-xs text-muted-foreground">
        本机身份公钥
        <code className="mt-1 block select-all break-all text-sm text-primary">
          {hub.chat.identityKey}
        </code>
      </p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : !person ? (
        <p role="status" className="py-6 text-center text-sm text-muted-foreground">
          加载设备中…
        </p>
      ) : !person.devices.length ? (
        <p className="py-6 text-center text-sm text-muted-foreground">暂无活跃设备</p>
      ) : (
        person.devices.map((d) => (
          <button
            key={d.id}
            disabled={d.id === hub.chat.deviceId}
            aria-pressed={identity === d.identityKey}
            className="min-w-0 rounded-lg border px-3 py-2 text-left text-sm enabled:hover:bg-muted disabled:text-muted-foreground aria-pressed:border-primary aria-pressed:bg-primary/5"
            onClick={() => pick(d.identityKey)}
          >
            {d.name}，{d.id === hub.chat.deviceId ? '本机' : '选择核验'}
            <code className="block break-all">{d.identityKey}</code>
          </button>
        ))
      )}
      {identity && <Exchange key={identity} local={hub.chat.identityKey} remote={identity} />}
    </Panel>
  );
}
function Exchange({ local, remote }: { local: string; remote: string }) {
  const [sas, set] = useState<Awaited<ReturnType<typeof createSas>>>(),
    [pub, change] = useState(''),
    [code, result] = useState(''),
    [error, fail] = useState('');
  useEffect(() => {
    let live = true;
    const opening = createSas(local);
    opening.then(
      (s) => {
        if (live) set(s);
        else s.free();
      },
      (e) => fail(explain(e)),
    );
    return () => {
      live = false;
    };
  }, [local]);
  useEffect(() => () => sas?.free(), [sas]);
  return (
    <div className="grid min-w-0 gap-3 text-sm">
      <p>双方选择彼此的设备，通过可信渠道交换下方临时公钥。请勿关闭窗口。</p>
      <code className="select-all break-all rounded-lg bg-muted p-3">{sas?.getPubkey()}</code>
      {code ? (
        <>
          <strong
            role="status"
            className="rounded-lg bg-primary/5 p-3 text-center font-mono text-lg text-primary"
          >
            {code}
          </strong>
          <p>请与对方逐组比对六组数字，全部一致才算通过。</p>
        </>
      ) : (
        <>
          <Input
            aria-label="对方临时公钥"
            placeholder="粘贴对方临时公钥"
            value={pub}
            onChange={(e) => change(e.target.value)}
          />
          <Button
            disabled={!sas || !pub.trim()}
            onClick={() => {
              try {
                if (!/^[A-Za-z0-9+/]{43}=?$/.test(pub.trim())) throw new Error();
                result(sas!.confirm(pub.trim(), remote));
              } catch {
                fail('临时公钥无效，请关闭后重新核验');
              }
            }}
          >
            生成安全码
          </Button>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}
