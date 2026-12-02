// REAL machine-readable run status, captured 2026-12-02, read-only, from the owner's loomwright-studio
// checkout. The installed Loomwright (18.2.0) has no JSON run status, so the JSON captures ran
// Loomwright main's scripts (1f17b33, #1066 + #1068) from a read-only clone outside that checkout:
//
//   cd ~/Documents/work/AI/loomwright-studio
//   bash <clone>/loomwright/scripts/automate-lanes.sh lane-status --list --json --root "$PWD"
//   bash <clone>/loomwright/scripts/automate-lanes.sh lane-status --list --all --json --root "$PWD"
//   bash <clone>/loomwright/scripts/automate-lanes.sh lane-status --json             (and --inbox --json, --resources --json)
//   bash <clone>/loomwright/scripts/status-line.sh --json --root "$PWD"
//
// No file in the checkout changed (find -newer and git status were empty after). Every studio run
// had finished, so --list (active runs only) printed []. INSTALLED_18_2_0_*: the same calls with the
// installed 18.2.0, the fallback's inputs. LW_GOLDEN_*: Loomwright main's own committed goldens
// (scripts/fixtures/lane-status-json/, status-line-json/), verbatim but for <AGE> → 42, for the
// live states no studio capture has (running and paused runs, questions, drain died).
// Scrubbed: /Users/<owner>/ became /Users/owner/. Checked for tokens (none).

export const STUDIO_LIST_ACTIVE: unknown = []

export const STUDIO_LIST_ALL = [
  {
    "parent_run_id": "automate-2026-11-20-174137",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-20-174137.md",
    "status": "done",
    "run_started_at": "2026-11-20T17:41:37Z"
  },
  {
    "parent_run_id": "automate-2026-11-14-233007",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-14-233007.md",
    "status": "done",
    "run_started_at": "2026-11-14T18:00:07Z"
  },
  {
    "parent_run_id": "automate-2026-11-14-103216",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-14-103216.md",
    "status": "done",
    "run_started_at": "2026-11-14T05:02:16Z"
  },
  {
    "parent_run_id": "automate-2026-11-13-223926",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-13-223926.md",
    "status": "done",
    "run_started_at": "2026-11-13T17:09:33Z"
  },
  {
    "parent_run_id": "automate-2026-11-12-180247",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-12-180247.md",
    "status": "done",
    "run_started_at": "2026-11-12T18:02:47Z"
  },
  {
    "parent_run_id": "automate-2026-11-12-020724",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-12-020724.md",
    "status": "done",
    "run_started_at": "2026-11-12T02:07:24Z"
  },
  {
    "parent_run_id": "automate-2026-11-10-173433",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-10-173433.md",
    "status": "done",
    "run_started_at": "2026-11-10T17:34:33Z"
  },
  {
    "parent_run_id": "automate-2026-11-09-144621",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-09-144621.md",
    "status": "done",
    "run_started_at": "2026-11-09T14:46:21Z"
  },
  {
    "parent_run_id": "automate-2026-11-02-150636",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-02-150636.md",
    "status": "done",
    "run_started_at": "2026-11-02T15:06:36Z"
  },
  {
    "parent_run_id": "automate-2026-11-01-171537",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-01-171537.md",
    "status": "done",
    "run_started_at": "2026-11-01T17:15:37Z"
  },
  {
    "parent_run_id": "automate-2026-11-01-042119",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-01-042119.md",
    "status": "done",
    "run_started_at": "2026-11-01T04:21:19Z"
  },
  {
    "parent_run_id": "automate-2026-10-30-192357",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-30-192357.md",
    "status": "done",
    "run_started_at": "2026-10-30T13:53:57Z"
  },
  {
    "parent_run_id": "automate-2026-10-30-142644",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-30-142644.md",
    "status": "done",
    "run_started_at": "2026-10-30T08:56:59Z"
  },
  {
    "parent_run_id": "automate-2026-10-29-234434",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-29-234434.md",
    "status": "done",
    "run_started_at": "2026-10-29T18:14:34Z"
  },
  {
    "parent_run_id": "automate-2026-10-28-211751",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-28-211751.md",
    "status": "done",
    "run_started_at": "2026-10-28T15:47:51Z"
  },
  {
    "parent_run_id": "automate-2026-10-28-121118",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-28-121118.md",
    "status": "done",
    "run_started_at": "2026-10-28T12:11:26Z"
  },
  {
    "parent_run_id": "automate-2026-10-27-114124",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-27-114124.md",
    "status": "done",
    "run_started_at": "2026-10-27T11:41:24Z"
  },
  {
    "parent_run_id": "automate-2026-10-27-053225",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-27-053225.md",
    "status": "done",
    "run_started_at": "2026-10-27T05:32:25Z"
  },
  {
    "parent_run_id": "automate-2026-10-24-064605",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-24-064605.md",
    "status": "done",
    "run_started_at": "2026-10-24T06:46:05Z"
  },
  {
    "parent_run_id": "automate-2026-10-22-071939",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-22-071939.md",
    "status": "done",
    "run_started_at": "2026-10-22T07:19:39Z"
  },
  {
    "parent_run_id": "automate-2026-10-22-023903",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-22-023903.md",
    "status": "done",
    "run_started_at": "2026-10-22T02:39:03Z"
  },
  {
    "parent_run_id": "automate-2026-10-21-052020",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-21-052020.md",
    "status": "done",
    "run_started_at": "2026-10-21T05:20:20Z"
  },
  {
    "parent_run_id": "automate-2026-10-20-112616",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-20-112616.md",
    "status": "done",
    "run_started_at": "2026-10-20T05:56:16Z"
  },
  {
    "parent_run_id": "automate-2026-10-19-001356",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-19-001356.md",
    "status": "done",
    "run_started_at": "2026-10-18T18:43:56Z"
  },
  {
    "parent_run_id": "automate-2026-10-18-135554",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-18-135554.md",
    "status": "done",
    "run_started_at": "2026-10-18T08:25:54Z"
  },
  {
    "parent_run_id": "automate-2026-10-17-091219",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-17-091219.md",
    "status": "done",
    "run_started_at": "2026-10-17T03:42:19Z"
  },
  {
    "parent_run_id": "automate-2026-10-16-150622",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-16-150622.md",
    "status": "done",
    "run_started_at": "2026-10-16T09:36:22Z"
  },
  {
    "parent_run_id": "automate-2026-10-15-153327",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-15-153327.md",
    "status": "done",
    "run_started_at": "2026-10-15T10:03:27Z"
  },
  {
    "parent_run_id": "automate-2026-10-14-212726",
    "run_file": "/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-10-14-212726.md",
    "status": "done",
    "run_started_at": "2026-10-14T16:26:59Z"
  }
]

