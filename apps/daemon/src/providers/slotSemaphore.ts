import type { SlotMetrics } from './types.js';

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

export class SlotSemaphore {
  private maxSlots: number;
  private activeSlots = 0;
  private queue: Waiter[] = [];
  private onChange?: (metrics: SlotMetrics) => void;

  constructor(maxSlots: number, onChange?: (metrics: SlotMetrics) => void) {
    this.maxSlots = Math.max(1, Math.floor(maxSlots));
    this.onChange = onChange;
  }

  getMetrics(): SlotMetrics {
    return {
      activeSlots: this.activeSlots,
      maxSlots: this.maxSlots,
      queuedRequests: this.queue.length,
    };
  }

  updateMaxSlots(nextMax: number): void {
    this.maxSlots = Math.max(1, Math.floor(nextMax));
    this.drain();
    this.emit();
  }

  private emit(): void {
    this.onChange?.(this.getMetrics());
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeSlots = Math.max(0, this.activeSlots - 1);
      this.drain();
      this.emit();
    };
  }

  private drain(): void {
    while (this.activeSlots < this.maxSlots && this.queue.length > 0) {
      const next = this.queue.shift()!;
      next.cleanup();
      this.activeSlots += 1;
      next.resolve(this.makeRelease());
    }
  }

  acquire(signal?: AbortSignal, timeoutMs = 120_000): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new Error('Aborted before acquiring model slot'));
    }
    if (this.activeSlots < this.maxSlots && this.queue.length === 0) {
      this.activeSlots += 1;
      this.emit();
      return Promise.resolve(this.makeRelease());
    }

    return new Promise<() => void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        removeWaiter();
        reject(new Error('Aborted while waiting for model slot'));
      };

      const waiter: Waiter = {
        resolve,
        reject,
        cleanup: () => {
          if (timer) clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        },
      };

      const removeWaiter = () => {
        waiter.cleanup();
        const idx = this.queue.indexOf(waiter);
        if (idx !== -1) {
          this.queue.splice(idx, 1);
          this.emit();
        }
      };

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          removeWaiter();
          reject(new Error(`Timed out waiting for local model slot after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      }

      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push(waiter);
      this.emit();
    });
  }
}
