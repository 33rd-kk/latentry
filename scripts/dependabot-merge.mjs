// Merges Dependabot's pull requests once they are safe to merge, and labels
// the ones that need a person instead. Run by .github/workflows/dependabot-merge.yml
// with the workflow's token; nothing to install.
//
// A pull request is merged (squashed, as by hand) only when all of this holds:
//   - Dependabot opened it, from this repository, and every commit on it is
//     Dependabot's (nobody pushed to it);
//   - no update in it is a major one (AUTO_MERGE_MAJOR=true allows them);
//   - every check on its last commit finished as success, skipped or neutral
//     (a failed, cancelled or timed-out check holds it);
//   - GitHub can merge it without a conflict;
//   - main has not changed any of its files since it was made, so what its
//     checks tested is what lands on main.
// Otherwise it gets the label "dependabot: needs attention" and one comment
// (updated in place, never repeated) that says why. Once it merges or no
// longer needs a person, the label comes off.
//
// PR=<number> handles that pull request; empty handles every open one from
// Dependabot. WAIT=true first waits for its checks to finish (on a pull
// request event); otherwise one with checks still running is left for later.

const { GITHUB_TOKEN, GITHUB_REPOSITORY, PR = "", WAIT = "false", AUTO_MERGE_MAJOR = "false" } = process.env;

const BOT = "dependabot[bot]";
const LABEL = "dependabot: needs attention";
const MARKER = "<!-- dependabot-merge -->";
// The workflow's own job, which never judges itself.
const SELF = "dependabot-merge";
const PASSED = new Set(["success", "skipped", "neutral"]);
const WAIT_LIMIT_MS = 100 * 60_000;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function api(path, { method = "GET", body, allow = [] } = {}) {
  const url = path.startsWith("https://") ? path : `https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok && !allow.includes(res.status)) {
    throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  }
  if (res.status === 204 || !res.ok) return { status: res.status };
  return res.json();
}

// The updates Dependabot lists in its commit message, in the block that
// dependabot/fetch-metadata reads too:
//   - dependency-name: next
//     dependency-version: 16.5.3
//     update-type: version-update:semver-patch
// YAML may quote a value ("@types/node", '14.0').
function updatesIn(message) {
  const block = message.match(/^updated-dependencies:\n([\s\S]*?)^\.\.\.$/m)?.[1] ?? "";
  const field = (entry, key) =>
    (entry.match(new RegExp(`${key}: *(.+)`))?.[1] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
  return block
    .split(/^- /m)
    .filter((entry) => entry.includes("dependency-name:"))
    .map((entry) => ({
      name: field(entry, "dependency-name"),
      version: field(entry, "dependency-version"),
      type: field(entry, "update-type").replace(/^version-update:semver-/, ""),
    }));
}

async function checksOn(sha) {
  const { check_runs: runs } = await api(`/commits/${sha}/check-runs?per_page=100`);
  return runs.filter((run) => run.name !== SELF);
}

// Waits until every check on the commit has finished: at least one has
// started, none is queued or running, and the count held for a minute (a
// workflow can add its checks a little after the others).
async function finishedChecks(sha) {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  await sleep(2 * 60_000);
  let seen = -1;
  for (;;) {
    const runs = await checksOn(sha);
    const running = runs.some((run) => run.status !== "completed");
    if (runs.length > 0 && !running && runs.length === seen) return runs;
    if (Date.now() > deadline) return runs;
    seen = running ? -1 : runs.length;
    await sleep(60_000);
  }
}

// GitHub works out whether a pull request merges cleanly in the background,
// so `mergeable` can be null for a moment after a change.
async function freshPull(number) {
  for (let tries = 0; ; tries++) {
    const pull = await api(`/pulls/${number}`);
    if (pull.mergeable !== null || pull.state !== "open" || tries === 5) return pull;
    await sleep(10_000);
  }
}

async function filesOf(number) {
  const files = await api(`/pulls/${number}/files?per_page=100`);
  return files.map((file) => file.filename);
}

// Why the pull request needs a person, or [] when it can merge. "wait" when
// its checks have not finished and this run is not the one waiting for them.
async function judge(pull, runs) {
  const reasons = [];

  const commits = await api(`/pulls/${pull.number}/commits?per_page=100`);
  if (commits.some((commit) => commit.author?.login !== BOT)) {
    reasons.push("Someone other than Dependabot pushed to it, so it is left to a person.");
  }

  const head = commits.at(-1);
  const updates = updatesIn(head?.commit.message ?? "");
  if (updates.length === 0) {
    reasons.push("Its commit message lists no updates (no `updated-dependencies` block), so the kind of update is unknown.");
  }
  const majors = updates.filter((update) => update.type === "major");
  if (majors.length > 0 && AUTO_MERGE_MAJOR !== "true") {
    const list = majors.map((update) => `\`${update.name}\` ${update.version}`).join(", ");
    reasons.push(`A major update, which may break things: ${list}.`);
  }

  if (runs.some((run) => run.status !== "completed")) {
    if (WAIT !== "true") return "wait";
    reasons.push("Its checks were still running after 100 minutes.");
  }
  if (runs.length === 0) {
    if (WAIT !== "true") return "wait";
    reasons.push("No checks ran on it.");
  }
  const failed = runs.filter((run) => run.status === "completed" && !PASSED.has(run.conclusion));
  if (failed.length > 0) {
    const list = failed.map((run) => `${run.name} (${run.conclusion})`).join(", ");
    reasons.push(`Checks that did not pass: ${list}.`);
  }

  if (pull.mergeable === false) {
    reasons.push("It conflicts with main. Dependabot usually rebases it by itself; if not, comment `@dependabot rebase`.");
  } else if (pull.mergeable === null) {
    reasons.push("GitHub has not worked out whether it merges cleanly with main.");
  }

  // Main may have moved on since the pull request was made. If main changed
  // any of the same files, its checks tested something other than what would
  // land, so it waits for a rebase instead.
  const compare = await api(`/compare/${pull.base.ref}...${pull.head.sha}`);
  if (compare.behind_by > 0) {
    const since = await api(`/compare/${compare.merge_base_commit.sha}...${pull.base.ref}`);
    const changedOnMain = new Set((since.files ?? []).map((file) => file.filename));
    const overlap = (await filesOf(pull.number)).filter((file) => changedOnMain.has(file));
    if (overlap.length > 0 || (since.files ?? []).length >= 300) {
      const list = overlap.map((file) => `\`${file}\``).join(", ") || "too many files to compare";
      reasons.push(`Main has changed the same files since it was made (${list}), so its checks did not test what would be merged. Comment \`@dependabot rebase\` to bring it up to date.`);
    }
  }

  return reasons;
}

