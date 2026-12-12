# Smoke eval

It answers one narrow question per case: did every change in behaviour that maintainers agreed to in a public
issue reach the code? Five cases from scrapy, pytest and vite. Two are `not built`, three are `built`.

The labels come from a single AI-agent pass. No human has checked them independently. The case files hold the labels
and nothing about how sure that pass was.

```sh
node eval/score.ts                                   # the synthetic example runs
node eval/score.ts run.json                          # one run
node eval/score.ts baseline.json candidate.json      # compare, and list cases that got worse
```

The tests run the scorer on recorded files only. Nothing here calls a model.

**No results are claimed.** The files in `runs/` are hand-written (`"synthetic": true`). They test the scorer.
They say nothing about any agent.

## Scoring

A case is correct only when both hold:

- the answer's `Verdict:` equals the case's verdict;
- for every agreed point, some `Evidence:` line cites one of that point's file paths.

An answer the scorer cannot parse is wrong. So is a missing one. The label and the path must be on the same line.
The verdict may carry `*`, backticks or a trailing parenthetical. Two different verdicts make it unparsable.
An absolute evidence path is matched on the part after `/code/`.

This is a smoke test, so know what it does not check. It ignores line numbers, `Point`, `Comment` and `In code`.
When several points live in one file, citing that file once covers all of them.

## Cases

A case holds an id, the issue URL, the code commit, the verdict, and for each agreed point its `inCode` label,
comment link and file paths. It holds no issue or comment text.

## Recording a real run

1. Make an empty folder outside this repository.
2. Check out the case's repository at `codeCommit` into `code/`, without history.
3. Save the issue, its comments and the linked pull request text to `item.md`.
4. Start a fresh agent in that folder with no network access. Give it the prompt in `baseline-rules.md`.
   For a candidate run, add only the thing under test.
5. Save the final replies, unedited, in one file per run. Each cited file should be a repository-relative path
   on the `Evidence:` line. The `synthetic` field is required:

   ```json
   { "synthetic": false, "answers": [{ "caseId": "vite-13355", "answer": "- Verdict: ..." }] }
   ```

Note the model, date and setup beside the file. Compare two runs only if they used the same saved `item.md` files.

## Before any public claim

Nothing from this eval may be quoted publicly until a person has labelled the cases and items closed after the
tested model's training cutoff are added (D27). Five cases is too few for a rate anyway.
