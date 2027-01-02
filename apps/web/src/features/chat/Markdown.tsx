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

function Spoiler({ children, inverse }: { children: ReactNode; inverse: boolean }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <span
      role="button"
      tabIndex={0}
      data-spoiler
      aria-expanded={revealed}
      title={revealed ? '点击隐藏剧透内容' : '点击显示隐藏文字'}
      onClick={(e) => {
        e.stopPropagation();
        setRevealed((v) => !v);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          setRevealed((v) => !v);
        }
      }}
      className={cn(
        'inline cursor-pointer rounded-md px-1 py-0.5 transition-all duration-200',
        revealed
          ? inverse
            ? 'bg-white/14'
            : 'bg-muted/80'
          : inverse
            ? 'bg-white/30 text-transparent blur-[4px] select-none hover:bg-white/38'
            : 'bg-foreground/22 text-transparent blur-[4px] select-none hover:bg-foreground/28',
      )}
    >
      {children}
    </span>
  );
}

function highlightPlain(text: string, query: string, keyPrefix: string): ReactNode {
  const q = query.trim();
  if (!q || !text) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(re);
  if (parts.length <= 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={`${keyPrefix}-m-${idx}`}
        className="rounded bg-amber-300/85 px-0.5 text-foreground dark:bg-amber-400/50 dark:text-white"
      >
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

// 行内 token：行内代码 | Markdown 链接 | ||剧透|| | **加粗** | __加粗__ | ~~删除线~~ | *斜体* | 裸 URL | @提及
const INLINE_TOKEN_SOURCE =
  '(`[^`\\n]+`)|(\\[([^\\]\\n]+)\\]\\((https?:\\/\\/[^\\s)]+)\\))|(\\|\\|((?:(?!\\|\\|)[^\\n])+?)\\|\\|)|(\\*\\*((?:(?!\\*\\*)[^\\n])+?)\\*\\*)|(__((?:(?!__)[^\\n])+?)__)|(~~((?:(?!~~)[^\\n])+?)~~)|(\\*([^*\\n]+)\\*)|(https?:\\/\\/[^\\s<>()[\\]{}"\'`]+)|((?:^|[\\s([（【])(@[a-zA-Z0-9_\\u4e00-\\u9fa5.-]{1,32}))';

function renderInline(
  text: string,
  inverse: boolean,
  keyPrefix: string,
  highlight = '',
  depth = 0,
): ReactNode[] {
  if (depth > 4) return [highlightPlain(text, highlight, keyPrefix)];
  const out: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  // 每次递归调用必须使用独立的 RegExp 实例，避免共享 lastIndex 导致死循环。
  const token = new RegExp(INLINE_TOKEN_SOURCE, 'g');

  while ((match = token.exec(text)) !== null) {
    if (match.index > last) {
      out.push(highlightPlain(text.slice(last, match.index), highlight, `${keyPrefix}-t-${idx}`));
    }
    const k = `${keyPrefix}-${idx++}`;
    const [
      full,
      code,
      ,
      linkLabel,
      linkHref,
      ,
      spoilerText,
      ,
      boldStar,
      ,
      boldUnder,
      ,
      strike,
      ,
      italic,
      bareUrl,
      mentionFull,
      mentionTag,
    ] = match;

    if (code) {
      out.push(
        <code
          key={k}
          className={cn(
            'rounded-md px-1.5 py-0.5 font-mono text-[0.87em]',
            inverse ? 'bg-white/16 text-white' : 'bg-muted text-foreground',
          )}
        >
          {highlightPlain(code.slice(1, -1), highlight, k)}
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
          {highlightPlain(linkLabel, highlight, k)}
        </a>,
      );
    } else if (spoilerText) {
      out.push(
        <Spoiler key={k} inverse={inverse}>
          {renderInline(spoilerText, inverse, k, highlight, depth + 1)}
        </Spoiler>,
      );
    } else if (boldStar || boldUnder) {
      out.push(
        <strong key={k} className="font-semibold">
          {renderInline(boldStar ?? boldUnder ?? '', inverse, k, highlight, depth + 1)}
        </strong>,
      );
    } else if (strike) {
      out.push(
        <del key={k} className="opacity-75">
          {renderInline(strike, inverse, k, highlight, depth + 1)}
        </del>,
      );
    } else if (italic) {
      out.push(
        <em key={k} className="italic">
          {renderInline(italic, inverse, k, highlight, depth + 1)}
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
              {highlightPlain(clean, highlight, k)}
            </a>
            {trail}
          </span>,
        );
      } else {
        out.push(highlightPlain(full, highlight, k));
      }
    } else if (mentionFull && mentionTag) {
      const lead = mentionFull.slice(0, mentionFull.length - mentionTag.length);
      out.push(
        <span key={k}>
          {lead}
          <span
            data-mention
            className={cn(
              'rounded px-1 py-0.5 font-medium',
              inverse ? 'bg-white/18 text-white' : 'bg-primary/12 text-primary',
            )}
          >
            {highlightPlain(mentionTag, highlight, k)}
          </span>
        </span>,
      );
    } else {
      out.push(highlightPlain(full, highlight, k));
    }
    last = match.index + full.length;
  }

  if (last < text.length) out.push(highlightPlain(text.slice(last), highlight, `${keyPrefix}-end`));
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

/**
 * 判断文本是否适合将时间/已读角标紧贴在末行右侧（仿 Telegram 短消息紧凑排版）。
 */
export function canInlineMeta(text: string): boolean {
  const blocks = parseMarkdownBlocks(text);
  return blocks.length === 1 && blocks[0]?.type === 'paragraph';
}

export function Markdown({
  text,
  inverse = false,
  inlineTail,
  highlight = '',
}: {
  text: string;
  inverse?: boolean;
  inlineTail?: ReactNode;
  highlight?: string;
}) {
  const blocks = parseMarkdownBlocks(text);
  const attachTail = !!inlineTail && blocks.length === 1 && blocks[0]?.type === 'paragraph';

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
                {renderInline(block.text, inverse, key, highlight)}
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
                  <p key={li}>{renderInline(line, inverse, `${key}-q-${li}`, highlight)}</p>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={key} className="space-y-0.5 pl-4">
                {block.items.map((item, li) => (
                  <li
                    key={li}
                    className={cn(
                      item.checked === undefined
                        ? 'list-disc'
                        : '-ml-4 flex list-none items-start gap-1.5',
                    )}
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
                      {renderInline(item.text, inverse, `${key}-ul-${li}`, highlight)}
                    </span>
                  </li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={key} className="list-decimal space-y-0.5 pl-5">
                {block.items.map((item, li) => (
                  <li key={li}>{renderInline(item, inverse, `${key}-ol-${li}`, highlight)}</li>
                ))}
              </ol>
            );
          case 'paragraph':
            return (
              <p key={key} className="whitespace-pre-wrap">
                {block.lines.map((line, li) => (
                  <span key={li}>
                    {li > 0 && '\n'}
                    {renderInline(line, inverse, `${key}-p-${li}`, highlight)}
                  </span>
                ))}
                {attachTail && (
                  <span className="float-right mt-[3px] ml-2.5 inline-flex items-center align-bottom select-none">
                    {inlineTail}
                  </span>
                )}
              </p>
            );
        }
      })}
    </div>
  );
}
