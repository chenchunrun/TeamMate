class ReadinessCache {
  private readonly values = new Map<string, { expiresAt: number; value: unknown }>();
  private readonly pending = new Map<string, Promise<unknown>>();

  async getOrRefresh<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const cached = this.values.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value as T;
    }
    const existing = this.pending.get(key);
    if (existing) {
      return existing as Promise<T>;
    }

    const task = loader().then((value) => {
      this.values.set(key, { value, expiresAt: Date.now() + ttlMs });
      return value;
    }).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, task);
    return task;
  }
}

export const readinessCache = new ReadinessCache();
