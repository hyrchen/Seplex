import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'min-h-20 w-full rounded-lg border border-input bg-card p-3 text-base transition-colors placeholder:text-muted-foreground/80 focus-visible:border-primary focus-visible:outline-none',
        className,
      )}
      {...props}
    />
  );
}
