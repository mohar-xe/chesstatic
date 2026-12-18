/** Minimal pub/sub for the global snackbar (no provider needed). */

type Listener = (message: string) => void;

const listeners = new Set<Listener>();

export function snack(message: string): void {
  for (const listener of listeners) listener(message);
}

export function subscribeToast(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
