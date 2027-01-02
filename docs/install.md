# Install Issuemill

One path from a clean Linux machine to the first run. Each step is a command to paste or a click.
It was tried on Ubuntu 24.04; any distribution with systemd 254 or later works the same.

You end with the stack running, you signed in as its one administrator, one project of yours
added and a dry run that shows which issue the engine would start first.

**You need:**

- a Linux user with `sudo` and systemd 254 or later (`systemctl --version`);
- a Claude subscription, for Claude Code;
- a GitHub account that owns the repositories Issuemill will work on.

[The reference installation guide](homelab.md) shows the owner's own installation, with a domain,
backups and Traefik shared with other projects. Read it as an example, not as the path.

## 1. Install the tools

Docker with Compose, Deno, the GitHub CLI and Claude Code. The first line installs what the
downloads need:

```sh
sudo apt-get update && sudo apt-get install -y curl git unzip
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
curl -fsSL https://deno.land/install.sh | sh -s -- -y
curl -fsSL https://bun.sh/install | bash -s "bun-v1.5.0"
curl -fsSL https://claude.ai/install.sh | bash
sudo mkdir -p -m 755 /etc/apt/keyrings
curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg > /dev/null
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  | sudo tee /etc/apt/sources.list.d/github-cli.list > /dev/null
sudo apt-get update && sudo apt-get install -y gh
```

