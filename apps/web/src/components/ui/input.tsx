import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      className={cn(
        'w-full min-w-0 h-12 rounded-lg border border-input bg-card px-3 text-base placeholder:text-muted-foreground focus-visible:border-primary',
        className,
      )}
      {...props}
    />
  );
}
