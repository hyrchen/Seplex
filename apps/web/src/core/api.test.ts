import { it, expect, vi } from 'vitest';
import { ApiClient, parseWsEvent } from './api.js';
it('设备头、Cookie、路径编码、流与错误', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ messages: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'MESSAGE_GONE', message: '已删除' } }, { status: 409 }),
    )
    .mockResolvedValueOnce(new Response('data'))
    .mockResolvedValueOnce(Response.json({}));
  const api = new ApiClient('d', request);
  await api.messages('p/q', { limit: 3 });
  const [path, init] = request.mock.calls[0]!;
  expect(path).toBe('/api/conversations/p%2Fq/messages?limit=3');
  expect(init?.credentials).toBe('include');
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  const h = new Headers(init?.headers);
  expect(h.get('x-sepril-client')).toBe('web');
  expect(h.get('x-sepril-device-id')).toBe('d');
  await api.recall('m');
  expect(request).toHaveBeenCalledWith(
    '/api/messages/m',
    expect.objectContaining({ method: 'DELETE' }),
  );
  await expect(api.reveal('m')).rejects.toMatchObject({ code: 'MESSAGE_GONE', message: '已删除' });
  expect(request.mock.calls[2]?.[1]?.method).toBe('POST');
  expect(await (await api.download('a')).text()).toBe('data');
  await expect(api.me()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});
it('过滤非协议 WS 帧', () => {
  expect(parseWsEvent('{')).toBeNull();
  expect(parseWsEvent('{"type":"bad","data":{}}')).toBeNull();
  expect(
    parseWsEvent(
      '{"type":"message.expired","data":{"id":"m","messageId":"m","senderId":"s","recipientId":"r"}}',
    )?.type,
  ).toBe('message.expired');
});
