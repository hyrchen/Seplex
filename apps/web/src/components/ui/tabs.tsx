import { Tabs as Primitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
export const Tabs = Primitive.Root,
  TabsContent = Primitive.Content;
export function TabsList({ className, ...props }: ComponentProps<typeof Primitive.List>) {
  return <Primitive.List className={cn('flex rounded-lg bg-muted p-1', className)} {...props} />;
}
export function TabsTrigger({ className, ...props }: ComponentProps<typeof Primitive.Trigger>) {
  return (
    <Primitive.Trigger
      className={cn(
        'min-h-11 min-w-11 flex-1 rounded-md px-3 text-sm hover:text-primary data-[state=active]:bg-card data-[state=active]:shadow-xs',
        className,
      )}
      {...props}
    />
  );
}
