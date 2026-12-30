import type Olm from '@matrix-org/olm';
import type { CreateDeviceRequest } from '@sepril/shared';
import { randomBytes } from './bytes.js';
import type { Envelope } from './types.js';

let ready: Promise<typeof Olm> | undefined;
async function load() {
  if (typeof window === 'undefined') {
    const packageName = '@matrix-org/olm';
    const lib: typeof Olm = (await import(/* @vite-ignore */ packageName)).default;
    await lib.init();
    return lib;
  }
  await new Promise<void>((ok, fail) => {
    const el = document.createElement('script');
    el.src = '/olm/olm.js';
    el.onload = () => ok();
    el.onerror = () => fail(new Error('加载 Olm 失败'));
    document.head.append(el);
  });
  const lib = (window as Window & { Olm: typeof Olm }).Olm;
  await lib.init({ locateFile: () => '/olm/olm.wasm' });
  return lib;
}
export function initOlm() {
  return (ready ??= load());
}
// REST 使用标准带填充 base64；Olm 只接受无填充的密钥。
const raw = (s: string) => s.replace(/=+$/, '');
const padded = (s: string) => s.padEnd(Math.ceil(s.length / 4) * 4, '=');
export async function derivePickleKey(deviceKey: Uint8Array) {
  if (deviceKey.length !== 32) throw new Error('设备密钥长度错误');
  const material = await crypto.subtle.importKey('raw', new Uint8Array(deviceKey), 'HKDF', false, [
    'deriveBits',
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new Uint8Array(32),
        info: new TextEncoder().encode('sepril/pickle/v1'),
      },
      material,
      256,
    ),
  );
}
export interface Snapshot {
  deviceKey: Uint8Array;
  account: string;
  sessions: [string, string[]][];
  consumed: number;
}
export class DecryptError extends Error {
  readonly code = 'DECRYPT_FAILED';
  constructor() {
    super('信封无法验证、重复或会话缺失');
  }
}
export class OlmDevice {
  private sessions = new Map<string, Olm.Session[]>();
  private consumed = 0;
  private account: Olm.Account;
  private constructor(
    private lib: typeof Olm,
    private deviceKey: Uint8Array,
    private key: Uint8Array,
  ) {
    this.account = new lib.Account();
  }
  static async open(saved?: Snapshot) {
    const deviceKey = saved ? new Uint8Array(saved.deviceKey) : randomBytes(32);
    const key = await derivePickleKey(deviceKey);
    const d = new OlmDevice(await initOlm(), deviceKey, key);
    try {
      if (!saved) d.account.create();
      else {
        d.account.unpickle(key.slice(), saved.account);
        d.consumed = saved.consumed;
        for (const [peer, pickles] of saved.sessions) {
          const group: Olm.Session[] = [];
          d.sessions.set(peer, group);
          for (const p of pickles) {
            const session = new d.lib.Session();
            group.push(session);
            session.unpickle(key.slice(), p);
          }
        }
      }
      return d;
    } catch (e) {
      d.free();
      throw e;
    }
  }
  snapshot(): Snapshot {
    return {
      deviceKey: this.deviceKey.slice(),
      account: this.account.pickle(this.key.slice()),
      consumed: this.consumed,
      sessions: Array.from(this.sessions, ([peer, list]) => [
        peer,
        list.map((s) => s.pickle(this.key.slice())),
      ]),
    };
  }
  get identityKey() {
    return padded(JSON.parse(this.account.identity_keys()).curve25519 as string);
  }
  // 仅补回已成功消费的数量，避免重复登录挤掉仍在途的私钥。失败时重发未发布批次。
  registration(name: string, count = 50): CreateDeviceRequest {
    const pending = () =>
      Object.entries<string>(JSON.parse(this.account.one_time_keys()).curve25519);
    if (!pending().length) {
      if (
        !Number.isInteger(count) ||
        count < 1 ||
        count > this.account.max_number_of_one_time_keys()
      )
        throw new RangeError('一次性密钥数量错误');
      this.account.generate_one_time_keys(count);
    }
    return {
      name,
      identityKey: this.identityKey,
      oneTimeKeys: pending().map(([keyId, key]) => ({ keyId, key: padded(key) })),
    };
  }
  get replenishCount() {
    return this.consumed;
  }
  published() {
    const count = Object.keys(JSON.parse(this.account.one_time_keys()).curve25519).length;
    this.account.mark_keys_as_published();
    this.consumed = Math.max(0, this.consumed - count);
  }
  has(peer: string) {
    return !!this.sessions.get(peer)?.length;
  }
  outbound(peer: string, oneTimeKey: string) {
    const s = new this.lib.Session();
    try {
      s.create_outbound(this.account, raw(peer), raw(oneTimeKey));
      this.sessions.set(peer, [s, ...(this.sessions.get(peer) ?? [])]);
    } catch (e) {
      s.free();
      throw e;
    }
  }
  encrypt(peer: string, text: string): Envelope {
    const s = this.sessions.get(peer)?.[0];
    if (!s) throw new Error('缺少会话');
    const { type, body } = s.encrypt(text);
    return { olmType: type, ciphertext: padded(body) };
  }
  decrypt(peer: string, env: Envelope) {
    const body = raw(env.ciphertext),
      group = this.sessions.get(peer) ?? [];
    try {
      // 同时发起时保留双方的会话；PreKey 必须与目录中的发送方身份匹配。
      for (const session of group) {
        if (env.olmType === 0 && !session.matches_inbound_from(raw(peer), body)) continue;
        try {
          return session.decrypt(env.olmType, body);
        } catch {
          if (env.olmType === 0)
            throw new DecryptError(); /* 普通信封没有会话 ID，继续尝试其他会话 */
        }
      }
      if (env.olmType !== 0) throw new DecryptError();
      const s = new this.lib.Session();
      try {
        s.create_inbound_from(this.account, raw(peer), body);
        const text = s.decrypt(0, body);
        this.account.remove_one_time_keys(s);
        this.consumed++;
        this.sessions.set(peer, [s, ...group]);
        return text;
      } catch (e) {
        s.free();
        throw e;
      }
    } catch {
      throw new DecryptError();
    }
  }
  free() {
    for (const group of this.sessions.values()) for (const s of group) s.free();
    this.sessions.clear();
    this.account.free();
    this.key.fill(0);
    this.deviceKey.fill(0);
  }
}

export async function createSas(identity: string) {
  const lib = await initOlm(),
    sas = new lib.SAS();
  let context = '';
  function info() {
    if (!context) throw new Error('尚未交换公钥');
    return context;
  }
  return {
    getPubkey: () => sas.get_pubkey(),
    free: () => sas.free(),
    calculateMac: (text: string) => sas.calculate_mac_fixed_base64(text, 'mac:' + info()),
    generateBytes: (length: number) => sas.generate_bytes(info(), length),
    confirm(pub: string, otherIdentity: string) {
      if (context || raw(pub) === sas.get_pubkey()) throw new Error('无效 SAS 交换');
      sas.set_their_key(raw(pub));
      context =
        'sepril/sas/v1:' +
        JSON.stringify(
          [
            [identity, sas.get_pubkey()],
            [otherIdentity, raw(pub)],
          ].sort(),
        );
      const view = new DataView(sas.generate_bytes(context, 12).buffer);
      return Array.from({ length: 6 }, (_, i) =>
        String(view.getUint16(i * 2)).padStart(5, '0'),
      ).join(' ');
    },
  };
}
