import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown, canInlineMeta, parseMarkdownBlocks } from './Markdown';
import { extractAttachmentIds, payloadSchema } from '@/core/messaging';

describe('Markdown 块级解析与图文载荷', () => {
  it('解析标题、代码块、引用、列表、任务清单、分割线与普通段落', () => {
    const md = [
      '# 一级标题',
      '',
      '正文包含 **加粗** 与 `inline`。',
      '第二行保留换行。',
      '',
      '> 引用内容',
      '> 第二行引用',
      '',
      '- [x] 已完成任务',
      '- [ ] 待办任务',
      '- 普通列表项',
      '',
      '1. 第一步',
      '2. 第二步',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '---',
    ].join('\n');

    expect(parseMarkdownBlocks(md)).toEqual([
      { type: 'heading', level: 1, text: '一级标题' },
      { type: 'paragraph', lines: ['正文包含 **加粗** 与 `inline`。', '第二行保留换行。'] },
      { type: 'quote', lines: ['引用内容', '第二行引用'] },
      {
        type: 'ul',
        items: [
          { text: '已完成任务', checked: true },
          { text: '待办任务', checked: false },
          { text: '普通列表项' },
        ],
      },
      { type: 'ol', items: ['第一步', '第二步'] },
      { type: 'code', lang: 'ts', content: 'const x = 1;' },
      { type: 'hr' },
    ]);
  });

  it('图文与视频消息均兼容附带或不带 Markdown 说明文字', () => {
    const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    const attachment = {
      attachmentId: 'att-1',
      aadId: 'aad-1',
      key,
      size: 1024,
      mime: 'image/png',
      filename: 'demo.png',
    };
    expect(payloadSchema.parse({ type: 'image', attachment })).toEqual({
      type: 'image',
      attachment,
    });
    expect(
      payloadSchema.parse({ type: 'image', attachment, text: '**发布图** https://example.com' }),
    ).toEqual({
      type: 'image',
      attachment,
      text: '**发布图** https://example.com',
    });
    expect(
      payloadSchema.parse({
        type: 'video',
        attachment: { ...attachment, mime: 'video/mp4', filename: 'clip.mp4' },
        text: '附带说明',
        replyTo: {
          id: 'm1',
          senderId: 'u1',
          senderName: 'alice',
          preview: '原消息',
          type: 'text',
        },
      }),
    ).toMatchObject({ type: 'video', text: '附带说明', replyTo: { id: 'm1', senderName: 'alice' } });
  });

  it('安全渲染嵌套行内语法且拒绝危险协议链接', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        inverse: true,
        text: [
          '支持 **加粗与 `inline` 和 *斜体* 嵌套**、~~删除线~~、[安全链接](https://example.com/a)',
          '以及 [危险链接](javascript:alert(1)) 与 <script>alert(1)</script>',
        ].join('\n'),
      }),
    );
    expect(html).toContain('<strong');
    expect(html).toContain('<code');
    expect(html).toContain('<em');
    expect(html).toContain('<del');
    expect(html).toContain('href="https://example.com/a"');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('<script>');
  });

  it('支持 ||剧透隐藏||、@提及高亮（不误伤邮箱）以及短文本内联元信息判断', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: '提醒 @alice 查看 ||机密口令||，联系 dev@example.com',
      }),
    );
    expect(html).toContain('data-mention');
    expect(html).toContain('@alice');
    expect(html).toContain('data-spoiler');
    expect(html).toContain('机密口令');
    expect(html).toContain('dev@example.com');
    expect(html.match(/data-mention/g)?.length).toBe(1);

    expect(canInlineMeta('短消息一句')).toBe(true);
    expect(canInlineMeta('第一段\n\n第二段')).toBe(false);
    expect(canInlineMeta('```js\n1\n```')).toBe(false);

    const marked = renderToStaticMarkup(
      createElement(Markdown, {
        text: '请核对 **Seplex 发布口令** 与说明',
        highlight: '口令',
      }),
    );
    expect(marked).toContain('<mark');
    expect(marked).toContain('>口令</mark>');
  });

  it('支持 album、file、voice 载荷校验与附件 ID 提取', () => {
    const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
    const a1 = {
      attachmentId: 'att-1',
      aadId: 'aad-1',
      key,
      size: 512,
      mime: 'image/jpeg',
      filename: '1.jpg',
      thumbnail: {
        attachmentId: 'thumb-1',
        aadId: 'taad-1',
        key,
        size: 128,
        mime: 'image/jpeg',
        filename: 't1.jpg',
      },
    };
    const a2 = { ...a1, attachmentId: 'att-2', thumbnail: undefined };
    const album = payloadSchema.parse({ type: 'album', attachments: [a1, a2], text: '合集' });
    expect(extractAttachmentIds(album)).toEqual(['att-1', 'thumb-1', 'att-2']);

    const file = payloadSchema.parse({
      type: 'file',
      attachment: { attachmentId: 'pdf-1', aadId: 'aad-p', key, size: 4096, mime: 'application/pdf', filename: 'report.pdf' },
    });
    expect(extractAttachmentIds(file)).toEqual(['pdf-1']);

    const voice = payloadSchema.parse({
      type: 'voice',
      attachment: { attachmentId: 'v-1', aadId: 'aad-v', key, size: 2048, mime: 'audio/webm', filename: 'voice.webm', duration: 4.5 },
      waveform: [0.1, 0.5, 0.9],
    });
    expect(extractAttachmentIds(voice)).toEqual(['v-1']);
  });
});
