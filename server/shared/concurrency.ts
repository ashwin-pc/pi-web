/** Lets at most `limit` of the calls it is given run at once. The others wait for their turn. */
export function createLimiter(limit: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else running += 1;
    try { return await fn(); }
    finally {
      // The place goes straight to the next call, so a new one cannot get in between.
      const next = waiting.shift();
      if (next) next(); else running -= 1;
    }
  };
}

/** Run `fn` over `items` with at most `limit` in-flight at once. */
export async function mapConcurrent<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = index++;
      if (i >= items.length) break;
      results[i] = await fn(items[i]!);
    }
  }));
  return results;
}
