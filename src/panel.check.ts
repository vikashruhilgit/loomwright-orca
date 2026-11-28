// `orca plugin check` renders the panel once per scenario, each with the real worker on a fresh
// mock host. The worker reaches GitHub through `gh`, which check does not fake, so these
// scenarios cover the panel's empty and no-repo states; src/panel.test.tsx covers listed claims.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  'no focused workspace': {},
  'repo typed by hand': { persisted: { plugin: { repoOverride: 'vikashruhilgit/studio-sandbox' } } }
})
