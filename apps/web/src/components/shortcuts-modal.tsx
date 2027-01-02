import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<{ keys: string[]; desc: string }>;
}> = [
  {
    title: '全局导航与搜索',
    items: [
      { keys: ['Ctrl / ⌘', 'K'], desc: '聚焦左侧会话与本地聊天记录搜索' },
      { keys: ['Alt', '↑ / ↓'], desc: '快速切换上一个 / 下一个会话' },
      { keys: ['Ctrl / ⌘', '/'], desc: '打开或关闭快捷键速查表' },
      { keys: ['Esc'], desc: '关闭弹窗、退出搜索、取消回复/编辑/多选' },
    ],
  },
  {
    title: '消息输入与编辑',
    items: [
      { keys: ['Enter'], desc: '发送消息（可在「个人设置」切换为 Ctrl+Enter 发送）' },
      { keys: ['Shift', 'Enter'], desc: '在输入框中换行' },
      { keys: ['↑'], desc: '空输入框按上方向键，快速编辑自己上一条消息' },
      { keys: ['右键发送按钮'], desc: '弹出「静音发送」选项（不触发对方提示音与弹窗）' },
    ],
  },
  {
    title: '文字格式快捷键（选中文字也会自动弹出格式条）',
    items: [
      { keys: ['Ctrl / ⌘', 'B'], desc: '加粗（**文本**）' },
      { keys: ['Ctrl / ⌘', 'I'], desc: '斜体（*文本*）' },
      { keys: ['Ctrl / ⌘', 'E'], desc: '行内代码（`代码`）' },
      { keys: ['Ctrl / ⌘', 'Shift', 'X'], desc: '删除线（~~文本~~）' },
      { keys: ['Ctrl / ⌘', 'Shift', 'P'], desc: '隐藏剧透（||内容||）' },
      { keys: ['选中文字 + 粘贴链接'], desc: '自动转为 [文字](URL) 超链接' },
    ],
  },
  {
    title: '消息交互',
    items: [
      { keys: ['双击气泡'], desc: '快速回复该消息' },
      { keys: ['右键气泡'], desc: '打开表情回应、回复、置顶、编辑、存图等二级菜单' },
      { keys: ['← / →'], desc: '全屏预览图片/视频时在全会话画廊中切换' },
    ],
  },
];

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="快捷键速查表"
      className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="tg-animate-pop tg-dialog-shadow flex max-h-[84dvh] w-full max-w-xl flex-col overflow-hidden rounded-[22px] border border-border/75 bg-card"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/75 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <span className="grid size-8 place-items-center rounded-xl bg-primary/12 text-primary">
              <Keyboard size={17} />
            </span>
            <div>
              <h2 className="text-[15.5px] font-semibold">快捷键速查表</h2>
              <p className="text-xs text-muted-foreground">随时按 Ctrl+/（macOS 为 ⌘+/）唤起</p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            aria-label="关闭快捷键速查表"
            className="size-8 min-h-0 min-w-0 rounded-full p-0"
            onClick={onClose}
          >
            <X size={16} />
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="space-y-2">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">
                {group.title}
              </h3>
              <ul className="divide-y divide-border/60 rounded-2xl border border-border/70 bg-surface/55">
                {group.items.map((item) => (
                  <li
                    key={item.desc}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm"
                  >
                    <span className="text-[13px] text-foreground">{item.desc}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {item.keys.map((k, idx) => (
                        <kbd
                          key={`${k}-${idx}`}
                          className="rounded-md border border-border/80 bg-card px-2 py-0.5 font-mono text-[11.5px] font-medium text-foreground shadow-2xs"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
