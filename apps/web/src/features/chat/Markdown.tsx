import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '@/lib/utils';

type Block =
  | { type: 'code'; lang: string; content: string }
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'quote'; lines: string[] }
  | { type: 'ul'; items: Array<{ text: string; checked?: boolean }> }
  | { type: 'ol'; items: string[] }
  | { type: 'hr' }
  | { type: 'paragraph'; lines: string[] };

function isSafeUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function parseMarkdownBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    // 跳过空行
    if (!line.trim()) {
      i++;
      continue;
    }

    // 围栏代码块 ```lang
    const fence = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line.trim());
    if (fence) {
      const lang = fence[1] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test((lines[i] ?? '').trim())) {
        codeLines.push(lines[i] ?? '');
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    // 水平分割线
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 标题 # / ## / ###
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1]!.length as 1 | 2 | 3,
        text: heading[2]!.trim(),
      });
      i++;
      continue;
    }

    // 引用块 >
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', lines: quoteLines });
      continue;
    }

    // 无序列表 / 任务清单
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? '')) {
        const raw = (lines[i] ?? '').replace(/^\s*[-*+]\s+/, '');
        const task = /^\[([ xX])\]\s+(.*)$/.exec(raw);
        if (task) {
          items.push({ text: task[2] ?? '', checked: task[1]!.toLowerCase() === 'x' });
        } else {
          items.push({ text: raw });
        }
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 普通段落（连续非特殊行合并，保留单换行）
    const pLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !/^```/.test((lines[i] ?? '').trim()) &&
      !/^(#{1,3})\s+/.test(lines[i] ?? '') &&
      !/^\s*>\s?/.test(lines[i] ?? '') &&
      !/^\s*[-*+]\s+/.test(lines[i] ?? '') &&
      !/^\s*\d+\.\s+/.test(lines[i] ?? '') &&
      !/^\s*(?:---|\*\*\*|___)\s*$/.test(lines[i] ?? '')
    ) {
      pLines.push(lines[i] ?? '');
      i++;
    }
    if (pLines.length > 0) blocks.push({ type: 'paragraph', lines: pLines });
  }

  return blocks;
}

const INLINE_TOKEN_SOURCE =
  '(`[^`\\n]+`)|(\\[([^\\]\\n]+)\\]\\((https?:\\/\\/[^\\s)]+)\\))|(\\*\\*((?:(?!\\*\\*)[^\\n])+?)\\*\\*)|(__((?:(?!__)[^\\n])+?)__)|(~~((?:(?!~~)[^\\n])+?)~~)|(\\*([^*\\n]+)\\*)|(https?:\\/\\/[^\\s<>()[\\]{}"\'`]+)';

function renderInline(text: string, inverse: boolean, keyPrefix: string, depth = 0): ReactNode[] {
  if (depth > 4) return [text];
  const out: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  // 每次递归调用必须使用独立的 RegExp 实例，避免共享 lastIndex 导致死循环。
  const token = new RegExp(INLINE_TOKEN_SOURCE, 'g');

  while ((match = token.exec(text)) !== null) {
    if (match.index > last) {
      out.push(text.slice(last, match.index));
    }
    const k = `${keyPrefix}-${idx++}`;
    const [
      full,
      code,
      ,
      linkLabel,
      linkHref,
      ,
      boldStar,
      ,
      boldUnder,
      ,
      strike,
      ,
      italic,
      bareUrl,
    ] = match;

    if (code) {
      out.push(
        <code
          key={k}
          className={cn(
            'rounded-md px-1.5 py-0.5 font-mono text-[0.87em]',
            inverse
              ? 'bg-white/16 text-white'
              : 'bg-muted text-foreground',
          )}
        >
          {code.slice(1, -1)}
        </code>,
      );
    } else if (linkLabel && linkHref && isSafeUrl(linkHref)) {
      out.push(
        <a
          key={k}
          href={linkHref}
          target="_blank"
          rel="noopener noreferrer"
          className={
            inverse
              ? 'underline decoration-white/60 underline-offset-2 transition-colors hover:decoration-white'
              : 'text-primary underline decoration-primary/45 underline-offset-2 transition-colors hover:decoration-primary'
          }
        >
          {linkLabel}
        </a>,
      );
    } else if (boldStar || boldUnder) {
      out.push(
        <strong key={k} className="font-semibold">
          {renderInline(boldStar ?? boldUnder ?? '', inverse, k, depth + 1)}
        </strong>,
      );
    } else if (strike) {
      out.push(
        <del key={k} className="opacity-75">
          {renderInline(strike, inverse, k, depth + 1)}
        </del>,
      );
    } else if (italic) {
      out.push(
        <em key={k} className="italic">
          {renderInline(italic, inverse, k, depth + 1)}
        </em>,
      );
    } else if (bareUrl) {
      const clean = bareUrl.replace(/[.,;:!?。，；：！？）】》]+$/, '');
      const trail = bareUrl.slice(clean.length);
      if (isSafeUrl(clean)) {
        out.push(
          <span key={k}>
            <a
              href={clean}
              target="_blank"
              rel="noopener noreferrer"
              className={
                inverse
                  ? 'underline decoration-white/60 underline-offset-2 transition-colors hover:decoration-white'
                  : 'text-primary underline decoration-primary/45 underline-offset-2 transition-colors hover:decoration-primary'
              }
            >
              {clean}
            </a>
            {trail}
          </span>,
        );
      } else {
        out.push(full);
      }
    } else {
      out.push(full);
    }
    last = match.index + full.length;
  }

  if (last < text.length) out.push(text.slice(last));
  return out;
}

function CodeBlock({
  lang,
  content,
  inverse,
}: {
  lang: string;
  content: string;
  inverse: boolean;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // 忽略剪贴板不可用
    }
  }

  return (
    <div
      className={cn(
        'my-1.5 overflow-hidden rounded-xl border text-xs',
        inverse
          ? 'border-white/16 bg-black/22 text-white'
          : 'border-border/80 bg-surface text-foreground',
      )}
    >
      <div
        className={cn(
          'flex items-center justify-between gap-2 border-b px-3 py-1 text-[11px]',
          inverse
            ? 'border-white/12 text-white/75'
            : 'border-border/70 text-muted-foreground',
        )}
      >
        <span className="font-mono uppercase">{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => void copy()}
          className={cn(
            'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors',
            inverse ? 'hover:bg-white/15 hover:text-white' : 'hover:bg-muted hover:text-foreground',
          )}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[12.5px] leading-5">
        <code>{content}</code>
      </pre>
    </div>
  );
}

export function Markdown({ text, inverse = false }: { text: string; inverse?: boolean }) {
  const blocks = parseMarkdownBlocks(text);

  return (
    <div className="space-y-1.5 [overflow-wrap:anywhere]" dir="auto">
      {blocks.map((block, i) => {
        const key = `b-${i}`;
        switch (block.type) {
          case 'code':
            return (
              <CodeBlock key={key} lang={block.lang} content={block.content} inverse={inverse} />
            );
          case 'hr':
            return (
              <hr
                key={key}
                className={cn('my-2 border-0 border-t', inverse ? 'border-white/25' : 'border-border')}
              />
            );
          case 'heading': {
            const cls =
              block.level === 1
                ? 'text-[17px] font-semibold tracking-[-0.015em]'
                : block.level === 2
                  ? 'text-[16px] font-semibold'
                  : 'text-[15px] font-semibold';
            return (
              <div key={key} className={cls}>
                {renderInline(block.text, inverse, key)}
              </div>
            );
          }
          case 'quote':
            return (
              <blockquote
                key={key}
                className={cn(
                  'border-l-2 pl-2.5 text-[14px]',
                  inverse
                    ? 'border-white/55 text-white/90'
                    : 'border-primary/60 text-muted-foreground',
                )}
              >
                {block.lines.map((line, li) => (
                  <p key={li}>{renderInline(line, inverse, `${key}-q-${li}`)}</p>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={key} className="space-y-0.5 pl-4">
                {block.items.map((item, li) => (
                  <li
                    key={li}
                    className={cn(item.checked === undefined ? 'list-disc' : 'list-none -ml-4 flex items-start gap-1.5')}
                  >
                    {item.checked !== undefined && (
                      <span
                        aria-hidden="true"
                        className={cn(
                          'mt-1 inline-grid size-3.5 shrink-0 place-items-center rounded-[4px] border text-[10px]',
                          item.checked
                            ? inverse
                              ? 'border-white bg-white text-primary'
                              : 'border-primary bg-primary text-primary-foreground'
                            : inverse
                              ? 'border-white/60'
                              : 'border-input',
                        )}
                      >
                        {item.checked && '✓'}
                      </span>
                    )}
                    <span className={item.checked ? 'line-through opacity-75' : undefined}>
                      {renderInline(item.text, inverse, `${key}-ul-${li}`)}
                    </span>
                  </li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={key} className="list-decimal space-y-0.5 pl-5">
                {block.items.map((item, li) => (
                  <li key={li}>{renderInline(item, inverse, `${key}-ol-${li}`)}</li>
                ))}
              </ol>
            );
          case 'paragraph':
            return (
              <p key={key} className="whitespace-pre-wrap">
                {block.lines.map((line, li) => (
                  <span key={li}>
                    {li > 0 && '\n'}
                    {renderInline(line, inverse, `${key}-p-${li}`)}
                  </span>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
}
