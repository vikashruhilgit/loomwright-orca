// `orca plugin check` renders the panel once per scenario, each with the real worker on a fresh
// mock host. The worker reaches GitHub through `gh`, which check does not fake, so its one
// scenario covers the panel's empty, no-repo state; src/panel.test.tsx covers listed claims.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  // A typed repo would make the real worker call GitHub, so check stays offline with this one.
  'no focused workspace': {}
})