/** lane-status --json, the newest lane table: the finished 2026-11-20 run, with run_status "done". */
export const STUDIO_STATUS_DOC = {
  "schema_version": 1,
  "parent_run_id": "automate-2026-11-20-174137",
  "primary": "/Users/owner/Documents/work/AI/loomwright-studio",
  "generated_at": "2026-12-02T02:32:48Z",
  "run_started_at": "2026-11-20T17:41:37Z",
  "utc_offset_s": 19800,
  "waves": [
    {
      "built_at": "2026-11-21T18:38:44Z",
      "branch": "wave/automate-2026-11-20-174137-w1",
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/303",
      "lanes": [
        "L1",
        "L2",
        "L3",
        "L4"
      ],
      "wave": 1,
      "state": "merged"
    },
    {
      "built_at": "2026-11-22T17:15:47Z",
      "branch": "wave/automate-2026-11-20-174137-w2",
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/305",
      "lanes": [
        "L5"
      ],
      "wave": 2,
      "state": "merged"
    },
    {
      "built_at": "2026-11-23T09:22:38Z",
      "branch": "wave/automate-2026-11-20-174137-w3",
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/308",
      "lanes": [
        "L6"
      ],
      "wave": 3,
      "state": "merged"
    }
  ],
  "next_wave": null,
  "machine": {
    "state": "ok",
    "load1": 10.44,
    "cpus": 12,
    "mem_pressure": "ok",
    "keep_awake": "held",
    "keep_awake_lasting": true,
    "keep_awake_holders": [
      {
        "pid": 33781,
        "process": "caffeinate",
        "assertion": "PreventUserIdleSystemSleep",
        "name": "caffeinate command-line tool",
        "kind": "caffeinate"
      },
      {
        "pid": 33781,
        "process": "caffeinate",
        "assertion": "PreventSystemSleep",
        "name": "caffeinate command-line tool",
        "kind": "caffeinate"
      },
      {
        "pid": 74254,
        "process": "Claude",
        "assertion": "NoIdleSleepAssertion",
        "name": "Electron",
        "kind": "claude-app"
      }
    ]
  },
  "memory_pressure": false,
  "keep_awake_suggestion": "caffeinate -i -w 45871",
  "lanes": [
    {
      "lane": "L1",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/L1",
      "item": ".supervisor/requirements/phase-8-25/2026-11-20-120000-25a-a-conformance-test-catches-every-loomwright-command-the-rail-denies.md",
      "run_id": "automate-2026-11-20-174137-L1",
      "state": "removed",
      "reason": "",
      "pid": "45447",
      "session_id": null,
      "last_launch_utc": "2026-11-21T12:09:47Z",
      "run_status": "done",
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/299",
      "pr_state": null,
      "branch": "feature/25a-loomwright-conformance-test",
      "last_progress": "2026-11-22T12:14:37Z sweep (dry run): sweep: summary — dry run: 0 would-remove, 2 kept (0 worktree(s), 2 branch(es) examined)",
      "last_actions": [
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11"
      ],
      "last_message": "Lane L1 is done for this wave. PR #299 passed review and is parked `ready_for_release`, and nothing was merged. - **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/299 (branch `feature/25a-loomwright-conformance-test`, head `08e1ca1b`). - **How it got there:** the Supervisor phase end",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": {
        "score": "1/4",
        "summary": "ready (1/4: validation NOT-RUN, scope-fence FAIL, gates NOT-RUN)",
        "file": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/salvage/L1-removed-20261122T123714Z-32769/supervisor/automate/automate-2026-11-20-174137-L1.merge-readiness.md"
      },
      "policy": null,
      "started_at": "2026-11-20T17:47:58Z",
      "ended_at": "2026-11-22T12:14:37Z",
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-20T17:47:58Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": "2026-11-20T17:47:58Z",
            "ended_at": "2026-11-20T17:48:10Z",
            "duration_s": 12,
            "lines": [
              "run created from backlog .supervisor/lane-backlog.md (1 item)",
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120000-25a-a-conformance-test-catches-every-loomwright-command-the-rail-denies.md"
            ]
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": "2026-11-20T17:48:10Z",
            "ended_at": "2026-11-20T18:01:37Z",
            "duration_s": 807,
            "lines": [
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120000-25a-a-conformance-test-catches-every-loomwright-command-the-rail-denies.md",
              "auto-answered LP-SAVE-NOTE: Save and exit — PASS max severity LOW, File Impact Map not high-risk",
              "session_id 46b75933-558b-401e-81e2-8c6de7c311aa (.supervisor/requirements/phase-8-25/2026-11-20-120000-25a-a-conformance-test-catches-every…",
              "launch-pad saved .supervisor/jobs/pending/2026-11-20-25a-loomwright-conformance-test.md"
            ]
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": "2026-11-20T18:01:37Z",
            "ended_at": "2026-11-21T05:20:53Z",
            "duration_s": 40756,
            "lines": [
              "launch-pad saved .supervisor/jobs/pending/2026-11-20-25a-loomwright-conformance-test.md",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/299 (Supervisor completed_with_escalation, PR #299, heal ESCA…"
            ]
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": "2026-11-21T05:20:53Z",
            "ended_at": "2026-11-21T06:12:14Z",
            "duration_s": 3081,
            "lines": [
              "Supervisor opened the PR https://github.com/vikashruhilgit/loomwright-studio/pull/299 — Phase 4.5",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/299 (Supervisor completed_with_escalation, PR #299, heal ESCA…"
            ]
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": "2026-11-21T06:12:14Z",
            "ended_at": "2026-11-21T06:26:46Z",
            "duration_s": 872,
            "lines": [
              "owned drain started — /review-pr https://github.com/vikashruhilgit/loomwright-studio/pull/299 --until-mergeable --no-auto-postmortem @ f3d2…",
              "drain round 1: 1 finding fixed in 08e1ca1b; round 2 converged clean (ci + claude-review green)",
              "drain READY (READY after 2 rounds, 1 fix, 5 dismissed below floor / already addressed)"
            ]
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": "2026-11-21T06:26:46Z",
            "ended_at": "2026-11-21T12:10:37Z",
            "duration_s": 20631,
            "lines": [
              "dismissed-drafts: 2 per-finding + 1 summary (8 listed in summary)",
              "owner decisions (dismissed): 0 fix-now, 2 follow-up, 0 drop (est. fix_now_cost ≈ 12m, n=12)",
              "dismissed: follow-up automate-2026-11-20-174137-L1--2026-11-20-120000-25a-a-conformance-test-catches-every-loomwright-command-the-rail-deni…",
              "dismissed: follow-up automate-2026-11-20-174137-L1--2026-11-20-120000-25a-a-conformance-test-catches-every-loomwright-command-the-rail-deni…"
            ]
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": "2026-11-21T12:10:37Z",
            "ended_at": "2026-11-22T12:14:37Z",
            "duration_s": 86640,
            "lines": [
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/299: closeout: checked — - [x] .supervisor/requirements/phase-8-25/2026-1…",
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/299: closeout: reconciled — ## Current .supervisor/requirements/phase-8-2…",
              "auto-finalized: queue empty after closeout",
              "trail-pr: meta-pushed loomwright-meta"
            ]
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L2",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/L2",
      "item": ".supervisor/requirements/phase-8-25/2026-11-20-120100-25b-the-rail-reads-quoted-text-as-text.md",
      "run_id": "automate-2026-11-20-174137-L2",
      "state": "removed",
      "reason": "",
      "pid": "49775",
      "session_id": null,
      "last_launch_utc": "2026-11-21T16:58:39Z",
      "run_status": "done",
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/301",
      "pr_state": null,
      "branch": "feature/rail-reads-quoted-text-as-text",
      "last_progress": "meta-push FAILED: scrub .supervisor/jobs/done/2026-11-20-rail-reads-quoted-text-as-text.md: email",
      "last_actions": [
        "AskUserQuestion",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11"
      ],
      "last_message": "Lane L2 is parked at **`ready_for_release`**, the end state for a lane in a multi-lane run. Nothing was merged, and the lane itself never merges. Merging the wave PR is your call. **PR:** [#301](https://github.com/vikashruhilgit/loomwright-studio/pull/301), branch `feature/rail-reads-quoted-text-as-",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": {
        "score": "2/4",
        "summary": "ready (2/4: validation NOT-RUN, gates NOT-RUN)",
        "file": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/salvage/L2-removed-20261122T123718Z-33662/supervisor/automate/automate-2026-11-20-174137-L2.merge-readiness.md"
      },
      "policy": null,
      "started_at": "2026-11-20T17:58:25Z",
      "ended_at": "2026-11-22T12:15:49Z",
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-20T17:58:25Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": "2026-11-20T17:58:25Z",
            "ended_at": "2026-11-20T17:58:40Z",
            "duration_s": 15,
            "lines": [
              "run created (lane L2 of automate-2026-11-20-174137)",
              "meta-entry: pulled loomwright-meta",
              "skipped AUT-QUEUE: lane backlog written by lane-create from the owner's --parallel command",
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120100-25b-the-rail-reads-quoted-text-as-text.md"
            ]
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": "2026-11-20T17:58:40Z",
            "ended_at": "2026-11-20T19:06:40Z",
            "duration_s": 4080,
            "lines": [
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120100-25b-the-rail-reads-quoted-text-as-text.md",
              "auto-answered LP-SAVE-NOTE: Save and exit — PASS max severity LOW, File Impact Map not high-risk",
              "session_id 8735739d-6f86-4d73-a226-6efd46572563 (.supervisor/requirements/phase-8-25/2026-11-20-120100-25b-the-rail-reads-quoted-text-as-te…",
              "launch-pad saved .supervisor/jobs/pending/2026-11-20-rail-reads-quoted-text-as-text.md"
            ]
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": "2026-11-20T19:06:40Z",
            "ended_at": "2026-11-21T05:34:10Z",
            "duration_s": 37650,
            "lines": [
              "launch-pad saved .supervisor/jobs/pending/2026-11-20-rail-reads-quoted-text-as-text.md",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/301 (SUPERVISOR_RESULT completed, heal PASS 0 iterations, 3 L…"
            ]
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": "2026-11-21T05:34:10Z",
            "ended_at": "2026-11-21T05:48:02Z",
            "duration_s": 832,
            "lines": [
              "Supervisor opened the PR https://github.com/vikashruhilgit/loomwright-studio/pull/301 — Phase 4.5",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/301 (SUPERVISOR_RESULT completed, heal PASS 0 iterations, 3 L…"
            ]
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": "2026-11-21T05:48:02Z",
            "ended_at": "2026-11-21T16:59:34Z",
            "duration_s": 40292,
            "lines": [
              "owned drain started — /review-pr https://github.com/vikashruhilgit/loomwright-studio/pull/301 --until-mergeable --no-auto-postmortem @ 351b…",
              "drain round 1: clean — ci + claude-review green, 0 findings",
              "drain READY (READY converged, 1 round, 0 fixes)"
            ]
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": "2026-11-21T16:59:34Z",
            "ended_at": "2026-11-21T16:59:38Z",
            "duration_s": 4,
            "lines": [
              "dismissed: follow-up automate-2026-11-20-174137-L2--2026-11-20-120100-25b-the-rail-reads-quoted-text-as-text-022116--dismissed-summary.md —…",
              "dismissed-drafts: 1 per-finding + 1 summary (2 listed in summary)",
              "dismissed: follow-up automate-2026-11-20-174137-L2--2026-11-20-120100-25b-the-rail-reads-quoted-text-as-text-022116--dismissed-2ee91b64.md …"
            ]
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": "2026-11-21T16:59:38Z",
            "ended_at": "2026-11-22T12:15:49Z",
            "duration_s": 69371,
            "lines": [
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/301: closeout: checked — - [x] .supervisor/requirements/phase-8-25/2026-1…",
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/301: closeout: reconciled — ## Current .supervisor/requirements/phase-8-2…",
              "auto-finalized: queue empty after closeout",
              "trail-pr: meta-push FAILED — scrub .supervisor/jobs/done/2026-11-20-rail-reads-quoted-text-as-text.md: email"
            ]
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L3",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/L3",
      "item": ".supervisor/requirements/phase-8-25/2026-11-20-120500-25f-the-walk-matches-how-loomwright-runs-two-tickets-and-a-merge-after-triage.md",
      "run_id": "automate-2026-11-20-174137-L3",
      "state": "removed",
      "reason": "",
      "pid": "97277",
      "session_id": null,
      "last_launch_utc": "2026-11-21T17:12:52Z",
      "run_status": "done",
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/300",
      "pr_state": null,
      "branch": "feature/25f-walk-order-probes",
      "last_progress": "2026-11-22T12:16:52Z sweep (dry run): sweep: summary — dry run: 0 would-remove, 1 kept (0 worktree(s), 1 branch(es) examined)",
      "last_actions": [
        "AskUserQuestion",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11"
      ],
      "last_message": "Lane L3 has finished its item. PR #300 is open with a clean review, and the lane is parked `ready_for_release`, so the engine won't touch it again. - **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/300 on `feature/25f-walk-order-probes`. It's still open with head `87bb084a`. - **Rev",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": {
        "score": "1/4",
        "summary": "ready (1/4: validation NOT-RUN, scope-fence FAIL, gates NOT-RUN)",
        "file": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/salvage/L3-removed-20261122T121958Z-40953/supervisor/automate/automate-2026-11-20-174137-L3.merge-readiness.md"
      },
      "policy": null,
      "started_at": "2026-11-21T04:55:31Z",
      "ended_at": "2026-11-22T12:16:52Z",
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-21T04:55:31Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": "2026-11-21T04:55:31Z",
            "ended_at": "2026-11-21T04:55:41Z",
            "duration_s": 10,
            "lines": [
              "run created (lane L3 of automate-2026-11-20-174137)",
              "skipped AUT-QUEUE: lane backlog written by lane-create from the owner's --parallel command",
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120500-25f-the-walk-matches-how-loomwright-runs-two-tickets-and-a-merge-after-triage.…"
            ]
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": "2026-11-21T04:55:41Z",
            "ended_at": "2026-11-21T05:06:26Z",
            "duration_s": 645,
            "lines": [
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120500-25f-the-walk-matches-how-loomwright-runs-two-tickets-and-a-merge-after-triage.…",
              "auto-answered LP-SAVE-NOTE: Save and exit — PASS max severity LOW, File Impact Map not high-risk",
              "session_id 2810f6c0-5da5-44eb-8660-c0a33878a579 (.supervisor/requirements/phase-8-25/2026-11-20-120500-25f-the-walk-matches-how-loomwright-…",
              "launch-pad saved .supervisor/jobs/pending/2026-11-21-25f-walk-order-probes.md"
            ]
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": "2026-11-21T05:06:26Z",
            "ended_at": "2026-11-21T05:16:49Z",
            "duration_s": 623,
            "lines": [
              "launch-pad saved .supervisor/jobs/pending/2026-11-21-25f-walk-order-probes.md",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/300 (Supervisor completed, heal PASS after 1 round, high_risk…"
            ]
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": "2026-11-21T05:16:49Z",
            "ended_at": "2026-11-21T05:59:04Z",
            "duration_s": 2535,
            "lines": [
              "Supervisor opened the PR https://github.com/vikashruhilgit/studio-sandbox/pull/31 — Phase 4.5",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/300 (Supervisor completed, heal PASS after 1 round, high_risk…"
            ]
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": "2026-11-21T05:59:04Z",
            "ended_at": "2026-11-21T16:59:42Z",
            "duration_s": 39638,
            "lines": [
              "owned drain started — /review-pr https://github.com/vikashruhilgit/loomwright-studio/pull/300 --until-mergeable --no-auto-postmortem @ unkn…",
              "drain round 1: 2 findings fixed (commit 87bb084a)",
              "drain round 2: converged, 3 findings dismissed",
              "drain READY (READY after 2 rounds, converged, checks ci + claude-review waited)"
            ]
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": "2026-11-21T16:59:42Z",
            "ended_at": "2026-11-21T17:13:36Z",
            "duration_s": 834,
            "lines": [
              "owner decisions (dismissed): 0 fix-now, 3 follow-up, 0 drop (est. fix_now_cost ≈ 12m, n=12)",
              "dismissed: follow-up automate-2026-11-20-174137-L3--2026-11-20-120500-25f-the-walk-matches-how-loomwright-runs-two-tickets-and-a-merge-afte…",
              "dismissed: follow-up automate-2026-11-20-174137-L3--2026-11-20-120500-25f-the-walk-matches-how-loomwright-runs-two-tickets-and-a-merge-afte…",
              "dismissed: follow-up automate-2026-11-20-174137-L3--2026-11-20-120500-25f-the-walk-matches-how-loomwright-runs-two-tickets-and-a-merge-afte…"
            ]
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": "2026-11-21T17:13:36Z",
            "ended_at": "2026-11-22T12:16:52Z",
            "duration_s": 68596,
            "lines": [
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/300: closeout: checked — - [x] .supervisor/requirements/phase-8-25/2026-1…",
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/300: closeout: reconciled — ## Current .supervisor/requirements/phase-8-2…",
              "auto-finalized: queue empty after closeout",
              "trail-pr: meta-pushed loomwright-meta"
            ]
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L4",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/L4",
      "item": ".supervisor/requirements/phase-8-25/2026-11-20-120600-25g-readiness-flags-a-never-entry-that-blocks-a-members-own-job.md",
      "run_id": "automate-2026-11-20-174137-L4",
      "state": "removed",
      "reason": "",
      "pid": "49216",
      "session_id": null,
      "last_launch_utc": "2026-11-21T18:28:22Z",
      "run_status": "done",
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/302",
      "pr_state": null,
      "branch": "feature/readiness-flags-never-blocking-own-job",
      "last_progress": "2026-11-22T12:17:58Z sweep (dry run): sweep: summary — dry run: 0 would-remove, 1 kept (0 worktree(s), 1 branch(es) examined)",
      "last_actions": [
        "AskUserQuestion",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11"
      ],
      "last_message": "Lane L4 is done: PR #302 passed review and is parked `ready_for_release`, waiting for the end of the wave. Nothing was merged. The PR goes into the wave PR the coordinator opens, and you merge that one. **What happened in this lane:** - **Plan:** the plan passed review on its last allowed attempt, a",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": {
        "score": "1/4",
        "summary": "ready (1/4: validation NOT-RUN, scope-fence FAIL, gates NOT-RUN)",
        "file": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/salvage/L4-removed-20261122T122003Z-43398/supervisor/automate/automate-2026-11-20-174137-L4.merge-readiness.md"
      },
      "policy": null,
      "started_at": "2026-11-21T04:55:41Z",
      "ended_at": "2026-11-22T12:17:58Z",
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-21T04:55:41Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": "2026-11-21T04:55:41Z",
            "ended_at": "2026-11-21T04:55:51Z",
            "duration_s": 10,
            "lines": [
              "run created from backlog .supervisor/lane-backlog.md (1 item)",
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120600-25g-readiness-flags-a-never-entry-that-blocks-a-members-own-job.md"
            ]
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": "2026-11-21T04:55:51Z",
            "ended_at": "2026-11-21T05:23:48Z",
            "duration_s": 1677,
            "lines": [
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120600-25g-readiness-flags-a-never-entry-that-blocks-a-members-own-job.md",
              "auto-escalated LP-SAVE-NOTE: severity",
              "session_id f42d7e82-1ed2-4ccd-9537-f1e4b40cf64f (.supervisor/requirements/phase-8-25/2026-11-20-120600-25g-readiness-flags-a-never-entry-th…",
              "launch-pad saved .supervisor/jobs/pending/2026-11-21-readiness-flags-never-blocking-own-job.md"
            ]
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": "2026-11-21T05:23:48Z",
            "ended_at": "2026-11-21T17:28:36Z",
            "duration_s": 43488,
            "lines": [
              "launch-pad saved .supervisor/jobs/pending/2026-11-21-readiness-flags-never-blocking-own-job.md",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/302 (completed_with_escalation, heal ESCALATED after 3 iterat…"
            ]
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": "2026-11-21T17:28:36Z",
            "ended_at": "2026-11-21T18:14:01Z",
            "duration_s": 2725,
            "lines": [
              "Supervisor opened the PR https://github.com/vikashruhilgit/loomwright-studio/pull/302 — Phase 4.5",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/302 (completed_with_escalation, heal ESCALATED after 3 iterat…"
            ]
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": "2026-11-21T18:14:01Z",
            "ended_at": "2026-11-21T18:27:04Z",
            "duration_s": 783,
            "lines": [
              "owned drain started — /review-pr https://github.com/vikashruhilgit/loomwright-studio/pull/302 --until-mergeable --no-auto-postmortem @ 34fe…",
              "drain round 1: 2 findings fixed in 72bbf43d (rail-reader prefix match, gh api method flags)",
              "drain round 2: converged, ci + claude-review green",
              "drain READY (READY after 2 rounds, converged, 2 fixed, 4 dismissed)"
            ]
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": "2026-11-21T18:27:04Z",
            "ended_at": "2026-11-21T18:29:13Z",
            "duration_s": 129,
            "lines": [
              "dismissed: follow-up automate-2026-11-20-174137-L4--2026-11-20-120600-25g-readiness-flags-a-never-entry-that-blocks-a-members-own-job-54af2…",
              "dismissed: follow-up automate-2026-11-20-174137-L4--2026-11-20-120600-25g-readiness-flags-a-never-entry-that-blocks-a-members-own-job-54af2…",
              "dismissed: follow-up automate-2026-11-20-174137-L4--2026-11-20-120600-25g-readiness-flags-a-never-entry-that-blocks-a-members-own-job-54af2…",
              "dismissed: follow-up automate-2026-11-20-174137-L4--2026-11-20-120600-25g-readiness-flags-a-never-entry-that-blocks-a-members-own-job-54af2…"
            ]
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": "2026-11-21T18:29:13Z",
            "ended_at": "2026-11-22T12:17:58Z",
            "duration_s": 64125,
            "lines": [
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/302: closeout: checked — - [x] .supervisor/requirements/phase-8-25/2026-1…",
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/302: closeout: reconciled — ## Current .supervisor/requirements/phase-8-2…",
              "auto-finalized: queue empty after closeout",
              "trail-pr: meta-pushed loomwright-meta"
            ]
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L5",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/L5",
      "item": ".supervisor/requirements/phase-8-25/2026-11-20-120200-25c-run-sessions-may-manage-files-and-wait-on-subagents-inside-their-checkout.md",
      "run_id": "automate-2026-11-20-174137-L5",
      "state": "removed",
      "reason": "",
      "pid": "55690",
      "session_id": null,
      "last_launch_utc": "2026-11-22T17:13:35Z",
      "run_status": "done",
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/304",
      "pr_state": null,
      "branch": "feature/25c-run-sessions-files-in-checkout",
      "last_progress": "2026-11-23T03:52:33Z sweep (dry run): sweep: summary — dry run: 0 would-remove, 1 kept (0 worktree(s), 1 branch(es) examined)",
      "last_actions": [
        "AskUserQuestion",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11"
      ],
      "last_message": "Lane L5 has finished: 25c is in PR #304, open at head `12664f1b`, and the lane is parked `ready_for_release` for the coordinator to fold into the wave PR. Required CI and the PR's automated review were green. **How it got there** - **Plan:** you approved saving the brief and the coordinator's scope ",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": {
        "score": "1/4",
        "summary": "ready (1/4: validation NOT-RUN, scope-fence FAIL, gates NOT-RUN)",
        "file": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/salvage/L5-removed-20261123T035338Z-8964/supervisor/automate/automate-2026-11-20-174137-L5.merge-readiness.md"
      },
      "policy": null,
      "started_at": "2026-11-22T12:40:42Z",
      "ended_at": "2026-11-23T03:52:33Z",
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-22T12:40:42Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": "2026-11-22T12:40:42Z",
            "ended_at": "2026-11-22T12:40:54Z",
            "duration_s": 12,
            "lines": [
              "run created (lane L5 of automate-2026-11-20-174137)",
              "meta-entry: pulled loomwright-meta",
              "skipped AUT-QUEUE: lane backlog written by lane-create from the owner's --parallel command",
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120200-25c-run-sessions-may-manage-files-and-wait-on-subagents-inside-their-checkout.…"
            ]
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": "2026-11-22T12:40:54Z",
            "ended_at": "2026-11-22T13:06:24Z",
            "duration_s": 1530,
            "lines": [
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120200-25c-run-sessions-may-manage-files-and-wait-on-subagents-inside-their-checkout.…",
              "auto-escalated LP-SAVE-NOTE: severity",
              "session_id ddeebc1a-efe5-4ceb-aa9d-820dc86126b1 (.supervisor/requirements/phase-8-25/2026-11-20-120200-25c-run-sessions-may-manage-files-an…",
              "launch-pad saved .supervisor/jobs/pending/2026-11-22-25c-run-sessions-files-in-checkout.md"
            ]
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": "2026-11-22T13:06:24Z",
            "ended_at": "2026-11-22T13:55:26Z",
            "duration_s": 2942,
            "lines": [
              "launch-pad saved .supervisor/jobs/pending/2026-11-22-25c-run-sessions-files-in-checkout.md",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/304 (supervisor completed_with_escalation, heal ESCALATED aft…"
            ]
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": "2026-11-22T13:55:26Z",
            "ended_at": "2026-11-22T14:45:12Z",
            "duration_s": 2986,
            "lines": [
              "Supervisor opened the PR https://github.com/vikashruhilgit/loomwright-studio/pull/304 — Phase 4.5",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/304 (supervisor completed_with_escalation, heal ESCALATED aft…"
            ]
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": "2026-11-22T14:45:12Z",
            "ended_at": "2026-11-22T16:07:56Z",
            "duration_s": 4964,
            "lines": [
              "owned drain started — /review-pr https://github.com/vikashruhilgit/loomwright-studio/pull/304 --until-mergeable --no-auto-postmortem @ 1266…",
              "drain round 1: ci + claude-review green, 0 validated, 3 dismissed (2 LOW below floor, 1 already addressed)",
              "drain READY (READY, converged in 1 round, 0 fixes)"
            ]
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": "2026-11-22T16:07:56Z",
            "ended_at": "2026-11-22T17:14:25Z",
            "duration_s": 3989,
            "lines": [
              "dismissed: follow-up automate-2026-11-20-174137-L5--2026-11-20-120200-25c-run-sessions-may-manage-files-and-wait-on-subagents-inside-their-…",
              "dismissed: follow-up automate-2026-11-20-174137-L5--2026-11-20-120200-25c-run-sessions-may-manage-files-and-wait-on-subagents-inside-their-…",
              "dismissed: follow-up automate-2026-11-20-174137-L5--2026-11-20-120200-25c-run-sessions-may-manage-files-and-wait-on-subagents-inside-their-…",
              "dismissed: follow-up automate-2026-11-20-174137-L5--2026-11-20-120200-25c-run-sessions-may-manage-files-and-wait-on-subagents-inside-their-…"
            ]
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": "2026-11-22T17:14:25Z",
            "ended_at": "2026-11-23T03:52:33Z",
            "duration_s": 38288,
            "lines": [
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/304: closeout: checked — - [x] .supervisor/requirements/phase-8-25/2026-1…",
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/304: closeout: reconciled — ## Current .supervisor/requirements/phase-8-2…",
              "auto-finalized: queue empty after closeout",
              "trail-pr: meta-pushed loomwright-meta"
            ]
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L6",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/L6",
      "item": ".supervisor/requirements/phase-8-25/2026-11-20-120300-25d-a-run-may-run-the-repos-declared-checks.md",
      "run_id": "automate-2026-11-20-174137-L6",
      "state": "removed",
      "reason": "",
      "pid": "12181",
      "session_id": null,
      "last_launch_utc": "2026-11-23T09:20:35Z",
      "run_status": "done",
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/307",
      "pr_state": null,
      "branch": "feature/25d-run-may-run-repos-declared-checks",
      "last_progress": "2026-11-23T09:46:56Z sweep (dry run): sweep: summary — dry run: 0 would-remove, 1 kept (0 worktree(s), 1 branch(es) examined)",
      "last_actions": [
        "AskUserQuestion",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11"
      ],
      "last_message": "Lane L6 has finished its item and is parked `ready_for_release`, so it now waits for the end of the wave. PR [#307](https://github.com/vikashruhilgit/loomwright-studio/pull/307) is open with head `4fba029d`, and nothing was merged. **What happened:** - **Build:** the Supervisor phase built 25d, \"a r",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": {
        "score": "1/4",
        "summary": "ready (1/4: validation NOT-RUN, scope-fence FAIL, gates NOT-RUN)",
        "file": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-20-174137/salvage/L6-removed-20261123T094808Z-64478/supervisor/automate/automate-2026-11-20-174137-L6.merge-readiness.md"
      },
      "policy": null,
      "started_at": "2026-11-23T03:56:32Z",
      "ended_at": "2026-11-23T09:46:56Z",
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-23T03:56:32Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": "2026-11-23T03:56:32Z",
            "ended_at": "2026-11-23T03:56:42Z",
            "duration_s": 10,
            "lines": [
              "run created — backlog .supervisor/lane-backlog.md (1 item)",
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120300-25d-a-run-may-run-the-repos-declared-checks.md"
            ]
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": "2026-11-23T03:56:42Z",
            "ended_at": "2026-11-23T04:15:37Z",
            "duration_s": 1135,
            "lines": [
              "picked .supervisor/requirements/phase-8-25/2026-11-20-120300-25d-a-run-may-run-the-repos-declared-checks.md",
              "auto-answered LP-SAVE-NOTE: Save and exit — PASS max severity LOW, File Impact Map not high-risk",
              "session_id 8d86d506-0da7-47e3-896d-ca05e5073ee1 (.supervisor/requirements/phase-8-25/2026-11-20-120300-25d-a-run-may-run-the-repos-declared…",
              "launch-pad saved .supervisor/jobs/pending/2026-11-23-25d-run-may-run-repos-declared-checks.md"
            ]
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": "2026-11-23T04:15:37Z",
            "ended_at": "2026-11-23T04:57:40Z",
            "duration_s": 2523,
            "lines": [
              "launch-pad saved .supervisor/jobs/pending/2026-11-23-25d-run-may-run-repos-declared-checks.md",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/307 (Supervisor completed_with_escalation, heal ESCALATED at …"
            ]
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": "2026-11-23T04:57:40Z",
            "ended_at": "2026-11-23T06:01:36Z",
            "duration_s": 3836,
            "lines": [
              "Supervisor opened the PR https://github.com/vikashruhilgit/loomwright-studio/pull/307 — Phase 4.5",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/307 (Supervisor completed_with_escalation, heal ESCALATED at …"
            ]
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": "2026-11-23T06:01:36Z",
            "ended_at": "2026-11-23T09:15:57Z",
            "duration_s": 11661,
            "lines": [
              "owned drain started — /review-pr https://github.com/vikashruhilgit/loomwright-studio/pull/307 --until-mergeable --no-auto-postmortem @ 2643…",
              "drain round 1: 1 finding fixed (declared_check confinement shape checks, 4fba029d)",
              "drain round 2: converged, 3 dismissed as already-addressed",
              "drain READY (READY after 2 rounds, converged)"
            ]
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": "2026-11-23T09:15:57Z",
            "ended_at": "2026-11-23T09:21:22Z",
            "duration_s": 325,
            "lines": [
              "owner decisions (dismissed): 0 fix-now, 3 follow-up, 0 drop (est. fix_now_cost ≈ 12m, n=12)",
              "dismissed: follow-up automate-2026-11-20-174137-L6--2026-11-20-120300-25d-a-run-may-run-the-repos-declared-checks-36ae14--dismissed-85d78ac…",
              "dismissed: follow-up automate-2026-11-20-174137-L6--2026-11-20-120300-25d-a-run-may-run-the-repos-declared-checks-36ae14--dismissed-8fc5df1…",
              "dismissed: follow-up automate-2026-11-20-174137-L6--2026-11-20-120300-25d-a-run-may-run-the-repos-declared-checks-36ae14--dismissed-c3a24e0…"
            ]
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": "2026-11-23T09:21:22Z",
            "ended_at": "2026-11-23T09:46:56Z",
            "duration_s": 1534,
            "lines": [
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/307: closeout: checked — - [x] .supervisor/requirements/phase-8-25/2026-1…",
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/307: closeout: reconciled — ## Current .supervisor/requirements/phase-8-2…",
              "auto-finalized: queue empty after closeout",
              "trail-pr: meta-pushed loomwright-meta"
            ]
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    }
  ],
  "run_status": "done",
  "active": false,
  "park_reason": null
}

export const STUDIO_INBOX = {
  "schema_version": 1,
  "parent_run_id": "automate-2026-11-20-174137",
  "questions": []
}

export const STUDIO_RESOURCES = {
  "schema_version": 1,
  "parent_run_id": "automate-2026-11-20-174137",
  "latest": {
    "ts": "2026-11-26T04:10:11Z",
    "machine": {
      "holders": 0,
      "waiters": 0,
      "load1": 5.81,
      "load_state": "ok",
      "mem_pressure": "ok",
      "swap_used_mb": 4522,
      "free_mb": 73,
      "keep_awake": "not_held",
      "lane_rss_mb": 0,
      "nonlane_rss_mb": 18632,
      "nonlane_rss_pct": 100,
      "nonlane_load_pct": 100,
      "memory_guard": "ok"
    },
    "lanes": {
      "L1": {
        "rss_mb.L1": 0,
        "procs.L1": 0
      },
      "L2": {
        "rss_mb.L2": 0,
        "procs.L2": 0
      },
      "L3": {
        "rss_mb.L3": 0,
        "procs.L3": 0
      },
      "L4": {
        "rss_mb.L4": 0,
        "procs.L4": 0
      },
      "L5": {
        "rss_mb.L5": 0,
        "procs.L5": 0
      },
      "L6": {
        "rss_mb.L6": 0,
        "procs.L6": 0
      }
    }
  },
  "peak": {
    "holders": 0,
    "waiters": 0,
    "load1": 123.3,
    "swap_used_mb": 13492,
    "free_mb": 9951,
    "rss_mb.L1": 3768,
    "procs.L1": 30,
    "rss_mb.L2": 3200,
    "procs.L2": 27,
    "rss_mb.L3": 1375,
    "procs.L3": 20,
    "rss_mb.L4": 6360,
    "procs.L4": 41,
    "lane_rss_mb": 6360,
    "nonlane_rss_mb": 22654,
    "nonlane_rss_pct": 100,
    "nonlane_load_pct": 100,
    "rss_mb.L5": 4217,
    "procs.L5": 29,
    "rss_mb.L6": 3589,
    "procs.L6": 30
  }
}

export const STUDIO_STATUS_LINE_JSON = {
  "schema_version": 1,
  "run_state": "present",
  "phase": "LOOP",
  "status": "completed_with_escalation",
  "branch": "feature/27b-handover-never-queues-gone-ticket",
  "subtasks": null,
  "age_s": 550527,
  "last_activity_at": "2026-11-25T17:37:21Z",
  "drain_died": true
}

export const STUDIO_STATUS_LINE_TEXT = "Loomwright · LOOP · completed_with_escalation · feature/27b-handover-never-queues-gone-ticket · 6d ago · ⚠ drain died\n"

/** 18.2.0 `lane-status --list --json`: exit 2, nothing on stdout, this on stderr. */
export const INSTALLED_18_2_0_LIST_STDERR = "lane-status: unknown flag '--list'\n"

/** 18.2.0 `lane-status --inbox --json` and `--resources --json`: exit 0, the text views. */
export const INSTALLED_18_2_0_INBOX = "lane-status: inbox — 0 pending human question call(s), oldest first\n"

export const INSTALLED_18_2_0_RESOURCES = "resources: latest 2026-11-26T04:10:11Z\nmachine: holders=0 waiters=0 load1=5.81 load_state=ok mem_pressure=ok swap_used_mb=4522 free_mb=73 keep_awake=not_held lane_rss_mb=0 nonlane_rss_mb=18632 nonlane_rss_pct=100.0 nonlane_load_pct=100.0 memory_guard=ok\nL1: rss_mb.L1=0 procs.L1=0\nL2: rss_mb.L2=0 procs.L2=0\nL3: rss_mb.L3=0 procs.L3=0\nL4: rss_mb.L4=0 procs.L4=0\nL5: rss_mb.L5=0 procs.L5=0\nL6: rss_mb.L6=0 procs.L6=0\npeak: holders=0 waiters=0 load1=123.30 swap_used_mb=13492 free_mb=9951 rss_mb.L1=3768 procs.L1=30 rss_mb.L2=3200 procs.L2=27 rss_mb.L3=1375 procs.L3=20 rss_mb.L4=6360 procs.L4=41 lane_rss_mb=6360 nonlane_rss_mb=22654 nonlane_rss_pct=100.0 nonlane_load_pct=100.0 rss_mb.L5=4217 procs.L5=29 rss_mb.L6=3589 procs.L6=30\n"

/** 18.2.0 `status-line.sh --json --root <dir>`: --json is ignored, the plain line. */
export const INSTALLED_18_2_0_STATUS_LINE_JSON = "Loomwright · LOOP · completed_with_escalation · feature/27b-handover-never-queues-gone-ticket · 6d ago · ⚠ drain died\n"

export const LW_GOLDEN_LIST_ACTIVE = [
  {
    "parent_run_id": "automate-2026-11-05-090000",
    "run_file": "<T>/sj/list/.supervisor/automate/automate-2026-11-05-090000.md",
    "status": "running",
    "run_started_at": "2026-11-05T09:00:00Z"
  },
  {
    "parent_run_id": "automate-2026-11-04-090001",
    "run_file": "<T>/sj/list/.supervisor/automate/automate-2026-11-04-090001.md",
    "status": "paused",
    "run_started_at": "2026-11-04T09:00:00Z"
  },
  {
    "parent_run_id": "automate-2026-11-04-090000",
    "run_file": "<T>/sj/list/.supervisor/automate/automate-2026-11-04-090000.md",
    "status": "paused",
    "run_started_at": "2026-11-04T09:00:00Z"
  }
]

/** run-paused.golden: the run-level projection of a full document whose parent run is paused. */
export const LW_GOLDEN_RUN_PAUSED = {
  "parent_run_id": "automate-2026-11-02-100002",
  "run_status": "paused",
  "active": false,
  "park_reason": "token_ceiling"
}

export const LW_GOLDEN_RUN_RUNNING = {
  "parent_run_id": "automate-2026-11-02-100001",
  "run_status": "running",
  "active": true,
  "park_reason": null
}

export const LW_GOLDEN_INBOX = {
  "schema_version": 1,
  "parent_run_id": "automate-2026-11-03-100000",
  "questions": [
    {
      "lane": "L2",
      "tool_use_id": "scope_hold",
      "question": "L2 is held before its Supervisor phase (scope_hold): run lane-scope-check L2 — clear ⇒ lane-scope-decide L2 continue; otherwise ask the owner",
      "asked_at": "2026-11-03T09:30:00Z",
      "header": "AUT-OVERLAP",
      "options": [
        "Serialize",
        "Continue in parallel",
        "Defer to next wave",
        "Revise"
      ]
    },
    {
      "lane": "L1",
      "tool_use_id": "toolu_a",
      "question": "Which path?",
      "asked_at": "2026-11-03T10:00:00Z",
      "header": "Path",
      "options": [
        "A",
        "B"
      ]
    },
    {
      "lane": "L1",
      "tool_use_id": "toolu_a",
      "question": "Anything else?",
      "asked_at": "2026-11-03T10:00:00Z",
      "header": null,
      "options": []
    },
    {
      "lane": "L1",
      "tool_use_id": "toolu_b",
      "question": null,
      "asked_at": null,
      "header": null,
      "options": []
    }
  ]
}

export const LW_GOLDEN_RESOURCES = {
  "schema_version": 1,
  "parent_run_id": "automate-2026-11-03-100000",
  "latest": {
    "ts": "2026-11-03T10:05:00Z",
    "machine": {
      "load1": 1.5,
      "mem": "unknown",
      "cpus": 8
    },
    "lanes": {
      "L1": {
        "L1_rss": "200M",
        "L1_cpu": 4
      },
      "L2": {
        "L2.cpu": 3
      }
    }
  },
  "peak": {
    "load1": 2.5,
    "mem": "20%",
    "L1_rss": "200M",
    "L1_cpu": 5,
    "L2.cpu": 9,
    "cpus": 8
  }
}

export const LW_GOLDEN_RESOURCES_NONE = {
  "schema_version": 1,
  "parent_run_id": "automate-2026-11-02-100001",
  "latest": null,
  "peak": null,
  "reason": "no fleet.log (<T>/sj/primary/.supervisor/automate/automate-2026-11-02-100001.fleet.log)"
}

export const LW_GOLDEN_STATUS_LINE_DRAIN_DIED = {
  "schema_version": 1,
  "run_state": "present",
  "phase": "REVIEW",
  "status": "running",
  "branch": "feature/x",
  "subtasks": {
    "done": 2,
    "total": 4
  },
  "age_s": 42,
  "last_activity_at": "2026-01-02T03:04:05Z",
  "drain_died": true
}

export const LW_GOLDEN_STATUS_LINE_NONE = {
  "schema_version": 1,
  "run_state": "none",
  "phase": null,
  "status": null,
  "branch": null,
  "subtasks": null,
  "age_s": null,
  "last_activity_at": null,
  "drain_died": false
}
