import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  applyReviewed,
  autoSkimReason,
  buildPrompt,
  checkSteps,
  extractJson,
  GuideParseError,
  isSha,
  MAX_FINGERPRINTS,
  normalizeSteps,
  parseModel,
  recordReviewed,
  reviewedAt,
  reviewedList,
  reviewLog,
  stepCheckState,
  stepOf,
  type ChangedFile,
  type Guide,
} from "../src/guide.ts"

const file = (path: string, patch = "@@ -1 +1 @@\n-a\n+b"): ChangedFile => ({
  file: path,
  patch,
  additions: 1,
  deletions: 1,
  status: "modified",
})

describe("autoSkimReason", () => {
  test("lockfiles anywhere in the tree", () => {
    assert.equal(autoSkimReason("package-lock.json"), "lockfile")
    assert.equal(autoSkimReason("apps/web/pnpm-lock.yaml"), "lockfile")
    assert.equal(autoSkimReason("go.sum"), "lockfile")
  })
  test("generated code", () => {
    assert.equal(autoSkimReason("src/__snapshots__/a.test.ts.snap"), "generated")
    assert.equal(autoSkimReason("api/user.pb.go"), "generated")
    assert.equal(autoSkimReason("src/client.generated.ts"), "generated")
    assert.equal(autoSkimReason("dist/index.js"), "generated")
  })
  test("ordinary source is left to the model", () => {
    assert.equal(autoSkimReason("src/generator.ts"), undefined)
    assert.equal(autoSkimReason("src/lock.ts"), undefined)
    assert.equal(autoSkimReason("README.md"), undefined)
  })
})

