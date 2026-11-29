// An in-memory GitHubClient for tests: comments per PR with increasing ids, a controllable
// clock, and a hook to land someone else's comment between our write and our re-read.
import type { GitHubClient, IssueComment } from './claim'

export type FakeGitHub = GitHubClient & {
  clock: { now: number }
  comments(repo: string, pr: number): IssueComment[]
  labels(repo: string, pr: number): string[]
  /** Adds a comment as another account would, at the current clock (or `at`). */
  seed(repo: string, pr: number, body: string, options?: { at?: number; association?: string; author?: string }): IssueComment
  /** Runs once, right after the next createComment: simulates a concurrent taker. */
  afterNextCreate: (() => void) | null
  calls: string[]
}

export function fakeGitHub(start = Date.parse('2026-11-28T12:00:00Z')): FakeGitHub {
  const store = new Map<string, IssueComment[]>()
  const labelStore = new Map<string, Set<string>>()
  let nextId = 1000
  const key = (repo: string, pr: number) => `${repo}#${pr}`
  const list = (repo: string, pr: number) => {
    const k = key(repo, pr)
    if (!store.has(k)) store.set(k, [])
    return store.get(k)!
  }
  const fake: FakeGitHub = {
    clock: { now: start },
    calls: [],
    afterNextCreate: null,
    comments: (repo, pr) => [...list(repo, pr)],
    labels: (repo, pr) => [...(labelStore.get(key(repo, pr)) ?? [])],
    seed(repo, pr, body, options = {}) {
      const comment: IssueComment = {
        id: nextId++,
        body,
        createdAt: new Date(options.at ?? fake.clock.now).toISOString(),
        author: options.author ?? 'someone',
        authorAssociation: options.association ?? 'OWNER'
      }
      list(repo, pr).push(comment)
      return comment
    },
    async listComments(repo, pr) {
      fake.calls.push(`list ${repo}#${pr}`)
      return list(repo, pr).map((c) => ({ ...c }))
    },
    async createComment(repo, pr, body) {
      fake.calls.push(`create ${repo}#${pr}`)
      const comment = fake.seed(repo, pr, body, { author: 'me' })
      const after = fake.afterNextCreate
      fake.afterNextCreate = null
      after?.()
      return { ...comment }
    },
    async updateComment(repo, commentId, body) {
      fake.calls.push(`update ${commentId}`)
      for (const comments of store.values()) {
        const found = comments.find((c) => c.id === commentId)
        if (found) {
          found.body = body
          return
        }
      }
      throw new Error(`HTTP 404: comment ${commentId}`)
    },
    async deleteComment(repo, commentId) {
      fake.calls.push(`delete ${commentId}`)
      for (const comments of store.values()) {
        const at = comments.findIndex((c) => c.id === commentId)
        if (at >= 0) {
          comments.splice(at, 1)
          return
        }
      }
      throw new Error(`HTTP 404: comment ${commentId}`)
    },
    async addLabel(repo, pr, label) {
      fake.calls.push(`label+ ${repo}#${pr}`)
      const k = key(repo, pr)
      if (!labelStore.has(k)) labelStore.set(k, new Set())
      labelStore.get(k)!.add(label)
    },
    async removeLabel(repo, pr, label) {
      fake.calls.push(`label- ${repo}#${pr}`)
      return labelStore.get(key(repo, pr))?.delete(label) ?? false
    }
  }
  return fake
}
