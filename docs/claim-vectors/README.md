# CLAIM.md v1 conformance vectors

`lease-until-vectors.json` is copied verbatim from Loomwright:

- repo: `vikashruhilgit/loomwright`
- path: `loomwright/scripts/adapters/orca/fixtures/lease-until-vectors.json`
- commit: `5607f4ffef4411b75ff959188f4b43517b8b1955` (PR #1036 head, `feature/pr-claim-02-drains`, open when copied on 2026-11-29)

JSON has no comments, so the provenance lives here. `src/claim-vectors.test.ts` asserts that
`parseLeaseUntil` accepts every `accept`, rejects every `reject`, and that `accept_re` is our
`LEASE_UNTIL_RE` source. See `docs/CLAIM.md` § Conformance: any implementation must pass every
vector, and a change to the list lands in both repos (keep the copies byte-identical).