describe("buildPrompt", () => {
  test("omits auto-skim patches and lists every file", () => {
    const prompt = buildPrompt([file("src/a.ts", "@@ secret-a @@"), file("package-lock.json", "@@ lock-body @@")])
    assert.match(prompt, /### src\/a\.ts \(modified, \+1 -1\)/)
    assert.match(prompt, /secret-a/)
    assert.match(prompt, /### package-lock\.json/)
    assert.doesNotMatch(prompt, /lock-body/)
  })
  test("cuts long patches and stops sending patches once the budget is spent", () => {
    const prompt = buildPrompt([file("a.ts", "x".repeat(50)), file("b.ts", "y".repeat(50))], { perFile: 30, total: 40 })
    assert.match(prompt, /x{30}\n```\n\[patch truncated\]/)
    assert.match(prompt, /y{10}\n```\n\[patch truncated\]/)
    const spent = buildPrompt([file("a.ts", "x".repeat(50)), file("b.ts", "y")], { perFile: 50, total: 50 })
    assert.match(spent, /### b\.ts.*\n\[patch omitted: diff too large\]/)
  })
})

describe("extractJson", () => {
  test("plain, fenced and wrapped replies", () => {
    assert.deepEqual(extractJson('{"steps":[]}'), { steps: [] })
    assert.deepEqual(extractJson('```json\n{"steps":[]}\n```'), { steps: [] })
    assert.deepEqual(extractJson('Here you go:\n{"steps":[]}\nThanks'), { steps: [] })
  })
  test("rejects replies without usable JSON", () => {
    assert.throws(() => extractJson("no json here"), GuideParseError)
    assert.throws(() => extractJson("{not json}"), GuideParseError)
    assert.throws(() => extractJson("[1,2]"), GuideParseError)
  })
})

describe("normalizeSteps", () => {
  const changed = ["src/types.ts", "src/core.ts", "src/ui.tsx", "test/core.test.ts", "package-lock.json"]

  test("every changed file lands in exactly one step, Skim last", () => {
    const steps = normalizeSteps(
      {
        steps: [
          { title: "Types", explanation: "New shapes.", files: ["src/types.ts"] },
          { title: "Core", explanation: "Logic.", files: ["src/core.ts", "src/types.ts", "test/core.test.ts"] },
          { title: "UI", explanation: "Wire it up.", files: ["src/ui.tsx"] },
        ],
        skim: ["package-lock.json"],
        skimNote: "Dependency bump.",
      },
      changed,
    )
    assert.deepEqual(
      steps.map((step) => [step.id, step.files]),
      [
        ["step-1", ["src/types.ts"]],
        ["step-2", ["src/core.ts", "test/core.test.ts"]],
        ["step-3", ["src/ui.tsx"]],
        ["skim", ["package-lock.json"]],
      ],
    )
    assert.equal(steps.at(-1)!.explanation, "Dependency bump.")
    const all = steps.flatMap((step) => step.files)
    assert.equal(new Set(all).size, all.length)
    assert.deepEqual([...all].sort(), [...changed].sort())
  })

  test("auto-skim files stay in Skim even if the model puts them in a step", () => {
    const steps = normalizeSteps({ steps: [{ title: "Deps", files: ["package-lock.json", "src/core.ts"] }] }, changed)
    assert.deepEqual(steps[0]!.files, ["src/core.ts"])
    assert.deepEqual(steps.find((step) => step.skim)!.files, ["package-lock.json"])
  })

  test("drops invented paths and empty steps, tolerates diff prefixes", () => {
    const steps = normalizeSteps(
      {
        steps: [
          { title: "Ghost", files: ["src/nope.ts"] },
          { title: "Prefixed", files: ["b/src/core.ts", "./src/ui.tsx"] },
        ],
      },
      changed,
    )
    assert.equal(steps[0]!.title, "Prefixed")
    assert.deepEqual(steps[0]!.files, ["src/core.ts", "src/ui.tsx"])
  })

  test("files the model leaves out go to Other changes", () => {
    const steps = normalizeSteps({ steps: [{ title: "Core", files: ["src/core.ts"] }] }, changed)
    const other = steps.find((step) => step.id === "other")!
    assert.deepEqual(other.files, ["src/types.ts", "src/ui.tsx", "test/core.test.ts"])
    assert.equal(steps.at(-1)!.id, "skim")
  })

  test("garbage shapes don't throw", () => {
    const steps = normalizeSteps({ steps: "nope", skim: 4 } as never, ["a.ts"])
    assert.deepEqual(
      steps.map((step) => step.id),
      ["other"],
    )
  })
})

describe("checkSteps", () => {
  const changed = ["a.ts", "b.ts", "c.ts", "yarn.lock"]
  test("accepts a reply that places most files", () => {
    const steps = normalizeSteps({ steps: [{ title: "A", files: ["a.ts", "b.ts"] }] }, changed)
    assert.equal(checkSteps(steps, changed), undefined)
  })
  test("rejects a reply that placed nothing or under half", () => {
    assert.match(checkSteps(normalizeSteps({ steps: [] }, changed), changed)!, /no step listed/)
    const thin = normalizeSteps({ steps: [{ title: "A", files: ["a.ts"] }] }, changed)
    assert.match(checkSteps(thin, changed)!, /more than half/)
  })
  test("a change that is only lockfiles needs no steps", () => {
    assert.equal(checkSteps(normalizeSteps({}, ["yarn.lock"]), ["yarn.lock"]), undefined)
  })
})

test("parseModel and stepOf", () => {
  assert.deepEqual(parseModel("anthropic/claude-haiku-5-5"), { providerID: "anthropic", id: "claude-haiku-5-5" })
  assert.deepEqual(parseModel("openrouter/meta/llama"), { providerID: "openrouter", id: "meta/llama" })
  assert.equal(parseModel(""), undefined)
  assert.equal(parseModel("nomodel"), undefined)
  const guide: Guide = {
    version: 1,
    head: "abc",
    model: null,
    createdAt: 0,
    steps: normalizeSteps({ steps: [{ title: "A", files: ["a.ts"] }] }, ["a.ts", "yarn.lock"]),
  }
  assert.equal(stepOf(guide, "yarn.lock")!.id, "skim")
  assert.equal(stepOf(guide, "zzz"), undefined)
})

describe("review progress", () => {
  const step = { id: "step-1", title: "A", explanation: "", files: ["a.ts", "b.ts"], skim: false }

  test("stepCheckState reflects the step's files", () => {
    assert.equal(stepCheckState(step, new Set()), "unchecked")
    assert.equal(stepCheckState(step, new Set(["a.ts", "other.ts"])), "mixed")
    assert.equal(stepCheckState(step, new Set(["a.ts", "b.ts"])), "checked")
  })

  test("applyReviewed adds without duplicates and removes", () => {
    assert.deepEqual(applyReviewed(["a.ts"], ["b.ts", "a.ts", "b.ts"], true), ["a.ts", "b.ts"])
    assert.deepEqual(applyReviewed(["a.ts", "b.ts", "c.ts"], ["a.ts", "c.ts"], false), ["b.ts"])
    assert.deepEqual(applyReviewed([], ["x.ts"], false), [])
  })

  test("recordReviewed checks off the current diff and reviewedAt matches only that diff", () => {
    const v1 = new Map([["a.ts", "1:2"], ["b.ts", "3:4"]])
    const log = recordReviewed({}, v1, ["a.ts", "b.ts"], true)
    assert.deepEqual(reviewedAt(log, v1), ["a.ts", "b.ts"])
    // b.ts changed in a later commit: only it is unchecked.
    assert.deepEqual(reviewedAt(log, new Map([["a.ts", "1:2"], ["b.ts", "3:5"]])), ["a.ts"])
  })

  test("recordReviewed keeps earlier diffs, newest first and capped", () => {
    let log = {}
    for (let i = 0; i < MAX_FINGERPRINTS + 2; i++) log = recordReviewed(log, new Map([["a.ts", `-:${i}`]]), ["a.ts"], true)
    const prints = reviewLog(log)["a.ts"]!
    assert.equal(prints.length, MAX_FINGERPRINTS)
    assert.equal(prints[0], `-:${MAX_FINGERPRINTS + 1}`)
    // Re-checking an older diff moves it to the front instead of duplicating it.
    log = recordReviewed(log, new Map([["a.ts", "-:5"]]), ["a.ts"], true)
    assert.deepEqual(reviewLog(log)["a.ts"]!.slice(0, 2), ["-:5", `-:${MAX_FINGERPRINTS + 1}`])
  })

  test("recordReviewed clears only the current diff and ignores files outside it", () => {
    let log = recordReviewed({}, new Map([["a.ts", "1:2"]]), ["a.ts"], true)
    log = recordReviewed(log, new Map([["a.ts", "1:3"]]), ["a.ts"], true)
    log = recordReviewed(log, new Map([["a.ts", "1:3"]]), ["a.ts", "gone.ts"], false)
    assert.deepEqual(reviewLog(log), { "a.ts": ["1:2"] })
    log = recordReviewed(log, new Map([["a.ts", "1:2"]]), ["a.ts"], false)
    assert.deepEqual(reviewLog(log), {})
  })

  test("reviewLog drops malformed entries", () => {
    assert.deepEqual(reviewLog({ "a.ts": ["1:2", 3], "b.ts": "x", "c.ts": [] }), { "a.ts": ["1:2"] })
    assert.deepEqual(reviewLog(["a.ts"]), {})
    assert.deepEqual(reviewLog(null), {})
  })

  test("reviewedList keeps only strings", () => {
    assert.deepEqual(reviewedList(["a.ts", 1, null, "b.ts"]), ["a.ts", "b.ts"])
    assert.deepEqual(reviewedList(undefined), [])
    assert.deepEqual(reviewedList({ a: 1 }), [])
  })
})

test("isSha accepts only full commit SHAs", () => {
  assert.equal(isSha("a".repeat(40)), true)
  assert.equal(isSha("0123456789abcdef".repeat(4)), true)
  assert.equal(isSha("abc1234"), false)
  assert.equal(isSha("../" + "a".repeat(40)), false)
  assert.equal(isSha(undefined), false)
})
