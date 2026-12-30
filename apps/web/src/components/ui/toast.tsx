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
      <Primitive.Viewport className="pointer-events-none fixed inset-x-4 top-[calc(1rem+env(safe-area-inset-top))] z-50 mx-auto w-fit max-w-[85vw]" />
    </Primitive.Provider>
  );
}
