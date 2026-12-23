import { setDefaultTimeout } from "bun:test";

// Whoever makes a database, a server or a folder of files needs seconds for it on a machine that does much at once.
// How fast the server answers is measured in performance-budget.test.ts, and not here.
setDefaultTimeout(30_000);
