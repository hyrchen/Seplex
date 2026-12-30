import { Avatar as Primitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
export function Avatar({ className, ...props }: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root
      data-slot="avatar"
      className={cn(
        'grid size-12 shrink-0 place-items-center overflow-hidden rounded-full bg-accent text-xl font-semibold text-primary',
        className,
      )}
      {...props}
    />
  );
}
export const AvatarFallback = Primitive.Fallback,
  AvatarImage = Primitive.Image;
