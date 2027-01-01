import type { ComponentProps } from 'react';
import { Slot } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex min-h-10 min-w-10 items-center justify-center gap-2 rounded-xl px-3.5 text-sm font-medium transition-[background-color,color,border-color,transform,opacity] duration-150 active:scale-[0.985] disabled:pointer-events-none [&_svg]:size-[17px]',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-[var(--primary-hover)]',
        outline: 'border border-border bg-background text-foreground hover:bg-muted/80',
        ghost: 'text-foreground hover:bg-[var(--chat-hover)]',
        destructive: 'bg-destructive text-destructive-foreground hover:brightness-95',
        link: 'min-h-8 min-w-0 px-1 text-primary hover:underline active:scale-100',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);
export function Button({
  className,
  variant,
  asChild,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp data-slot="button" className={cn(buttonVariants({ variant }), className)} {...props} />
  );
}
