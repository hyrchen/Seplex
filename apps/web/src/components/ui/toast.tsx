import { Toast as Primitive } from 'radix-ui';

export function Toast({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <Primitive.Provider>
      <Primitive.Root
        open={!!message}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        className="tg-animate-in rounded-2xl bg-[#202020] px-4 py-3 text-sm font-medium text-white shadow-xl dark:border dark:border-white/10 dark:bg-[#101012]"
      >
        <Primitive.Description>{message}</Primitive.Description>
      </Primitive.Root>
      <Primitive.Viewport className="pointer-events-none fixed inset-x-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-50 mx-auto w-fit max-w-[85vw] md:inset-x-auto md:right-6 md:bottom-6 md:mx-0" />
    </Primitive.Provider>
  );
}
