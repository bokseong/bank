import { useLayoutEffect } from 'react';
import { beginProgress } from '../../public/action-progress.js';

// Only bind this to foreground work. Polling and live snapshots stay interactive.
export function useActionProgress(active, label) {
  useLayoutEffect(() => {
    if (active) return beginProgress(label);
  }, [active, label]);
}
