import { EventEnvelope } from '../models/events';

export class MemoryQueue {
  private items: EventEnvelope[] = [];

  public async enqueue(item: EventEnvelope): Promise<void> {
    this.items.push(item);
  }

  public async enqueueBatch(batch: EventEnvelope[]): Promise<void> {
    this.items.push(...batch);
  }

  public async dequeue(count: number): Promise<EventEnvelope[]> {
    return this.items.splice(0, count);
  }

  /** Remove the given events (matched by idempotency key) and keep everything else in order. */
  public async remove(events: EventEnvelope[]): Promise<void> {
    const keys = new Set(events.map(event => event.idempotency_key));
    this.items = this.items.filter(item => !keys.has(item.idempotency_key));
  }

  public async peek(count: number): Promise<EventEnvelope[]> {
    return this.items.slice(0, count);
  }

  public async clear(): Promise<void> {
    this.items = [];
  }

  public get length(): number {
    return this.items.length;
  }
}
