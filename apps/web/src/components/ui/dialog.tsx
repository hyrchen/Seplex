import { Dialog as Primitive } from 'radix-ui';
import { X } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export const Dialog = Primitive.Root,
  DialogTrigger = Primitive.Trigger,
  DialogClose = Primitive.Close;

export function DialogTitle({ className, ...props }: ComponentProps<typeof Primitive.Title>) {
  return (
    <Primitive.Title
      className={cn('pr-10 text-[17px] font-semibold tracking-[-0.015em]', className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof Primitive.Description>) {
  return (
    <Primitive.Description
      className={cn('text-sm leading-5 text-muted-foreground', className)}
      {...props}
    />
  );
}

export function DialogContent({
  className,
  children,
  ...props
}: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Overlay className="fixed inset-0 z-40 bg-black/42 backdrop-blur-[3px]" />
      <Primitive.Content
        data-slot="dialog-content"
        className={cn(
          'tg-animate-pop tg-dialog-shadow fixed top-1/2 left-1/2 z-50 grid max-h-[90dvh] w-[min(28rem,92%)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto overscroll-contain rounded-[24px] border border-border/70 bg-card p-6',
          className,
        )}
        {...props}
      >
        {children}
        <Primitive.Close
          aria-label="关闭"
          className="absolute top-3.5 right-3.5 grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X size={17} />
        </Primitive.Close>
      </Primitive.Content>
    </Primitive.Portal>
  );
}