async function ensureLabel() {
  const found = await api(`/labels/${encodeURIComponent(LABEL)}`, { allow: [404] });
  if (found.status === 404) {
    await api("/labels", {
      method: "POST",
      body: { name: LABEL, color: "d93f0b", description: "A Dependabot pull request that was not merged by itself" },
      allow: [422],
    });
  }
}

async function ownComment(number) {
  const comments = await api(`/issues/${number}/comments?per_page=100`);
  return comments.find((comment) => comment.body?.startsWith(MARKER));
}

async function flag(pull, reasons) {
  await ensureLabel();
  await api(`/issues/${pull.number}/labels`, { method: "POST", body: { labels: [LABEL] } });
  const body = [
    MARKER,
    `This pull request was not merged by itself (checked at ${pull.head.sha.slice(0, 7)}):`,
    "",
    ...reasons.map((reason) => `- ${reason}`),
    "",
    "It is checked again when Dependabot updates it, and every six hours.",
  ].join("\n");
  const existing = await ownComment(pull.number);
  if (existing?.body === body) return;
  if (existing) {
    await api(`/issues/comments/${existing.id}`, { method: "PATCH", body: { body } });
  } else {
    await api(`/issues/${pull.number}/comments`, { method: "POST", body: { body } });
  }
}

async function unflag(pull) {
  if (pull.labels.some((label) => label.name === LABEL)) {
    await api(`/issues/${pull.number}/labels/${encodeURIComponent(LABEL)}`, { method: "DELETE", allow: [404] });
  }
}

// A merge by the workflow's token starts no workflow on main, so the checks
// that run only on main are started by hand: macOS CI, and the docs site
// when the docs' own packages changed.
async function afterMerge(pull) {
  const files = await filesOf(pull.number);
  const workflows = ["ci-macos.yml"];
  if (files.some((file) => file.startsWith("docs/") || file === "mkdocs.yml")) workflows.push("docs.yml");
  for (const workflow of workflows) {
    const res = await api(`/actions/workflows/${workflow}/dispatches`, {
      method: "POST",
      body: { ref: pull.base.ref },
      allow: [403, 404, 422],
    });
    if (res.status && res.status !== 204) console.log(`::warning::Could not start ${workflow} on ${pull.base.ref} (${res.status}).`);
  }
}

async function handle(number) {
  let pull = await freshPull(number);
  if (pull.state !== "open" || pull.draft || pull.user.login !== BOT || pull.head.repo?.full_name !== GITHUB_REPOSITORY) {
    console.log(`#${number}: not an open Dependabot pull request, skipped.`);
    return;
  }
  const sha = pull.head.sha;
  const runs = WAIT === "true" ? await finishedChecks(sha) : await checksOn(sha);
  pull = await freshPull(number);
  if (pull.head.sha !== sha || pull.state !== "open") {
    console.log(`#${number}: changed while its checks ran; the next run handles it.`);
    return;
  }

  const verdict = await judge(pull, runs);
  if (verdict === "wait") {
    console.log(`#${number}: checks still running, left for later.`);
    return;
  }
  if (verdict.length > 0) {
    console.log(`#${number}: needs attention:\n  ${verdict.join("\n  ")}`);
    await flag(pull, verdict);
    return;
  }

  // `sha` makes GitHub refuse the merge if anything was pushed since.
  const merged = await api(`/pulls/${number}/merge`, {
    method: "PUT",
    body: { merge_method: "squash", sha, commit_title: `${pull.title} (#${number})` },
    allow: [405, 409, 422],
  });
  if (merged.merged) {
    console.log(`#${number}: merged.`);
    await unflag(pull);
    await afterMerge(pull);
  } else {
    const message = merged.status ? `GitHub refused the merge (${merged.status}).` : "GitHub refused the merge.";
    console.log(`#${number}: ${message}`);
    await flag(pull, [message]);
  }
}

async function main() {
  if (PR.trim()) {
    await handle(Number(PR));
    return;
  }
  const pulls = await api("/pulls?state=open&per_page=100");
  for (const pull of pulls.filter((open) => open.user.login === BOT)) {
    await handle(pull.number);
  }
}

await main();
