// `orca plugin check` renders the Work panel with the real worker on a fresh mock host. With no
// project in storage the worker reads no GitHub repo; it runs `orca bot list` (read-only), which in
// CI (no Orca CLI) shows as unreadable. src/work-panel.test.tsx covers PRs, claims and warnings.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  'no project set up': {}
})
