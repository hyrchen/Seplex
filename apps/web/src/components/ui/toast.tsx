import { Toast as Primitive } from 'radix-ui';
export function Toast({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <Primitive.Provider>
      <Primitive.Root
        open={!!message}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        className="rounded-lg bg-foreground px-4 py-3 text-sm text-background shadow-lg"
      >
        <Primitive.Description>{message}</Primitive.Description>
      </Primitive.Root>
      <Primitive.Viewport className="pointer-events-none fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-50 mx-auto w-fit max-w-[85vw] md:inset-x-auto md:right-6 md:bottom-6 md:mx-0" />
    </Primitive.Provider>
  );
}
