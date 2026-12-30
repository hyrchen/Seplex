import { Dialog as Primitive } from 'radix-ui';
import { X } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
export const Dialog = Primitive.Root,
  DialogTrigger = Primitive.Trigger,
  DialogClose = Primitive.Close;
export function DialogTitle({ className, ...props }: ComponentProps<typeof Primitive.Title>) {
  return <Primitive.Title className={cn('pr-10 text-lg font-semibold', className)} {...props} />;
}
export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof Primitive.Description>) {
  return (
    <Primitive.Description
      className={cn('text-sm leading-6 text-muted-foreground', className)}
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
      <Primitive.Overlay className="fixed inset-0 z-40 bg-black/50" />
      <Primitive.Content
        data-slot="dialog-content"
        className={cn(
          'fixed z-50 left-1/2 top-1/2 w-[min(28rem,92%)] max-h-[90dvh] -translate-x-1/2 -translate-y-1/2 grid gap-4 overflow-y-auto overscroll-contain bg-card rounded-2xl p-6 shadow-xl',
          className,
        )}
        {...props}
      >
        {children}
        <Primitive.Close
          aria-label="关闭"
          className="absolute right-3 top-3 grid size-11 place-items-center rounded-lg hover:bg-muted"
        >
          <X size={19} />
        </Primitive.Close>
      </Primitive.Content>
    </Primitive.Portal>
  );
}
