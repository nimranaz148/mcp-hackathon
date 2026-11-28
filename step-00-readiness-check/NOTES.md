# Step 00: Readiness Check — My Results

> My notes for Step 00. The step's `README.md` belongs to the bootcamp, so it stays untouched; everything I record goes here.

## Setup

| Item | Status |
| --- | --- |
| Fork of `panaversity/learn-mcp` | <https://github.com/nimranaz148/mcp-hackathon> (fork, renamed to `mcp-hackathon`; `origin` points here) |
| Cloned locally | Yes, with `git clone` (GitHub Desktop is not installed, so I do the Git work in a terminal) — `main`, at commit `1714173 add mcp story`, upstream `origin/main` |
| Coding agent used for this bootcamp | An AI coding agent on the local clone (Claude project not used: the free plan has no projects) |
| Agent told never to commit or push | Yes; I commit, tag and push in GitHub Desktop myself |
| Bootcamp skills (`build-mcp-server`, `build-mcp-app`, `build-mcpb`) available to the agent | Yes — all three are loaded as skills |

## Tool versions

Recorded on 2026-11-28 with `node --version`, `npm --version`, `git --version` and `npx wrangler --version`.

| Tool | Version | Notes |
| --- | --- | --- |
| Node.js | v24.22.3 | ✅ Managed by nvm-windows 1.2.2 (Node 24 is the active version) |
| npm | 11.19.1 | ✅ Comes with Node 24.22.3 |
| Git | 2.43.0.windows.1 | ✅ |
| Wrangler | 4.169.0 | ✅ First run downloads it with `npx`; say `y` when it asks `Ok to proceed?` |

## Node versions (nvm-windows)

