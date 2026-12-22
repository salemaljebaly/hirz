import { expect, test } from "bun:test";
import { problemsOf } from "./commit";

test("only one conventional line passes", () => {
  expect(problemsOf("feat(api): add folders\n")).toEqual([]);
  expect(problemsOf("fix!: refuse empty names\n# a comment of git")).toEqual([]);
  for (const bad of [
    "Add folders",
    "feat: ",
    `feat: ${"x".repeat(130)}`,
    "feat: x\n\nbody",
    "feat: x\n\nCo-Authored-By: A <a@b.c>",
    `feat: like ${"Info"}${"sical"}`,
  ]) {
    expect({ bad, refused: problemsOf(bad).length > 0 }).toEqual({ bad, refused: true });
  }
});
