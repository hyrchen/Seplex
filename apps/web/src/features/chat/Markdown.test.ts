import { createElement } from 'react';
import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown, canInlineMeta, parseMarkdownBlocks } from './Markdown';
import { extractAttachmentIds, payloadSchema } from '@/core/messaging';

it('解析标题、段落、引用、任务列表、有序列表、代码块与分割线', () => {
  const lines = ['正文包含 **加粗** 与 `inline`。', '第二行保留换行。'];
  const md = [
    '# 一级标题', lines.join('\n'), '> 引用内容\n> 第二行引用',
    '- [x] 已完成任务\n- [ ] 待办任务\n- 普通列表项', '1. 第一步\n2. 第二步',
    '```ts\nconst x = 1;\n```', '---',
  ].join('\n\n');
  expect(parseMarkdownBlocks(md)).toEqual([
    { type: 'heading', level: 1, text: '一级标题' },
    { type: 'paragraph', lines },
    { type: 'quote', lines: ['引用内容', '第二行引用'] },
    { type: 'ul', items: [
      { text: '已完成任务', checked: true }, { text: '待办任务', checked: false }, { text: '普通列表项' },
    ] },
    { type: 'ol', items: ['第一步', '第二步'] },
    { type: 'code', lang: 'ts', content: 'const x = 1;' },
    { type: 'hr' },
  ]);
});

it('安全渲染嵌套行内语法且拒绝危险协议链接', () => {
  const html = renderToStaticMarkup(createElement(Markdown, {
    inverse: true,
    text: '支持 **加粗与 `inline` 和 *斜体* 嵌套**、~~删除线~~、[安全链接](https://example.com/a)\n' +
      '以及 [危险链接](javascript:alert(1)) 与 <script>alert(1)</script>',
  }));
  for (const token of ['<strong', '<code', '<em', '<del', 'href="https://example.com/a"'])
    expect(html).toContain(token);
  expect(html).not.toContain('href="javascript:');
  expect(html).not.toContain('<script>');
});

it('剧透、提及不误伤邮箱，搜索高亮可嵌入粗体', () => {
  const html = renderToStaticMarkup(createElement(Markdown, {
    text: '提醒 @alice 查看 ||机密口令||，联系 dev@example.com',
  }));
  expect(html.match(/data-mention/g)).toHaveLength(1);
  for (const token of ['@alice', 'data-spoiler', '机密口令', 'dev@example.com']) expect(html).toContain(token);
  const marked = renderToStaticMarkup(createElement(Markdown, {
    text: '请核对 **Seplex 发布口令** 与说明', highlight: '口令',
  }));
  expect(marked).toMatch(/<mark[^>]*>口令<\/mark>/);
});

it('仅短消息可内联元信息', () => {
  expect(canInlineMeta('短消息一句')).toBe(true);
  for (const text of ['第一段\n\n第二段', '```js\n1\n```']) expect(canInlineMeta(text)).toBe(false);
});

const image = {
  attachmentId: 'att-1', aadId: 'aad-1', key: btoa('x'.repeat(32)),
  size: 512, mime: 'image/jpeg', filename: '1.jpg',
};
const video = { ...image, mime: 'video/mp4', filename: 'clip.mp4' };
const replyTo = { id: 'm1', senderId: 'u1', senderName: 'alice', preview: '原消息', type: 'text' };

it.each([
  { type: 'image', attachment: image },
  { type: 'image', attachment: image, text: '**发布图** https://example.com' },
  { type: 'video', attachment: video },
  { type: 'video', attachment: video, text: '附带说明', replyTo },
])('$type 载荷保留可选说明与引用：$text', (payload) => {
  expect(payloadSchema.parse(payload)).toEqual(payload);
});

it.each([
  { type: 'album', attachments: [
    { ...image, thumbnail: { ...image, attachmentId: 'thumb-1' } }, { ...image, attachmentId: 'att-2' },
  ], text: '合集', ids: ['att-1', 'thumb-1', 'att-2'] },
  { type: 'file', attachment: { ...image, attachmentId: 'pdf-1', mime: 'application/pdf', filename: 'report.pdf' }, ids: ['pdf-1'] },
  { type: 'voice', attachment: { ...image, attachmentId: 'v-1', mime: 'audio/webm', filename: 'voice.webm', duration: 4.5 },
    waveform: [0.1, 0.5, 0.9], ids: ['v-1'] },
])('$type 载荷校验与附件 ID 提取', ({ ids, ...payload }) => {
  expect(extractAttachmentIds(payloadSchema.parse(payload))).toEqual(ids);
});
