import { useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { explain } from '@/lib/account';

export function Panel({
  title,
  hint,
  close,
  children,
  submit,
  label,
  danger,
  disabled,
  drawer,
}: {
  title: string;
  hint?: string;
  close: () => void;
  children?: ReactNode;
  submit?: () => Promise<void>;
  label?: string;
  danger?: boolean;
  disabled?: boolean;
  drawer?: boolean;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent
        className={cn(
          'grid-cols-[minmax(0,1fr)] gap-4 p-5 wrap-anywhere',
          drawer
            ? 'top-0 right-0 left-auto h-dvh max-h-dvh w-[min(24rem,100%)] translate-x-0 translate-y-0 content-start rounded-none border-y-0 border-r-0 border-l pb-[calc(1rem+env(safe-area-inset-bottom))]'
            : 'max-md:top-auto max-md:bottom-0 max-md:w-full max-md:translate-y-0 max-md:rounded-b-none max-md:pb-[calc(1.25rem+env(safe-area-inset-bottom))]',
        )}
        onOpenAutoFocus={() => {
          if (document.activeElement instanceof HTMLElement)
            opener.current = document.activeElement;
        }}
        onCloseAutoFocus={(event) => {
          if (!opener.current?.isConnected) return;
          event.preventDefault();
          opener.current.focus({ preventScroll: true });
        }}
      >
        <header className="border-b border-border/70 pr-10 pb-3">
          <DialogTitle className="text-[17px]">{title}</DialogTitle>
          <DialogDescription className={hint ? 'mt-1 leading-5' : 'sr-only'}>
            {hint || title}
          </DialogDescription>
        </header>
        {submit ? (
          <form
            className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy || disabled) return;
              setBusy(true);
              setError('');
              try {
                await submit();
                close();
              } catch (e) {
                setError(explain(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {children}
            {error && (
              <p
                role="alert"
                className="rounded-xl bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {error}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2.5 border-t border-border/70 pt-3.5">
              <Button type="button" variant="outline" disabled={busy} onClick={close}>
                取消
              </Button>
              <Button variant={danger ? 'destructive' : 'default'} disabled={busy || disabled}>
                {busy ? '处理中…' : (label ?? '确认')}
              </Button>
            </div>
          </form>
        ) : (
          children
        )}
      </DialogContent>
    </Dialog>
  );
}
