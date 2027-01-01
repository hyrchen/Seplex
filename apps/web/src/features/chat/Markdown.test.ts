import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown, parseMarkdownBlocks } from './Markdown';
import { payloadSchema } from '@/core/messaging';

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
      }),
    ).toMatchObject({ type: 'video', text: '附带说明' });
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
});