On another distribution, install `curl`, `git` and `unzip` with its package manager, and `gh` from
its own package ([cli.github.com](https://cli.github.com)). Log out and back in, so your shell has
the `docker` group and `deno`, `bun` and `claude` on its `PATH`. Let your user's services run while
you are logged out:

```sh
sudo loginctl enable-linger "$USER"
```

Check: `docker compose version`, `deno --version`, `bun --version` (printing `1.5.0`),
`gh --version` and `claude --version` each print a version.

## 2. Get the code and make the env file

```sh
git clone https://github.com/neatsoft-dev/issuemill.git ~/issuemill
cd ~/issuemill
echo issuemill | deno task init
```

`init` writes `infra/envs/.env` with fresh secrets. Open it and set these:

| Setting                       | Value                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| `ENV`                         | `prod`                                                                             |
| `DOMAIN`                      | `issuemill.localhost` on this machine, or your domain ([a real domain with Let's Encrypt](deploy.md)) |
| `ADMIN_DOMAIN`                | `admin.issuemill.localhost`, or `admin.` and your domain                           |
| `SIGN_UP`                     | `invite`, so nobody else can make an account                                       |
| `COMPOSE_PROFILES`            | `files`                                                                            |
| `DB_PASS`                     | the output of `openssl rand -hex 24`                                               |
| `DB_HOST_PORT`                | `127.0.0.1:5442`: the systemd units reach Postgres there                           |
| `ENGINE_OWNER`                | your GitHub login: only your issues are queued and only your PRs merge             |
| `ENGINE_CODE_ROOT`            | an absolute folder for the checkouts, such as `/home/you/code`                     |
| `ENGINE_TOOLING_REPOS`        | empty, or your `owner/repo` repositories of tooling fixes, comma-separated         |
| `ENGINE_TIME_ZONE`            | your IANA zone, such as `Europe/Berlin`; UTC when empty                            |
| `ENGINE_WOODPECKER_URL`       | empty, or your Woodpecker CI's https origin, such as `https://ci.example.com`      |
| `ENGINE_SQLITE_PATH`          | empty, unless an old engine runs here: its SQLite file, an absolute path           |

Every engine setting is explained in [the engine runs guide](engine-runs.md#the-installation).

## 3. Start the stack

```sh
deno task proxy:start
deno task compose up -d --build
```

The first build takes several minutes. Check: `curl -k https://issuemill.localhost/api/health`
answers `ok`.

## 4. Make your account

Sign-up is closed, so make the administrator account from the shell. Type a password of 8 to 50
characters twice when asked:

```sh
deno task compose exec worker deno task operator:create you@example.com
```

## 5. Sign in and turn on two-factor

1. Open `https://issuemill.localhost` in a browser on this machine. The certificate is Traefik's
   own, so accept the warning once. From another machine, forward the port first,
   `sudo ssh -L 443:127.0.0.1:443 you@this-machine`, and open the same address there: the API
   refuses an address with another port. That ssh runs as root, so it uses root's SSH keys; pass
   yours with `-i ~/.ssh/<key>` if root has none.
2. Sign in with the address and password from step 4.
3. Open **Profile**, then **Two-factor sign-in**, and choose **Turn on**. Scan the code with an
   authenticator app and type its code.

Adding a project and changing settings in the app need the second factor.

## 6. Sign in to Claude Code

From the repository root, install the launcher as the engine user. Replace `personal` with
the project's account name.

```sh
install -Dm755 infra/bin/claude-as-launcher "$HOME/.local/bin/claude-as"
"$HOME/.local/bin/claude-as" personal --setup
```

Follow Claude Code's sign-in instructions. At the launcher's prompt, paste the setup token
and press Enter. The paste stays hidden. Only you can read the saved token in
`~/.config/claude-<name>/token`. Runs, usage pings and review dry runs use this named
launcher automatically. See [Accounts](engine-runs.md#accounts) for API keys.

## 7. Give it a GitHub token

Make a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)
for your account, limited to the repositories Issuemill will work on (the projects and any
`ENGINE_TOOLING_REPOS`), with these permissions and nothing more. Pick an expiry you will
remember: when it runs out, the engine's GitHub calls fail with 403 until you make a new token
and repeat this step.

| Permission      | Access         | What uses it                                                   |
| --------------- | -------------- | -------------------------------------------------------------- |
| Metadata        | Read           | Required by GitHub                                             |
| Contents        | Read and write | Cloning, pushing branches, merging, tags                       |
| Issues          | Read and write | The queue, labels, comments, milestones, filed issues          |
| Pull requests   | Read and write | Opening, editing, commenting and merging PRs                   |
| Commit statuses | Read           | Required checks of a commit                                    |
| Checks          | Read           | `gh pr checks` on GitHub Actions checks                        |
| Actions         | Read and write | Rerunning a failed GitHub Actions run                          |
| Workflows       | Read and write | Only if a run may change files in `.github/workflows`          |

Then sign `gh` in with it, let `git` use it, and write the copy the systemd units read:

```sh
gh auth login --with-token   # paste the token, then Enter and Ctrl-D
gh auth setup-git
mkdir -p ~/.config/issuemill
(umask 077 && printf 'GH_TOKEN=%s\n' "$(gh auth token)" > ~/.config/issuemill/github.env)
```

Runs and units both sign `gh` in from `github.env`, and use `gh`'s own login without it
([GitHub sign-in after a reboot](homelab-engine-jobs.md#github-sign-in-after-a-reboot)). Write the
file again after each `gh auth login`. If `gh` hangs or answers `HTTP 401`, see
[When the keyring locks during a run](homelab-engine-jobs.md#when-the-keyring-locks-during-a-run).

## 8. Clone your first project

Pick one repository you own and clone it into the code folder from step 2, under its own name:

```sh
mkdir -p ~/code
git clone https://github.com/you/shop.git ~/code/shop
```

Give it the labels the queue reads. With `--force`, a label the repository has already is updated
instead of failing the loop:

```sh
cd ~/code/shop
for label in p1-critical p1-tooling p2-high p3-medium p4-low p5-someday \
  in-progress needs-decision blocked manual bug enhancement; do
  gh label create "$label" --force
done
cd ~/issuemill
```

Put a priority label, such as `p2-high`, on each issue you want worked on
([what the queue reads](queue-inputs.md#what-it-reads)).

## 9. Start the systemd units

The mirror records your checkouts for "Add project" every 5 minutes, and the dispatcher runs the
engine's passes ([the engine dispatcher](homelab-engine-jobs.md#the-engine-dispatcher)). Link
them from the checkout, so they find it by their own path:

```sh
for unit in engine-mirror.service engine-mirror.timer engine-dispatcher.service \
  engine-dispatcher-failed.service engine-failed@.service; do
  systemctl --user link "$PWD/infra/systemd/issuemill-$unit"
done
systemctl --user enable --now issuemill-engine-mirror.timer
systemctl --user start issuemill-engine-mirror.service
systemctl --user enable --now issuemill-engine-dispatcher.service
```

Check: `journalctl --user -u issuemill-engine-mirror -n 5` shows
`"msg":"engine-mirror checkouts","checkouts":1`. A fresh installation has no old engine and leaves
`ENGINE_SQLITE_PATH` empty, so the line before it says `engine-mirror skipped`. Through `su` or
`sudo`, set `XDG_RUNTIME_DIR=/run/user/$(id -u)` first, or `systemctl --user` cannot reach your
session.

## 10. Put the account in a group

Each project runs on an account of its own group ([account groups](engine-projects.md#groups)).
The dispatcher records the account from step 6 on its first pass; then:

```sh
export DB_HOST=127.0.0.1 DB_PORT=5442
deno task engine:settings group create Personal
deno task engine:settings group move-account personal Personal
```

Without it, "Add project" answers that the account belongs to no group.

## 11. Add the project

In the app, open **Projects**, choose **Add project**, type the repository's name (`shop`), pick
the account `personal` and choose **Add project** again.

## 12. Set its limits

From `~/issuemill`, with `DB_HOST` and `DB_PORT` from step 10:

```sh
deno task engine:settings set lead-limit 1 --project shop
deno task engine:settings set checks "ci/test" --project shop   # your CI's check names, or off
deno task engine:settings
```

Merging stays off on a new project: a run opens PRs and you merge them. Once you trust it, turn on
merge on green with `set merge-on-green on --project shop`
([merge on green](queue-merge.md#merge-on-green)). The ceiling (one lead at a time) and the
group's daily limit ($10) are the defaults; change them on **Limits** or with `set ceiling` and
`set group-limit <dollars> --group Personal`.

**Recommended:** protect the project's default branch on GitHub, so nothing lands without a PR
and green checks. In the repository, open **Settings**, **Rules**, **Rulesets**, **New branch
ruleset**; target the default branch, turn on **Require a pull request before merging** and
**Require status checks to pass** with the checks above, and choose **Create**.

## 13. Dry run, then go live

A project starts in shadow mode: the engine only records what it would start. Stop the
dispatcher, so setting the project live starts nothing yet, and ask what a pass would decide. From
`~/issuemill`, with `DB_HOST` and `DB_PORT` from step 10:

```sh
systemctl --user stop issuemill-engine-dispatcher.service
deno task engine:settings set live on --project shop
deno task engine:tick --dry-run
```

It prints one JSON line and writes nothing ([dry-run output](queue-dispatch.md#dry-run)). Its
`decisions` should hold a `start` of one of your issues, such as `you/shop#4`, with the reason
`next in the queue`. Not what you expected → `set live off --project
shop`, fix the labels or limits, and run it again.

When it looks right, start the dispatcher. Its next pass starts the first lead run:

```sh
systemctl --user start issuemill-engine-dispatcher.service
```

Follow it on **Now** in the app.

## Something went wrong

- **Permission denied on `docker`:** you did not log out and back in after step 1, so your shell
  does not have the `docker` group yet. Log out and back in, or run `newgrp docker` in the current
  shell, then repeat the command.
- **`systemctl --user` fails to connect:** through `su` or `sudo`, your session environment is
  missing. Set `export XDG_RUNTIME_DIR=/run/user/$(id -u)` first, or run the command from a normal
  login shell.
- **`gh` hangs or returns `HTTP 401`:** the desktop keyring locked or `github.env` is stale. See
  [When the keyring locks during a run](homelab-engine-jobs.md#when-the-keyring-locks-during-a-run)
  and rewrite `~/.config/issuemill/github.env` after each `gh auth login`.
- **Add project says the account belongs to no group:** step 10 has not run yet, or the dispatcher
  has not completed its first pass to record the account. Wait a moment for the dispatcher pass,
  then run `engine:settings group create` and `engine:settings group move-account`.
- **`engine:tick --dry-run` starts nothing:** check that the project is set `live on`, that at
  least one open issue you opened has a priority label such as `p2-high`, and that the account's
  group has a daily limit above 0.

## Next

- [Deploy on a real domain with Let's Encrypt](deploy.md).
- [Manage projects, accounts and groups](engine-projects.md).
- [Other engine units and the settings CLI](homelab-engine-jobs.md) (the daily report, the review,
  and the chat starter).
