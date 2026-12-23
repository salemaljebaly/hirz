/** Runs beside the test on processors of its own, so that asking does not slow down what is measured. */
import { steady } from "./load";

const { url, token, rate, seconds, expected } = JSON.parse(process.argv[2]!) as {
  url: string;
  token: string;
  rate: number;
  seconds: number;
  /** How many secrets each answer has to hold. */
  expected: number;
};
const headers = { authorization: `Bearer ${token}` };
const found = await steady(rate, seconds, async () => {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${response.status}`);
  const { items } = (await response.json()) as { items: { value: string }[] };
  if (items.length !== expected || !items.every(({ value }) => value)) throw new Error("Not every secret came");
});
console.log(JSON.stringify(found));
