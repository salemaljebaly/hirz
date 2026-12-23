import { expect, test } from "bun:test";
import { refusal, statementsIn } from "./rules";

const only = (...list: string[]) => ({ only: list, never: [] });
const never = (...list: string[]) => ({ only: [], never: list });

test("a list of what passes lets nothing else through, however it is written", () => {
  const rules = only("SELECT *", "SHOW *");
  const passes = (text: string) => refusal(rules, "statements", text) === undefined;
  for (const text of ["select 1", "SELECT\n*\nFROM a", " /* a note */ select 1;", "-- a note\nselect 1; show x;"])
    expect([text, passes(text)]).toEqual([text, true]);
  for (const text of [
    "drop table a",
    "select 1; drop table a",
    "select 'a\\'; drop table a; --'",
    "/*! drop table a */",
    "/*!50000 drop table a */ select 1",
    "/* /* */ drop table a */ select 1",
    "select 1 --1; drop table a",
    "with x as (delete from a returning 1) select 1",
    "selects",
    "",
    "do $$ begin drop table a; end $$",
  ])
    expect([text, passes(text)]).toEqual([text, false]);
});

test("in a shell a star is no way to a second command", () => {
  const rules = only("systemctl status *", "uptime");
  const passes = (text: string) => refusal(rules, "terminal", text) === undefined;
  expect(["systemctl status nginx", "uptime", "systemctl  status"].every(passes)).toBe(true);
  for (const more of ["; id", "&& id", "| sh", "$(id)", "`id`", "> /etc/passwd", "\nid", "${IFS}x", "\\\nid"])
    expect([more, passes(`systemctl status nginx ${more}`)]).toEqual([more, false]);
});

test("a list of what never passes finds it behind another command", () => {
  expect(refusal(never("DROP *"), "statements", "select 1; drop table a")).toContain("DROP *");
  expect(refusal(never("rm *"), "terminal", "ls && rm -rf /")).toContain("rm *");
  expect(refusal(never("DELETE *"), "requests", "DELETE /api/v1/pods/a")).toBeDefined();
  expect(refusal(never("DROP *"), "statements", "select 1")).toBeUndefined();
  expect(statementsIn("a; b;; ")).toEqual(["a", "b"]);
});
