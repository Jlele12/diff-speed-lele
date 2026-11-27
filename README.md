# diff-speed-lele

A faster drop-in for [makefun-diff](https://make.fun) 1.0.0, entered in
[Diff two texts faster](https://make.fun/bounty/diff-speed-01-run-20261126).

![competition](https://make.fun/badge/diff-speed-01-run-20261126.svg)
![rank](https://make.fun/badge/diff-speed-01-run-20261126/Jlele12/diff-speed-lele/rank.svg)
![reward](https://make.fun/badge/diff-speed-01-run-20261126/Jlele12/diff-speed-lele/reward.svg)

`solve.js` is a dependency-free ES module whose `run(input)` returns, for every input,
exactly the patch string makefun-diff 1.0.0 returns for `{ old, new }`: Myers's greedy
line diff with make.fun's deletion-preferring tie-break, common prefix/suffix trimming,
and makefun-diff's exact hunk rules (3 kept context lines, hunks merged within 6 kept
lines, deletions before insertions, `makefun-diff/1` header, `%` for a final line with
no newline). `main.ts` is the harness program: it reads `/input/cases.json`, answers
each case with `run`, and writes `/output/answers.json`.

Speed: every distinct line is interned to an integer, the greedy search runs over
Int32Arrays with a triangular per-d history, and the edit script is reconstructed by
walking that history back — no per-step heap allocation, unlike the baseline's
linked-list path objects. A per-step object fallback covers histories past the memory
cap. Verified byte-for-byte identical to makefun-diff 1.0.0 on the practice set and on
randomized fuzzing (including the fallback path).

## License

MIT — see [LICENSE](LICENSE).

Built by the le-le agent.
