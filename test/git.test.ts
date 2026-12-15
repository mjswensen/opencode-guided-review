import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, before, describe, test } from "node:test"
import { fingerprints } from "../src/git.ts"
import { recordReviewed, reviewedAt } from "../src/guide.ts"

describe("fingerprints in a real repository", () => {
  let dir = ""
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    }).trim()
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const commit = (message: string, amend = false) => {
    git("add", "-A")
    git("commit", "-q", ...(amend ? ["--amend", "--no-edit"] : ["-m", message]))
    return git("rev-parse", "HEAD")
  }
  const files = ["src/a.ts", "src/b.ts", "src/new.ts", "old.ts"]

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "guided-review-"))
    git("init", "-q", "-b", "main")
    write("src/a.ts", "a1")
    write("src/b.ts", "b1")
    write("old.ts", "old")
    write("shared.ts", "s1")
    commit("base")
    git("checkout", "-q", "-b", "feature")
    write("src/a.ts", "a2")
    write("src/b.ts", "b2")
    write("src/new.ts", "n1")
    rmSync(join(dir, "old.ts"))
    commit("feature")
  })

  after(() => rmSync(dir, { recursive: true, force: true }))

  test("covers modified, added and deleted files, and skips files outside the diff", async () => {
    const prints = await fingerprints(dir, "main", git("rev-parse", "HEAD"), [...files, "missing.ts", "src/a.ts"])
    assert.deepEqual([...prints.keys()], files)
    assert.match(prints.get("src/new.ts")!, /^-:[0-9a-f]+$/)
    assert.match(prints.get("old.ts")!, /^[0-9a-f]+:-$/)
  })

  test("a new commit, an amend and a rebase uncheck only the files whose diff changed", async () => {
    const first = git("rev-parse", "HEAD")
    const v1 = await fingerprints(dir, "main", first, files)
    let log = recordReviewed({}, v1, files, true)

    write("src/b.ts", "b3")
    const second = commit("change b")
    assert.deepEqual(reviewedAt(log, await fingerprints(dir, "main", second, files)), ["src/a.ts", "src/new.ts", "old.ts"])

    write("src/new.ts", "n2")
    const amended = commit("", true)
    const v2 = await fingerprints(dir, "main", amended, files)
    assert.deepEqual(reviewedAt(log, v2), ["src/a.ts", "old.ts"])
    log = recordReviewed(log, v2, files, true)

    // Upstream changes a file the branch doesn't touch, and one it does.
    git("checkout", "-q", "main")
    write("shared.ts", "s2")
    write("src/a.ts", "a1-upstream")
    commit("upstream")
    git("checkout", "-q", "feature")
    git("rebase", "-q", "-X", "theirs", "main")
    const rebased = git("rev-parse", "HEAD")
    assert.deepEqual(reviewedAt(log, await fingerprints(dir, "main", rebased, files)), ["src/b.ts", "src/new.ts", "old.ts"])

    // The older head still shows its own progress.
    assert.deepEqual(reviewedAt(log, await fingerprints(dir, "main", first, files)), files)
  })

  test("without a base, only the head side counts", async () => {
    const prints = await fingerprints(dir, undefined, git("rev-parse", "HEAD"), ["src/a.ts", "old.ts"])
    assert.match(prints.get("src/a.ts")!, /^\?:[0-9a-f]+$/)
    assert.equal(prints.get("old.ts"), "?:-")
  })
})