Node is managed with [nvm-windows](https://github.com/coreybutler/nvm-windows) (v1.2.2), installed with `winget install --id CoreyButler.NVMforWindows -e`. The old winget package `OpenJS.NodeJS.22` was uninstalled first so the two would not fight over `PATH`.

| Setting | Value |
| --- | --- |
| `NVM_HOME` | `C:\Users\USER\AppData\Local\nvm` |
| `NVM_SYMLINK` | `C:\nvm4w\nodejs` (currently points at `...\nvm\v24.22.3`) |
| Installed versions | `24.22.3` (active), `22.18.0` |

Useful commands (**run the terminal as administrator**, because `nvm use` rewrites the symlink):

```powershell
nvm list          # installed versions, * marks the active one
nvm install 24    # install the latest 24.x
nvm use 24.22.3   # switch; this is also how the default is set, since the symlink persists
nvm use 22.18.0   # go back if a project ever needs the old line
```

nvm-windows has no `nvm alias default`: whichever version `nvm use` last selected stays the default, so Node 24.22.3 is the default now.

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | ⏳ In progress — commit, tag and push still to do (commands below) | A **diff** is the line-by-line change between the last commit and my working folder; I read it before accepting, because a commit is what reaches GitHub. A **tag** is a fixed name for one commit (`step-NN-done`), so a grader can find exactly the state I finished a step in. `origin` is the remote my fork is pushed to (`https://github.com/nimranaz148/mcp-hackathon.git`). |
| 2. The terminal | ✅ Passed | `node`, `npm`, `git` and `npx wrangler` all print a version, and Node is 24.22.3 (24 or later). Environment variables: `$env:STOCKROOM_ENV = "dev"` then `echo $env:STOCKROOM_ENV` prints `dev`; a **new** terminal window prints nothing, because a variable lives only in the shell process that set it (and its children), so a new window starts with a fresh environment. |
| 3. Reading TypeScript | ✅ Passed | (1) `{ ok: false, message: "sku and a positive whole quantity are required" }` — `safeParse` fails on `quantity: 2.5` because the schema demands a whole number (`.int()`), so no request is sent. (2) There is an `await` before `fetch` because `fetch` returns a **promise**; `await` waits for the response before the next line reads it. (3) A 404 returns `{ ok: false, message: "Stock service answered 404" }`, because `res.ok` is false for any status outside 200–299. |
| 4. HTTP, JSON and APIs | ✅ Passed | `curl -i https://api.github.com/repos/panaversity/learn-mcp` answered `HTTP/1.1 200 OK` (200 = it worked), `Content-Type: application/json; charset=utf-8` (the body is JSON), and `"default_branch": "main"`. A repo that didn't exist would answer `404 Not Found`. `Authorization: Bearer <token>` is how a client proves who it is without putting the key in the URL. |
| 5. SQL basics | ✅ Passed | One row: `Karachi Foods \| 500`. `WHERE o.total > 100` runs **before** grouping, so order 12 (total 50) is dropped and Lahore Traders has no rows left, so it disappears. `customers.id` is the **primary key** and `orders.customer_id` is a **foreign key** pointing at it. |
| 6. Keeping secrets safe | ✅ Passed | `.gitignore` line 11–13 ignores `.dev.vars` and `.dev.vars.*` but keeps `.dev.vars.example`, so placeholders are committed and real values never are. Locally a Worker reads `NEON_URL` from `.dev.vars`; in production from `wrangler secret put NEON_URL`. After leaking a real key the first step is to **rotate it** (make a new key, revoke the old), because the fork is public and the key may already be copied. |
| 7. Working with Claude in a Claude project | ⚠️ Partly — done in an AI coding agent instead of a Claude project | The project threads in the README need a paid Claude plan, so I run the same test in my agent on the local clone: the "never commit or push" rule is in the first message, the agent proposes a plan before editing, I approve or refuse each command, and `git log` shows no commit I didn't make. I also asked which deployment model fits a server that Claude and ChatGPT reach over the internet — a **remote server over HTTP** (Streamable HTTP at `/mcp`), which is what every step here builds. |

## Gaps to close before Step 01

- [x] **Node.js 24 or later**: upgraded from v22.18.0 to v24.22.3 with nvm-windows on 2026-11-28. Node 22 is still installed under nvm but is not active.
- [x] Seven checks answered and recorded above.
- [ ] **Check 1 and the submission checklist**: commit `NOTES.md` with the summary `step-00: readiness check`, tag it `step-00-done`, push both to my fork, then confirm they appear on my fork's GitHub page (commands in the next section).
- [ ] **Check 7**: either keep the agent-based equivalent (my setup) or, if a Claude plan with projects becomes available, redo it in a project and update this row.

## Commit, tag and push without GitHub Desktop

The bootcamp assumes GitHub Desktop. It is not installed here, so I use plain `git` in a terminal — same steps, same result. Run these from inside the cloned repo folder (`cd path/to/mcp-hackathon`).

The repo's Git identity is already set (`nimranaz148` / the GitHub `noreply` address), and `origin/main` is already the upstream branch.

```bash
# 1. See what is new
git status

# 2. Stage the file, then read the staged change before you keep it
#    (git diff alone shows nothing for a brand-new file, so stage first)
git add step-00-readiness-check/NOTES.md
git diff --cached -- step-00-readiness-check/NOTES.md

# 3. Commit it to main
git commit -m "step-00: readiness check"

# 4. Tag that commit (this replaces History → right-click → Create Tag…)
git tag step-00-done

# 5. Push the commit and the tag (this replaces Push origin)
git push origin main
git push origin step-00-done

# 6. Confirm both landed
git log --oneline -3
git tag -l
git show --stat step-00-done
```

Two things that catch people out:

- `git push` on its own does **not** send tags. The tag needs its own `git push origin step-00-done` (or `git push --follow-tags` right after the commit).
- The tag must sit on the **step's last commit** — here the commit you just made — because that is the state the grader reviews. If you commit again later, move the tag: `git tag -f step-00-done` then `git push origin step-00-done --force`.

After pushing, open <https://github.com/nimranaz148/mcp-hackathon/commits/main> for the commit and <https://github.com/nimranaz148/mcp-hackathon/tags> for the tag. Seeing both is check 1's pass condition.

For every later step the pattern is the same, with the step's number in the tag: `git tag step-01-done`, `git push origin step-01-done`, and so on.

## Notes

### Windows equivalents

The README shows macOS commands; on Windows I used `curl.exe` in PowerShell (plain `curl` is an alias for `Invoke-WebRequest`) and `$env:NAME = "value"` instead of `export NAME=value`.

### Why check 3 matters more than it looks

The three questions in check 3 are the three things every tool in this bootcamp does: validate the input with a schema, call something over HTTP with `await`, and turn a bad status code into a readable message instead of a crash.

### Never in the agent's sight

Secrets do not go into the chat, into code, or into a commit. A rule in a prompt is not a permission, so I approve commands one at a time and keep only bootcamp (test-mode) accounts on this machine.
