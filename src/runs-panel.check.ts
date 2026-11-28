// `orca plugin check` renders the Runs panel with the real worker on a fresh mock host. The mock
// host lists no Orca projects, so the worker runs no Loomwright command: on a machine with
// Loomwright the panel says no Loomwright project is here; in CI (no Loomwright) it says Loomwright
// is not installed. src/runs-panel.test.tsx covers runs, lanes and warnings over real captures.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  'no Orca project': {}
})
