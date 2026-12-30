import { useState, type ReactNode } from 'react';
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
}: {
  title: string;
  hint?: string;
  close: () => void;
  children?: ReactNode;
  submit?: () => Promise<void>;
  label?: string;
  danger?: boolean;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent className="grid-cols-[minmax(0,1fr)] max-md:top-auto max-md:bottom-0 max-md:w-full max-md:translate-y-0 max-md:rounded-b-none max-md:pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className={hint ? '' : 'sr-only'}>{hint || title}</DialogDescription>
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
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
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
