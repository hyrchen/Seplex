import {
  assertCond,
  bootstrapAdmin,
  createInvitedUser,
  expectErrorCode,
  expectStatus,
  randomB64,
  registerDevice,
} from './harness.mjs';

export default {
  name: '3. 设备与密钥（注册/OTPK 单次领取与补足/删除/设备上下文校验）',
  async run({ server, log }) {
    const { admin } = await bootstrapAdmin(server);
    const alice = await createInvitedUser(server, admin, 'alice_dev', 'AlicePass#12345');
    const bob = await createInvitedUser(server, admin, 'bob_dev', 'BobPass#12345');

    // 注册设备
    const aliceDev1 = await registerDevice(alice.client, 'Alice-Web', 3);
    const bobDev1 = await registerDevice(bob.client, 'Bob-Web', 3);
    log(`注册设备成功: alice=${aliceDev1.device.id}, bob=${bobDev1.device.id}`);

    // GET /api/devices 仅返回当前用户设备
    const aliceDevices = await alice.client.request({ method: 'GET', path: '/api/devices' });
    expectStatus(aliceDevices, 200, 'GET /api/devices');
    assertCond(
      aliceDevices.json.devices.length === 1 && aliceDevices.json.devices[0].id === aliceDev1.device.id,
      `设备列表不符: ${aliceDevices.text}`,
    );

    // GET /api/users 返回设备信息
    const users = await bob.client.request({ method: 'GET', path: '/api/users' });
    expectStatus(users, 200, 'GET /api/users');
    const aliceEntry = users.json.users.find((u) => u.id === alice.user.id);
    assertCond(aliceEntry && aliceEntry.devices.some((d) => d.id === aliceDev1.device.id), 'users 列表缺少 alice 设备');

    // 设备上下文：claim 必须携带合法的 x-sepril-device-id
    const claimMissing = await bob.client.request({
      method: 'POST',
      path: '/api/devices/keys/claim',
      body: { userId: alice.user.id, deviceIds: [aliceDev1.device.id] },
    });
    expectErrorCode(claimMissing, 403, 'DEVICE_MISMATCH');

    // 用自己的设备 ID 去 claim 别人的设备上下文（header 与 body 矛盾）→ 403
    const aliceFake = await bob.client.request({
      method: 'POST',
      path: '/api/devices/keys/claim',
      body: { userId: alice.user.id, deviceIds: [aliceDev1.device.id] },
      deviceId: aliceDev1.device.id,
    });
    expectErrorCode(aliceFake, 403, 'DEVICE_MISMATCH');
    log('缺少或冒用 x-sepril-device-id 的 claim 均返回 403 DEVICE_MISMATCH');

    // OTPK 领取：同一设备重复 claim，oneTimeKey 只能发一次
    const claimedKeyIds = [];
    let nullCount = 0;
    for (let i = 0; i < 4; i++) {
      const res = await bob.client.request({
        method: 'POST',
        path: '/api/devices/keys/claim',
        body: { userId: alice.user.id, deviceIds: [aliceDev1.device.id] },
        deviceId: bobDev1.device.id,
      });
      expectStatus(res, 200, `第 ${i + 1} 次 claim`);
      const dev = res.json.devices.find((d) => d.id === aliceDev1.device.id);
      assertCond(dev && dev.identityKey, `claim 响应缺少设备/identityKey: ${res.text}`);
      if (dev.oneTimeKey) {
        assertCond(
          !claimedKeyIds.includes(dev.oneTimeKey.keyId),
          `重复领取了同一个 oneTimeKey: ${dev.oneTimeKey.keyId}`,
        );
        assertCond(
          aliceDev1.oneTimeKeys.some((k) => k.keyId === dev.oneTimeKey.keyId && k.key === dev.oneTimeKey.key),
          `领取的 oneTimeKey 不在最初注册列表中: ${JSON.stringify(dev.oneTimeKey)}`,
        );
        claimedKeyIds.push(dev.oneTimeKey.keyId);
      } else {
        nullCount++;
      }
    }
    assertCond(claimedKeyIds.length === 3, `3 个 OTPK 应被领取 3 次，实际领取 ${claimedKeyIds.length} 个`);
    assertCond(nullCount >= 1, 'OTPK 池耗尽后 claim 应返回 oneTimeKey: null');
    log('OTPK 每次 claim 仅发放一次，耗尽后返回 null');

    // 补足 OTPK
    const newKeys = Array.from({ length: 2 }, (_, i) => ({
      keyId: `alice-replenish-${i}`,
      key: randomB64(32),
    }));
    const replenish = await alice.client.request({
      method: 'POST',
      path: `/api/devices/${aliceDev1.device.id}/one-time-keys`,
      body: { oneTimeKeys: newKeys },
    });
    expectStatus(replenish, 200, '补足 OTPK');
    assertCond(replenish.json.count === 2, `补足 OTPK 返回 count 不符: ${replenish.text}`);

    // 补足后应能领取到新 key
    const claimAfter = await bob.client.request({
      method: 'POST',
      path: '/api/devices/keys/claim',
      body: { userId: alice.user.id, deviceIds: [aliceDev1.device.id] },
      deviceId: bobDev1.device.id,
    });
    expectStatus(claimAfter, 200);
    const newDev = claimAfter.json.devices.find((d) => d.id === aliceDev1.device.id);
    assertCond(
      newDev?.oneTimeKey && newKeys.some((k) => k.keyId === newDev.oneTimeKey.keyId),
      `补足后的 OTPK 未被领取: ${claimAfter.text}`,
    );

    // 非自己的设备补足 OTPK → 403（不允许操作他人设备）
    const bobReplenishAlice = await bob.client.request({
      method: 'POST',
      path: `/api/devices/${aliceDev1.device.id}/one-time-keys`,
      body: { oneTimeKeys: [{ keyId: 'x', key: randomB64(32) }] },
    });
    assertCond(
      [403, 404].includes(bobReplenishAlice.status),
      `非本人设备补足 OTPK 应被拒绝（403/404），实际 ${bobReplenishAlice.status}`,
    );

    // 非本人设备删除 → 403/404
    const bobDeleteAlice = await bob.client.request({
      method: 'DELETE',
      path: `/api/devices/${aliceDev1.device.id}`,
    });
    assertCond(
      [403, 404].includes(bobDeleteAlice.status),
      `非本人设备删除应被拒绝（403/404），实际 ${bobDeleteAlice.status}`,
    );

    // 正常删除自己的设备
    const del = await alice.client.request({ method: 'DELETE', path: `/api/devices/${aliceDev1.device.id}` });
    expectStatus(del, 204, '删除设备');
    const afterDel = await andListDevices(alice.client);
    assertCond(!afterDel.some((d) => d.id === aliceDev1.device.id), '删除后设备列表仍包含该设备');

    // 删除后使用该设备 ID 作为上下文 → 403 DEVICE_MISMATCH
    const useDeleted = await alice.client.request({
      method: 'POST',
      path: '/api/devices/keys/claim',
      body: { userId: bob.user.id, deviceIds: [bobDev1.device.id] },
      deviceId: aliceDev1.device.id,
    });
    expectErrorCode(useDeleted, 403, 'DEVICE_MISMATCH');
    log('删除设备成功，已删除设备 ID 无法再作为设备上下文');
  },
};

async function andListDevices(client) {
  const res = await client.request({ method: 'GET', path: '/api/devices' });
  expectStatus(res, 200, 'GET /api/devices');
  return res.json.devices;
}
