import { DropdownMenu as Primitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
export const DropdownMenu = Primitive.Root,
  DropdownMenuTrigger = Primitive.Trigger;
export function DropdownMenuContent({
  className,
  ...props
}: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        sideOffset={4}
        collisionPadding={12}
        className={cn(
          'z-50 min-w-40 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-auto rounded-lg border bg-card p-1 shadow-lg',
          className,
        )}
        {...props}
      />
    </Primitive.Portal>
  );
}
export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof Primitive.Item>) {
  return (
    <Primitive.Item
      className={cn(
        'flex min-h-11 items-center gap-2 rounded-md px-3 text-sm cursor-pointer data-highlighted:bg-muted data-disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}
