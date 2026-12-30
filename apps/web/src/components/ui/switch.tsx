import { Switch as Primitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
export function Switch({ className, ...props }: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root
      data-slot="switch"
      className={cn('group grid size-11 items-center', className)}
      {...props}
    >
      <span className="flex rounded-full bg-input p-1 group-data-[state=checked]:bg-primary">
        <Primitive.Thumb className="size-4 rounded-full bg-card transition-transform data-[state=checked]:translate-x-5" />
      </span>
    </Primitive.Root>
  );
}
