import { databases } from "./databases";
import { tell } from "./story";

for (const [kind, story] of Object.entries(databases)) tell(kind, story);
