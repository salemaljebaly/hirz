import type { Remote } from "./git";

export { bring, lookAt, type Outline, type Remote } from "./git";

export type RepositoryThere = {
  /** Stays the same when somebody gives it another name. */
  id: string;
  /** Such as acme/shop. */
  name: string;
  /** For people. */
  url: string;
};
/** What a service that keeps repositories does for whoever reads them. */
export type Repositories = {
  list(): Promise<RepositoryThere[]>;
  /** By the name that people use. */
  named(name: string): Promise<RepositoryThere>;
  /** By the id, wherever it is now. */
  again(id: string): Promise<RepositoryThere>;
  /** How git gets in. */
  remote(repository: RepositoryThere): Remote;
  /** Lets this address be called after every push, and answers with what the service calls that. */
  tell(repository: RepositoryThere, address: string): Promise<string>;
  untell(repository: RepositoryThere, hook: string): Promise<unknown>;
};
/** Where people see one line of a file as it was in one commit. */
export const lineAt = (
  kind: string,
  url: string,
  { commit, path, line }: { commit: string; path: string; line: number },
) => {
  const file = path.split("/").map(encodeURIComponent).join("/");
  if (kind === "gitlab") return `${url}/-/blob/${commit}/${file}#L${line}`;
  if (kind === "bitbucket") return `${url}/src/${commit}/${file}#lines-${line}`;
  return `${url}/blob/${commit}/${file}#L${line}`;
};
