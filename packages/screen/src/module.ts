import file from "../screen.wasm" with { type: "file" };

/** Whom to be at the server, and how large the screen is. */
export type Given = {
  host: string;
  domain?: string | undefined;
  username: string;
  password: string;
  width: number;
  height: number;
  /** Only finds out whether the server believes the password. */
  check?: boolean;
};
/** What somebody does at the screen. Keys are places on the keyboard, as scan codes. */
export type Input =
  | { key: [code: number, down: boolean] }
  | { text: string }
  | { move: [x: number, y: number] }
  | { button: [number: number, down: boolean] }
  | { wheel: [units: number, vertical: boolean] }
  | "release";

type Doors = Record<"screen_open" | "screen_read" | "screen_secured" | "screen_input" | "screen_draw", () => bigint> & {
  memory: WebAssembly.Memory;
  screen_room(length: number): number;
  screen_changed(): number;
};
export type Part = { kind: number; data: Uint8Array };
/** What the numbers of the parts mean. */
export const parts = { send: 1, secure: 2, believed: 3, ready: 4, over: 5, failed: 6, picture: 7 } as const;

let compiled: Promise<WebAssembly.Module> | undefined;
/**
 * The part that speaks RDP, from `native/screen`. It gets the time and random
 * numbers, and nothing else: no files, no network, no names of this machine.
 */
export async function screenModule() {
  compiled ??= Bun.file(new URL(file, import.meta.url))
    .arrayBuffer()
    .then((bytes) => WebAssembly.compile(bytes));
  let doors: Doors;
  let last = "";
  const view = () => new DataView(doors.memory.buffer);
  const badFile = () => 8;
  const own: Record<string, (...args: number[]) => number> = {
    random_get(at, length) {
      const bytes = new Uint8Array(doors.memory.buffer, at, length);
      for (let i = 0; i < bytes.length; i += 65_536) crypto.getRandomValues(bytes.subarray(i, i + 65_536));
      return 0;
    },
    clock_time_get(which, _precision, at) {
      const now = which === 0 ? BigInt(Date.now()) * 1_000_000n : BigInt(Math.round(performance.now() * 1e6));
      view().setBigUint64(at!, now, true);
      return 0;
    },
    environ_sizes_get(count, size) {
      view().setUint32(count!, 0, true);
      view().setUint32(size!, 0, true);
      return 0;
    },
    environ_get: () => 0,
    /** Only a panic writes something. */
    fd_write(_file, pieces, count, written) {
      let length = 0;
      for (let i = 0; i < count!; i++) {
        const [at, size] = [0, 4].map((more) => view().getUint32(pieces! + i * 8 + more, true));
        last = (last + new TextDecoder().decode(new Uint8Array(doors.memory.buffer, at, size))).slice(-2000);
        length += size!;
      }
      view().setUint32(written!, length, true);
      return 0;
    },
    proc_exit() {
      throw new Error(last || "The module stopped.");
    },
  };
  const module = await compiled;
  const needed = WebAssembly.Module.imports(module).map(({ name }) => [name, own[name] ?? badFile]);
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: Object.fromEntries(needed) });
  doors = instance.exports as unknown as Doors;

  const call = (
    name: Exclude<keyof Doors, "memory" | "screen_room" | "screen_changed">,
    given?: Uint8Array,
  ): Part[] => {
    if (given) {
      // Making room may move the memory, so it is looked up only then.
      const at = doors.screen_room(given.length);
      new Uint8Array(doors.memory.buffer, at, given.length).set(given);
    }
    const answer = BigInt.asUintN(64, doors[name]());
    const [at, length] = [Number(answer >> 32n), Number(answer & 0xffffffffn)];
    const all = new Uint8Array(doors.memory.buffer, at, length).slice();
    const found: Part[] = [];
    for (let i = 0; i < all.length; ) {
      const size = new DataView(all.buffer).getUint32(i + 1);
      found.push({ kind: all[i]!, data: all.subarray(i + 5, i + 5 + size) });
      i += 5 + size;
    }
    return found;
  };
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  return {
    open: (given: Given) => call("screen_open", json(given)),
    read: (bytes: Uint8Array) => call("screen_read", bytes),
    secured: (certificate: Uint8Array) => call("screen_secured", certificate),
    input: (inputs: Input[]) => call("screen_input", json(inputs)),
    changed: () => doors.screen_changed() === 1,
    draw: () => call("screen_draw"),
    /** What it said before it stopped. */
    last: () => last,
  };
}
