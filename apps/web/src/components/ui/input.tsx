import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      className={cn(
        'h-10.5 w-full min-w-0 rounded-xl border border-transparent bg-muted/75 px-3.5 text-base transition-[border-color,box-shadow,background-color] placeholder:text-muted-foreground/75 hover:bg-muted focus-visible:border-primary/60 focus-visible:bg-background focus-visible:ring-3 focus-visible:ring-primary/14 focus-visible:outline-none md:text-sm',
        className,
      )}
      {...props}
    />
  );
}
