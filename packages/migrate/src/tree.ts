import type { Leftover } from "@hirz/contracts";

export type At = { environment: string; path: string };
export type Spot = At & { name: string };
export type Reminder = { everyDays: number; note?: string };
export type Item = Spot & {
  value: string;
  comment?: string | undefined;
  tags?: string[] | undefined;
  metadata?: Record<string, string> | undefined;
  reminder?: Reminder | undefined;
};
export type Import = At & { from: At[] };
/** What another tool holds, in our words: one project with everything that goes in it. */
export type Tree = {
  project: { name: string; description: string };
  environments: { slug: string; name: string }[];
  folders: At[];
  secrets: Item[];
  imports: Import[];
  renamed: { kind: "environment" | "folder" | "secret"; from: string; to: string; where: string }[];
  /** How many secrets hold a reference that was written the way we write them. */
  references: number;
  leftovers: Leftover[];
};

export type FoundSecret = Item & {
  /** What an application gets from the other tool, when that tool says so. */
  reads?: string | undefined;
  /** Every sign in it means itself. */
  literal?: boolean | undefined;
};
/** The same as a reader found it: with the names of the other tool, and its way to write references. */
export type Found = Omit<Tree, "renamed" | "references" | "secrets"> & {
  secrets: FoundSecret[];
  /** Which secret `${text}` means there. Without this the tool has no references. */
  reference?: (text: string, from: Spot) => Spot | undefined;
};
export const empty = (name: string, description = ""): Found => ({
  project: { name, description },
  environments: [],
  folders: [],
  secrets: [],
  imports: [],
  leftovers: [],
});

export const folderKey = ({ environment, path }: At) => `${environment}:${path}`;
export const spotKey = (spot: Spot) => `${folderKey(spot)}\n${spot.name}`;
/** The way a person reads it. */
export const show = ({ environment, path, name }: Spot) => `${environment}:${path === "/" ? "" : path}/${name}`;
