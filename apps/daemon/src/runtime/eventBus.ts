import { EventEmitter } from 'node:events';
import type { SseEvent } from '@command-center/shared';

export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  emitEvent(event: SseEvent): void {
    this.emitter.emit('event', event);
  }

  subscribe(handler: (event: SseEvent) => void): () => void {
    this.emitter.on('event', handler);
    return () => {
      this.emitter.off('event', handler);
    };
  }
}
