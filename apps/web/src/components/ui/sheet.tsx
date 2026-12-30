import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { DialogContent } from './dialog';
export {
  Dialog as Sheet,
  DialogTrigger as SheetTrigger,
  DialogTitle as SheetTitle,
  DialogDescription as SheetDescription,
  DialogClose as SheetClose,
} from './dialog';
// 宽屏保留居中对话框，窄屏贴底。
export function SheetContent({ className, ...props }: ComponentProps<typeof DialogContent>) {
  return (
    <DialogContent
      className={cn(
        'max-md:top-auto max-md:bottom-0 max-md:w-full max-md:translate-y-0 max-md:rounded-b-none max-md:pb-[calc(1.5rem+env(safe-area-inset-bottom))] max-md:pl-[calc(1.5rem+env(safe-area-inset-left))] max-md:pr-[calc(1.5rem+env(safe-area-inset-right))]',
        className,
      )}
      {...props}
    />
  );
}
