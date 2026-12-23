/** Writes the template that the button of Azure takes from its sources. */
import { join } from "node:path";
import { bicep } from "../tests/support/bicep";

const folder = join(import.meta.dir, "../deploy/azure");
const { template, said } = await bicep(join(folder, "hirz.bicep"));
if (said) throw new Error(said);
await Bun.write(join(folder, "hirz.json"), template);
