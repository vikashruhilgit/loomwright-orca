// REAL `lane-status --json` output from Loomwright 18.1.2, captured 2026-11-28, read-only:
//
//   cd ~/Documents/work/AI/loomwright-studio
//   bash ~/.claude/plugins/cache/atelier/loomwright/18.1.2/scripts/automate-lanes.sh \
//     lane-status .supervisor/automate/<run_id>.md --json
//
// STUDIO_2026_11_01: two merged waves, eight removed lanes. STUDIO_2026_11_14: no wave, one lane
// abandoned at Pick (Loomwright's `trouble`). NO_LANE_TABLE: the same command in a checkout with no
// lane table (this repo). LOOMWRIGHT_GOLDEN_LIVE: Loomwright's own
// scripts/fixtures/terse-output/lane-status/status.json, the input of its renderer goldens, verbatim:
// every studio run had finished, and this is the one doc with live lanes (a question, a running
// lane, an open next wave, memory pressure). Scrubbed: /Users/<owner> became /Users/owner; checked
// for tokens (none). Nothing else changed.

export const STUDIO_2026_11_01 = {
  "schema_version": 1,
  "parent_run_id": "automate-2026-11-01-171537",
  "primary": "/Users/owner/Documents/work/AI/loomwright-studio",
  "generated_at": "2026-11-28T07:11:50Z",
  "run_started_at": "2026-11-01T17:15:37Z",
  "utc_offset_s": 19800,
  "waves": [
    {
      "built_at": "2026-11-02T04:30:56Z",
      "branch": "wave/automate-2026-11-01-171537-w1",
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/208",
      "lanes": [
        "L1",
        "L2",
        "L3",
        "L4",
        "L5"
      ],
      "wave": 1,
      "state": "merged"
    },
    {
      "built_at": "2026-11-02T08:17:34Z",
      "branch": "wave/automate-2026-11-01-171537-w2",
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/212",
      "lanes": [
        "L6",
        "L7",
        "L8"
      ],
      "wave": 2,
      "state": "merged"
    }
  ],
  "next_wave": null,
  "machine": {
    "state": "ok",
    "load1": 3.91,
    "cpus": 12,
    "mem_pressure": "ok",
    "keep_awake": "held",
    "keep_awake_lasting": true,
    "keep_awake_holders": [
      {
        "pid": 92081,
        "process": "caffeinate",
        "assertion": "PreventUserIdleSystemSleep",
        "name": "caffeinate command-line tool",
        "kind": "caffeinate"
      },
      {
        "pid": 92081,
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
  "keep_awake_suggestion": "caffeinate -i -w 21877",
  "lanes": [
    {
      "lane": "L1",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-01-171537/L1",
      "item": ".supervisor/requirements/phase-7/2026-11-01-090020-shell-kernel-log-in-the-band.md",
      "run_id": "automate-2026-11-01-171537-L1",
      "state": "removed",
      "reason": "",
      "pid": "91497",
      "session_id": null,
      "last_launch_utc": "2026-11-02T02:50:49Z",
      "run_status": null,
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/206",
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-02T02:50:49Z",
      "ended_at": null,
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-02T02:50:49Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L2",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-01-171537/L2",
      "item": ".supervisor/requirements/phase-7/2026-11-01-090021-shell-one-back-crumb-and-the-in-content-icon-set.md",
      "run_id": "automate-2026-11-01-171537-L2",
      "state": "removed",
      "reason": "",
      "pid": "68819",
      "session_id": null,
      "last_launch_utc": "2026-11-02T01:33:19Z",
      "run_status": null,
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/205",
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-02T01:33:19Z",
      "ended_at": null,
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-02T01:33:19Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L3",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-01-171537/L3",
      "item": ".supervisor/requirements/phase-7/2026-11-01-090022-keyboard-focus-after-the-palette-and-the-keyboard-map.md",
      "run_id": "automate-2026-11-01-171537-L3",
      "state": "removed",
      "reason": "",
      "pid": "97151",
      "session_id": null,
      "last_launch_utc": "2026-11-02T01:34:05Z",
      "run_status": null,
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/204",
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-02T01:34:05Z",
      "ended_at": null,
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-02T01:34:05Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L4",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-01-171537/L4",
      "item": ".supervisor/requirements/phase-7/2026-11-01-090025-schedules-result-chip-fits-its-column.md",
      "run_id": "automate-2026-11-01-171537-L4",
      "state": "removed",
      "reason": "",
      "pid": "4702",
      "session_id": null,
      "last_launch_utc": "2026-11-02T04:27:59Z",
      "run_status": null,
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/207",
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-02T04:27:59Z",
      "ended_at": null,
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-02T04:27:59Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L5",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-01-171537/L5",
      "item": ".supervisor/requirements/phase-7/2026-11-01-090027-settings-health-marked-last-known-when-unreachable.md",
      "run_id": "automate-2026-11-01-171537-L5",
      "state": "removed",
      "reason": "",
      "pid": "38635",
      "session_id": null,
      "last_launch_utc": "2026-11-01T18:03:51Z",
      "run_status": null,
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/203",
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-01T18:03:51Z",
      "ended_at": null,
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-01T18:03:51Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L6",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-01-171537/L6",
      "item": ".supervisor/requirements/phase-7/2026-11-01-090023-tasks-last-known-board-across-remounts-kind-icons-and-crumb.md",
      "run_id": "automate-2026-11-01-171537-L6",
      "state": "removed",
      "reason": "",
      "pid": "2984",
      "session_id": null,
      "last_launch_utc": "2026-11-02T08:12:18Z",
      "run_status": null,
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/210",
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-02T08:12:18Z",
      "ended_at": null,
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-02T08:12:18Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L7",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-01-171537/L7",
      "item": ".supervisor/requirements/phase-7/2026-11-01-090024-playbooks-detail-short-model-schedules-link-chips-and-icons.md",
      "run_id": "automate-2026-11-01-171537-L7",
      "state": "removed",
      "reason": "",
      "pid": "12512",
      "session_id": null,
      "last_launch_utc": "2026-11-02T08:12:34Z",
      "run_status": null,
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/211",
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-02T08:12:34Z",
      "ended_at": null,
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-02T08:12:34Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    },
    {
      "lane": "L8",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-01-171537/L8",
      "item": ".supervisor/requirements/phase-7/2026-11-01-090026-memory-avatars-file-icons-and-long-folder-names.md",
      "run_id": "automate-2026-11-01-171537-L8",
      "state": "removed",
      "reason": "",
      "pid": "76378",
      "session_id": null,
      "last_launch_utc": "2026-11-02T08:11:24Z",
      "run_status": null,
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/209",
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-02T08:11:24Z",
      "ended_at": null,
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-02T08:11:24Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    }
  ]
}

export const STUDIO_2026_11_14 = {
  "schema_version": 1,
  "parent_run_id": "automate-2026-11-14-233007",
  "primary": "/Users/owner/Documents/work/AI/loomwright-studio",
  "generated_at": "2026-11-28T07:11:53Z",
  "run_started_at": "2026-11-14T18:00:07Z",
  "utc_offset_s": 19800,
  "waves": [],
  "next_wave": null,
  "machine": {
    "state": "ok",
    "load1": 3.92,
    "cpus": 12,
    "mem_pressure": "ok",
    "keep_awake": "held",
    "keep_awake_lasting": true,
    "keep_awake_holders": [
      {
        "pid": 92081,
        "process": "caffeinate",
        "assertion": "PreventUserIdleSystemSleep",
        "name": "caffeinate command-line tool",
        "kind": "caffeinate"
      },
      {
        "pid": 92081,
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
  "keep_awake_suggestion": "caffeinate -i -w 21877",
  "lanes": [
    {
      "lane": "L1",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-14-233007/L1",
      "item": ".supervisor/requirements/phase-8-22/2026-11-14-120200-d-wright-drafts-a-playbook-for-a-crew-member-that-is-off.md",
      "run_id": "automate-2026-11-14-233007-L1",
      "state": "removed",
      "reason": "",
      "pid": "1448",
      "session_id": null,
      "last_launch_utc": "2026-11-15T03:47:45Z",
      "run_status": "done",
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/282",
      "pr_state": null,
      "branch": "feature/wright-drafts-playbook-for-off-member",
      "last_progress": "2026-11-15T10:58:45Z sweep (dry run): sweep: summary — dry run: 0 would-remove, 1 kept (0 worktree(s), 1 branch(es) examined)",
      "last_actions": [
        "Bash S=/Users/owner/.claude/plugins/cache/atelier/loomwright/17.38.0/scripts; b",
        "Bash bash /Users/owner/.claude/plugins/cache/atelier/loomwright/17.38.0/scripts",
        "Bash gh pr view 282 --repo vikashruhilgit/loomwright-studio --json headRefOid,state,s"
      ],
      "last_message": "Lane L1 is now parked `ready_for_release`. When the run resumed, the validation check re-ran and passed (`validation-gate: ok — V2 in docs/evidence/phase-8-21d-draft-for-an-off-member.md`), which cleared the `escalated` park. - **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/282 is ",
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
        "file": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-14-233007/salvage/L1-removed-20261115T105940Z-20281/supervisor/automate/automate-2026-11-14-233007-L1.merge-readiness.md"
      },
      "policy": null,
      "started_at": "2026-11-14T18:10:21Z",
      "ended_at": "2026-11-15T10:58:45Z",
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-14T18:10:21Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": "2026-11-14T18:10:21Z",
            "ended_at": "2026-11-14T18:10:30Z",
            "duration_s": 9,
            "lines": [
              "skipped AUT-QUEUE: lane backlog written by lane-create from the owner's --parallel command",
              "picked .supervisor/requirements/phase-8-22/2026-11-14-120200-d-wright-drafts-a-playbook-for-a-crew-member-that-is-off.md"
            ]
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": "2026-11-14T18:10:30Z",
            "ended_at": "2026-11-14T18:17:51Z",
            "duration_s": 441,
            "lines": [
              "picked .supervisor/requirements/phase-8-22/2026-11-14-120200-d-wright-drafts-a-playbook-for-a-crew-member-that-is-off.md",
              "auto-answered LP-SAVE-NOTE: Save and exit — PASS max severity LOW, File Impact Map not high-risk",
              "session_id 0a6f5cbd-f000-4abd-8681-5d241b45dd29 (.supervisor/requirements/phase-8-22/2026-11-14-120200-d-wright-drafts-a-playbook-for-a-cre…",
              "launch-pad saved .supervisor/jobs/pending/2026-11-14-wright-drafts-playbook-for-off-member.md"
            ]
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": "2026-11-14T18:17:51Z",
            "ended_at": "2026-11-15T02:22:27Z",
            "duration_s": 29076,
            "lines": [
              "launch-pad saved .supervisor/jobs/pending/2026-11-14-wright-drafts-playbook-for-off-member.md",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/282 (supervisor completed, heal PASS round 1, PR #282)"
            ]
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": "2026-11-15T02:22:27Z",
            "ended_at": "2026-11-15T02:26:22Z",
            "duration_s": 235,
            "lines": [
              "Supervisor opened the PR https://github.com/vikashruhilgit/loomwright-studio/pull/282 — Phase 4.5",
              "ran /autonomous → PR https://github.com/vikashruhilgit/loomwright-studio/pull/282 (supervisor completed, heal PASS round 1, PR #282)"
            ]
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": "2026-11-15T02:26:22Z",
            "ended_at": "2026-11-15T03:31:19Z",
            "duration_s": 3897,
            "lines": [
              "owned drain started — /review-pr https://github.com/vikashruhilgit/loomwright-studio/pull/282 --until-mergeable --no-auto-postmortem @ 4e4a…",
              "drain round 1: ci + claude-review green, 0 findings, converged",
              "drain READY (READY round 1, converged)"
            ]
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": "2026-11-15T03:31:19Z",
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": "2026-11-15T03:31:19Z",
            "ended_at": "2026-11-15T10:58:45Z",
            "duration_s": 26846,
            "lines": [
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/282: closeout: checked — - [x] .supervisor/requirements/phase-8-22/2026-1…",
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/282: closeout: reconciled — ## Current .supervisor/requirements/phase-8-2…",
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
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-14-233007/L2",
      "item": ".supervisor/requirements/phase-8-22/2026-11-14-230550-a-wave-1-of-phase-8-21-walked-live-on-the-merged-main.md",
      "run_id": "automate-2026-11-14-233007-L2",
      "state": "removed",
      "reason": "",
      "pid": "50065",
      "session_id": null,
      "last_launch_utc": "2026-11-15T03:28:50Z",
      "run_status": "done",
      "pause_reason": null,
      "pr": "https://github.com/vikashruhilgit/loomwright-studio/pull/283",
      "pr_state": null,
      "branch": "feature/phase-8-22a-wave-1-walk-on-main",
      "last_progress": "2026-11-15T12:36:03Z sweep (dry run): sweep: summary — dry run: 0 would-remove, 1 kept (0 worktree(s), 1 branch(es) examined)",
      "last_actions": [
        "AskUserQuestion",
        "Bash S=/Users/owner/.claude/plugins/cache/atelier/loomwright/17.38.0/scripts; s",
        "Bash S=/Users/owner/.claude/plugins/cache/atelier/loomwright/17.38.0/scripts; b"
      ],
      "last_message": "I stopped lane L2 as you chose and launched nothing. Item 22a's work is safe on `feature/phase-8-22a-wave-1-walk-on-main` (4 local commits, nothing pushed), and its brief is still in `.supervisor/jobs/in-progress/`. **Why the driver wanted a fresh Launch Pad:** it was my reporting mistake from the l",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-14T18:11:18Z",
      "ended_at": "2026-11-15T12:36:03Z",
      "outcome": "done",
      "timeline": {
        "started_at": "2026-11-14T18:11:18Z",
        "current": null,
        "label": "Done",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "done",
            "started_at": "2026-11-14T18:11:18Z",
            "ended_at": "2026-11-14T18:11:28Z",
            "duration_s": 10,
            "lines": [
              "run created (lane L2 of automate-2026-11-14-233007)",
              "meta-entry: pulled loomwright-meta",
              "picked .supervisor/requirements/phase-8-22/2026-11-14-230550-a-wave-1-of-phase-8-21-walked-live-on-the-merged-main.md",
              "picked .supervisor/requirements/phase-8-22/2026-11-14-230550-a-wave-1-of-phase-8-21-walked-live-on-the-merged-main.md"
            ]
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "done",
            "started_at": "2026-11-14T18:11:28Z",
            "ended_at": "2026-11-14T18:18:21Z",
            "duration_s": 413,
            "lines": [
              "session_id 28a48df0-4d55-49de-b67f-f5d90b14ec79 (.supervisor/requirements/phase-8-22/2026-11-14-230550-a-wave-1-of-phase-8-21-walked-live-o…",
              "launch-pad saved .supervisor/jobs/pending/2026-11-14-phase-8-22a-wave-1-walk-on-main.md",
              "picked .supervisor/requirements/phase-8-22/2026-11-14-230550-a-wave-1-of-phase-8-21-walked-live-on-the-merged-main.md",
              "lane stopped by owner — no fresh Launch Pad; checkpoint line lacked status_reason (reported as unknown), so ns_checkpoint_task missed it; o…"
            ]
          },
          {
            "id": "build",
            "name": "Build",
            "state": "done",
            "started_at": "2026-11-14T18:18:21Z",
            "ended_at": "2026-11-15T11:55:09Z",
            "duration_s": 63408,
            "lines": [
              "launch-pad saved .supervisor/jobs/pending/2026-11-14-phase-8-22a-wave-1-walk-on-main.md",
              "ran /autonomous — no PR: unknown (Supervisor checkpoint: subtask 1 provides gate (SUP-ADJ-GAP, non-interactive) — evidence doc lacks Verdic…"
            ]
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "done",
            "started_at": null,
            "ended_at": "2026-11-15T11:55:09Z",
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "done",
            "started_at": null,
            "ended_at": "2026-11-15T11:55:09Z",
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "done",
            "started_at": null,
            "ended_at": "2026-11-15T11:55:09Z",
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "done",
            "started_at": "2026-11-15T11:55:09Z",
            "ended_at": "2026-11-15T12:36:03Z",
            "duration_s": 2454,
            "lines": [
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/283: closeout: checked — - [x] .supervisor/requirements/phase-8-22/2026-1…",
              "closeout https://github.com/vikashruhilgit/loomwright-studio/pull/283: closeout: reconciled — ## Current .supervisor/requirements/phase-8-2…",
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
      "lane": "L3",
      "path": "/Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11-14-233007/L3",
      "item": ".supervisor/requirements/phase-8-22/2026-11-14-230616-b-a-tick-on-a-grant-already-held-records-nothing.md",
      "run_id": "automate-2026-11-14-233007-L3",
      "state": "abandoned",
      "reason": "",
      "pid": "33102",
      "session_id": null,
      "last_launch_utc": "2026-11-15T02:14:03Z",
      "run_status": null,
      "pause_reason": null,
      "pr": null,
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11",
        "Bash cd /Users/owner/Documents/work/AI/loomwright-studio-lanes/automate-2026-11"
      ],
      "last_message": "Lane L3 has stopped without opening a PR. You chose **Abort** at Launch Pad's no-go question, so the lane is parked (`no_pr_stop`). Nothing was changed in the code. **Why it stopped:** item 22b, \"a tick on a grant already held records nothing\", describes a bug that today's `main` doesn't have. Launc",
      "questions": [],
      "ci_slot": {
        "state": "none",
        "position": null,
        "held": null
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": "2026-11-15T02:14:03Z",
      "ended_at": null,
      "outcome": "abandoned",
      "timeline": {
        "started_at": "2026-11-15T02:14:03Z",
        "current": "pick",
        "label": "Pick",
        "steps": [
          {
            "id": "pick",
            "name": "Pick",
            "state": "trouble",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "plan",
            "name": "Plan",
            "state": "pending",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "build",
            "name": "Build",
            "state": "pending",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "heal",
            "name": "Heal",
            "state": "pending",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "drain",
            "name": "Drain",
            "state": "pending",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "decide",
            "name": "Decide",
            "state": "pending",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          },
          {
            "id": "merge",
            "name": "Merge",
            "state": "pending",
            "started_at": null,
            "ended_at": null,
            "duration_s": null,
            "lines": []
          }
        ],
        "phase": null,
        "phase_status": null,
        "phases": []
      }
    }
  ]
}

export const NO_LANE_TABLE = {
  "schema_version": 1,
  "parent_run_id": null,
  "machine": {
    "state": "ok",
    "load1": 3.46,
    "cpus": 12,
    "mem_pressure": "ok",
    "keep_awake": "held",
    "keep_awake_lasting": true,
    "keep_awake_holders": [
      {
        "pid": 74254,
        "process": "Claude",
        "assertion": "NoIdleSleepAssertion",
        "name": "Electron",
        "kind": "claude-app"
      },
      {
        "pid": 92081,
        "process": "caffeinate",
        "assertion": "PreventUserIdleSystemSleep",
        "name": "caffeinate command-line tool",
        "kind": "caffeinate"
      },
      {
        "pid": 92081,
        "process": "caffeinate",
        "assertion": "PreventSystemSleep",
        "name": "caffeinate command-line tool",
        "kind": "caffeinate"
      },
      {
        "pid": 383,
        "process": "apsd",
        "assertion": "NoIdleSleepAssertion",
        "name": "com.apple.apsd-keepalive-sandbox.push.apple.com-NonCellular",
        "kind": "other"
      }
    ]
  },
  "lanes": []
}

export const LOOMWRIGHT_GOLDEN_LIVE = {
  "schema_version": 1,
  "parent_run_id": "automate-2026-10-07-120000",
  "primary": "/work/primary",
  "generated_at": "2026-10-07T12:30:00Z",
  "run_started_at": "2026-10-07T12:00:05Z",
  "utc_offset_s": 0,
  "waves": [
    {
      "built_at": "2026-10-07T12:20:00Z",
      "branch": "wave/p-w1",
      "pr": "https://github.com/o/r/pull/501",
      "lanes": [
        "L1"
      ],
      "wave": 1,
      "state": "merged"
    },
    {
      "built_at": null,
      "branch": "wave/hand",
      "pr": "https://github.com/o/r/pull/502",
      "lanes": [],
      "wave": null,
      "state": null
    }
  ],
  "next_wave": {
    "wave": 2,
    "lanes": [
      "L2",
      "L3"
    ]
  },
  "machine": {
    "state": "ok",
    "load1": 1,
    "cpus": 8,
    "mem_pressure": "ok",
    "keep_awake": "held",
    "keep_awake_lasting": false,
    "keep_awake_holders": [
      {
        "pid": 4242,
        "kind": "caffeinate"
      },
      {
        "pid": 35049,
        "kind": "claude-app"
      },
      {
        "pid": 1,
        "kind": "other"
      }
    ]
  },
  "memory_pressure": true,
  "keep_awake_suggestion": "caffeinate -i -w 4242",
  "lanes": [
    {
      "lane": "L1",
      "path": "/work/primary-lanes/automate-2026-10-07-120000/L1",
      "item": "reqs/a.md",
      "run_id": "automate-2026-10-07-120000-L1",
      "state": "merged",
      "reason": "wave PR merged",
      "pid": null,
      "session_id": "sess-1",
      "last_launch_utc": "2026-10-07T12:01:00Z",
      "run_status": "done",
      "pause_reason": null,
      "pr": "https://github.com/o/r/pull/11",
      "pr_state": "MERGED",
      "branch": "feature/a",
      "last_progress": "- 2026-10-07T12:19:00Z owned_drain_result: READY",
      "last_actions": [
        "Bash git push",
        "Bash gh pr create"
      ],
      "last_message": "Parked at READY.",
      "questions": [],
      "ci_slot": {
        "state": "none"
      },
      "held_for_load": null,
      "readiness": {
        "score": "5/5",
        "summary": "5/5 PASS",
        "file": "/work/primary/.supervisor/automate/automate-2026-10-07-120000-L1.merge-readiness.md"
      },
      "policy": {
        "answered": 2,
        "first_at": "2026-10-07T12:05:00Z",
        "last_gate": "plan-review",
        "last_label": "Save and exit",
        "last_at": "2026-10-07T12:10:00Z"
      },
      "started_at": "2026-10-07T12:01:00Z",
      "ended_at": "2026-10-07T12:19:30Z",
      "outcome": "done",
      "timeline": {
        "label": "Done",
        "started_at": "2026-10-07T12:01:00Z",
        "steps": [
          {
            "name": "Pick",
            "state": "done"
          },
          {
            "name": "Plan",
            "state": "done"
          },
          {
            "name": "Merge",
            "state": "done"
          }
        ]
      }
    },
    {
      "lane": "L2",
      "path": "/work/primary-lanes/automate-2026-10-07-120000/L2",
      "item": "reqs/b.md",
      "run_id": "automate-2026-10-07-120000-L2",
      "state": "awaiting_input",
      "reason": "",
      "pid": null,
      "session_id": null,
      "last_launch_utc": null,
      "run_status": null,
      "pause_reason": null,
      "pr": null,
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [
        {
          "id": "toolu_q1",
          "asked_at": "2026-10-07T12:25:00Z",
          "waiting_s": 300,
          "question": "Which mode?"
        },
        {
          "id": "toolu_q2",
          "asked_at": null,
          "waiting_s": null,
          "question": null
        }
      ],
      "ci_slot": {
        "state": "waiting",
        "position": 2
      },
      "held_for_load": "load 9.1 > 8",
      "readiness": null,
      "policy": null,
      "started_at": null,
      "ended_at": null,
      "outcome": null,
      "timeline": {
        "label": "Build",
        "started_at": null,
        "steps": [
          {
            "name": "Pick",
            "state": "done"
          },
          {
            "name": "Build",
            "state": "running",
            "duration_s": 125
          },
          {
            "name": "Merge",
            "state": "pending"
          }
        ]
      }
    },
    {
      "lane": "L3",
      "path": "/work/primary-lanes/automate-2026-10-07-120000/L3",
      "item": "-",
      "run_id": "automate-2026-10-07-120000-L3",
      "state": "running",
      "reason": "",
      "pid": "999",
      "session_id": null,
      "last_launch_utc": null,
      "run_status": null,
      "pause_reason": null,
      "pr": null,
      "pr_state": null,
      "branch": null,
      "last_progress": "",
      "last_actions": [],
      "last_message": "",
      "questions": [],
      "ci_slot": {
        "state": "holding"
      },
      "held_for_load": null,
      "readiness": null,
      "policy": null,
      "started_at": null,
      "ended_at": null,
      "outcome": null,
      "timeline": null
    }
  ]
}
