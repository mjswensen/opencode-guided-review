import { execFile } from "node:child_process"
import { fingerprint } from "./guide.ts"

/** Runs git in `cwd` and resolves with stdout, or null when git fails. Pathspecs are always literal. */
function git(cwd: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_LITERAL_PATHSPECS: "1" } },
      (error, stdout) => resolve(error ? null : stdout),
    )
  })
}

/** The best common ancestor of `base` and `head`, or null when there is none. */
export async function mergeBase(cwd: string, base: string, head: string): Promise<string | null> {
  const out = await git(cwd, ["merge-base", base, head])
  return out?.trim() || null
}

/** Paths per ls-tree call, to stay well under the OS argument limit. */
const CHUNK = 500

/** The object ID of each of `files` (repository-relative paths) at `rev`. Missing files are absent from the map. */
export async function blobs(cwd: string, rev: string, files: readonly string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  for (let start = 0; start < files.length; start += CHUNK) {
    const chunk = files.slice(start, start + CHUNK)
    const out = await git(cwd, ["ls-tree", "-z", "--full-tree", rev, "--", ...chunk])
    if (out === null) throw new Error(`git ls-tree failed for ${rev}`)
    for (const entry of out.split("\0")) {
      // <mode> SP <type> SP <object> TAB <path>
      const tab = entry.indexOf("\t")
      if (tab === -1) continue
      const object = entry.slice(0, tab).split(" ")[2]
      if (object) result.set(entry.slice(tab + 1), object)
    }
  }
  return result
}

/**
 * The fingerprint of each file's branch diff at `head`: its blob at the merge base with `base`
 * and its blob at `head`. Without a base (or a merge base), only the head side counts, marked `?`.
 * With one, files absent on both sides are not in the diff and get no fingerprint.
 */
export async function fingerprints(
  cwd: string,
  base: string | undefined,
  head: string,
  files: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(files)]
  const ancestor = base ? await mergeBase(cwd, base, head) : null
  const [before, after] = await Promise.all([
    ancestor ? blobs(cwd, ancestor, unique) : new Map<string, string>(),
    blobs(cwd, head, unique),
  ])
  const result = new Map<string, string>()
  for (const file of unique) {
    const now = after.get(file)
    if (!ancestor) {
      result.set(file, fingerprint("?", now))
      continue
    }
    const was = before.get(file)
    if (was || now) result.set(file, fingerprint(was, now))
  }
  return result
}
