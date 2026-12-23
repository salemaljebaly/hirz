/**
 * Asks at a fixed rate, whether answers come or not, as many independent
 * callers would. The time of an answer counts from when it should have been
 * asked, so a server that stands still for a second is not flattered.
 */
export async function steady(rate: number, seconds: number, ask: (n: number) => Promise<void>) {
  const times: number[] = [];
  const errors = new Map<string, number>();
  const running = new Set<Promise<void>>();
  const from = performance.now() + 50;
  const total = rate * seconds;
  for (let n = 0; n < total; n++) {
    const due = from + (n * 1000) / rate;
    const wait = due - performance.now();
    if (wait > 1) await Bun.sleep(wait);
    const one = ask(n)
      .then(
        () => void times.push(performance.now() - due),
        (error: Error) => void errors.set(error.message, (errors.get(error.message) ?? 0) + 1),
      )
      .finally(() => running.delete(one));
    running.add(one);
  }
  await Promise.all(running);
  times.sort((a, b) => a - b);
  const at = (part: number) => Math.round((times[Math.ceil(times.length * part) - 1] ?? Number.NaN) * 10) / 10;
  return {
    answers: times.length,
    errors: Object.fromEntries(errors),
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    longest: at(1),
  };
}
