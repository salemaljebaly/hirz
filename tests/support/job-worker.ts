/** A worker of its own, so a test can kill it. Says on standard output when it holds a job. */

import { Client } from "pg";
import { Jobs } from "../../apps/api/src/core/jobs";
import { makeLog } from "../../apps/api/src/core/log";

const [url, hang] = process.argv.slice(2) as [string, string];
const jobs = new Jobs(url, makeLog("error"), { worker: true, watchSeconds: 1 });
await jobs.start();
const db = new Client({ connectionString: url });
await db.connect();
await jobs.boss.work("mail.send", { pollingIntervalSeconds: 0.5 }, async ([job]) => {
  await db.query("insert into runs (job, pid) values ($1, $2)", [job!.id, process.pid]);
  console.log("holding");
  if (hang === "hang") await new Promise(() => {});
});
