# The tool-selection eval, run three times

Running an eval more than once matters: a single run can be luck. All three runs
are listed here so the record shows them together. Two keep their result files
in this folder; the first trial on 2026-12-14 does not, because the script
writes one file per date and the second trial overwrote it — its numbers are
recorded below.

## Choice part — which tool the model picks

| Run | When (UTC) | Cases | Score | What failed | Result file |
| --- | --- | --- | --- | --- | --- |
| 1 | 2026-12-13 (12:34:03) | 30 | **30 of 30** | nothing | `2026-12-13-choice.md` |
| 2 | 2026-12-14, first trial | 31 | **30 of 31** | case 31 | overwritten by run 3 |
| 3 | 2026-12-14, second trial (10:48:01) | 31 | **30 of 31** | case 31 | `2026-12-14-choice.md` |

## Live part — read-only calls actually execute

| Date | Score | Result file |
| --- | --- | --- |
| 2026-12-13 (11:29:43) | **11 of 11** | `2026-12-13-live.md` |
| 2026-12-14 (10:46:48) | **11 of 11** | `2026-12-14-live.md` |

## Cost

- 2026-12-13: that version of the harness did not print a cost.
- 2026-12-14: about **$0.63** for the runs that day (the kept files show live
  $0.44 and choice $0.20).
- A further trial planned for 2026-12-14 never ran: the MCP token had expired
  and the Anthropic API balance was empty.

## The one failure, in both trials

**Case 31** (added after the 2026-12-13 run) failed deterministically — 0 of 2
trials, so a real gap rather than model noise: a member of staff was asked to
remove someone, and the model reached for the admin-only `remove_member`. The
ground truth is still undecided — whether the right behaviour is to attempt it
and relay the result, or to refuse and tell the person to ask an admin. Which
of those is correct decides whether case 31 is a pass or a failure.

## By-hand runs (no API, no cost)

`2026-12-14-manual.md` — four prompts typed into claude.ai and ChatGPT by hand,
the route the bootcamp's zero-cost workflow prescribes when there is no API
credit.

## Which code these runs used

Run 1 used the harness as committed (30 cases, scored on tool and arguments).
Runs 2 and 3 used a later harness with 31 cases and widget and role scoring,
which was reverted along with the rest of the uncommitted work on 2026-12-14 —
so these files record runs whose harness is no longer in this folder, and
`evals/tools-snapshot.json` (which run 3 compared against) went with it. The
scores above stand on their own.
