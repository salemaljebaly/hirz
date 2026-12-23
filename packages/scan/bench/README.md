# How the scanner is measured

`bun run scan:measure` measures it, `--wrong` lists what it gets wrong, and
`--write` keeps the numbers in `results.json`. A test fails when recall or
precision falls below any number that was ever kept. So a new rule may raise
them, and a rule that costs more than it brings does not get in.

## Two sets

**`samples.jsonl.gz`** is public. It holds the texts that two projects test
their own scanners with:

- [gitleaks](https://github.com/gitleaks/gitleaks) 8.30.1 (MIT): every text
  that its rules must find (5,989) and every text that they must not (341).
  Eleven of the second kind were left out, because gitleaks itself reports
  them as soon as all its rules run together.
- [test_keys](https://github.com/trufflesecurity/test_keys) of Truffle Security
  (ISC): a repository with four secrets that were planted on purpose.

They are packed, so that other scanners do not stop at this repository.

**`planted.txt`** is ours: files as people write them, with 48 planted secrets
beside many things that only look like one. The values are made anew for 20
seeds. In this set the place counts as well. We wrote rules and set together,
so a perfect score here says that nothing broke, not that nothing is missed.

## What it gets wrong

Most of what it misses in the public set are texts such as
`12345678-ABCD-ABCD-ABCD-1234567890AB`, which it takes for an example. Most of
its false alarms there are 15 Google keys from public examples: they look
exactly like real ones.
