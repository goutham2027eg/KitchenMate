import type { Response } from 'express';

class EventManager {
  private clients = new Map<string, Set<Response>>();

  subscribe(sessionId: string, res: Response): void {
    if (!this.clients.has(sessionId)) {
      this.clients.set(sessionId, new Set());
    }
    this.clients.get(sessionId)!.add(res);
  }

  unsubscribe(sessionId: string, res: Response): void {
    const set = this.clients.get(sessionId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) {
      this.clients.delete(sessionId);
    }
  }

  getClientCount(sessionId: string): number {
    return this.clients.get(sessionId)?.size ?? 0;
  }

  broadcastToSession(sessionId: string, eventName: string, data: unknown): void {
    const set = this.clients.get(sessionId);
    if (!set || set.size === 0) return;

    const payload = JSON.stringify({
      event: eventName,
      data,
      timestamp: Math.floor(Date.now() / 1000),
    });
    const frame = `event: ${eventName}\ndata: ${payload}\n\n`;

    for (const res of Array.from(set)) {
      try {
        res.write(frame);
      } catch {
        this.unsubscribe(sessionId, res);
      }
    }
  }
}

export const eventManager = new EventManager();
