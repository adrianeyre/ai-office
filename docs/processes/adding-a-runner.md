# Adding a Runner

A Runner is another machine of yours that runs Agents' sandboxes for AI
Office, so more of them work at once ([PRD](../product-requirements-document/remote-runners.md),
[ADR 0038](../architectural-decision-record/0038-remote-runners-connect-outwards-and-hold-work-on-a-lease.md)).
What a Runner does, and what happens when one is lost, is in the
[guide](../guide/issue-pipeline.md#runners).

## 1. What the machine needs

- **Linux.** A Mac is refused: each sandbox on one needs a virtual machine
  of its own, which is not built yet.
- **Docker with compose**, and your user allowed to use it. Its memory and
  process limits must work, as they do on current Linux systems.
- **Room for its sandboxes:** 4 GB of memory for each it runs at once, and
  20 GB of disk.
- **A way out to AI Office's address.** Nothing needs a way in: open no port
  for it.
- **Your trust.** Whoever controls the machine can read what its sandboxes
  are given: the repositories they work on, a read-only GitHub token and an
  Agent's Gateway Key. Add only machines you have.

AI Office itself must be at an `https://` address, such as with
[Caddy](./deploying-to-ec2.md). Only a Runner on the same machine as AI
Office may use `http://`. If AI Office's address takes connections from
listed addresses only, list this machine's.

## 2. Make a code

In AI Office, open **General Settings → Sandboxes → Runners**. Name the
machine, say how many sandboxes it runs at once, prove it is you with your
password, and choose **Make a code**. The code works once, within 15
minutes. The page shows the command to run.

## 3. Run the command on the machine

Get AI Office's repository there, at the version AI Office runs (**General
Settings → Version** shows it):

```bash
git clone --branch v<version> https://github.com/adrianeyre/ai-office.git
cd ai-office
```

Then run the command from the page:

```bash
docker/runner/start.sh https://ai-office.example.com THE-CODE
```

It builds the sandbox images, then starts the Runner and a sandbox relay of
its own with `docker/runner/compose.yml`. The first time takes some minutes:
if the code has expired by then, make another and run it again. The Runner
swaps the code for a key, which stays on the machine. AI Office keeps only a
hash of it.

The page then shows the machine as **Ready**. If it says **Given no work**,
it says why.

| The page says | Do this |
|---|---|
| Docker does not answer | Check that the socket's group is right: `DOCKER_GID=$(stat -c %g /var/run/docker.sock)`, then run the command again |
| It has no sandbox image, or does not have one of them | Run the command again: it builds them |
| Its sandbox relay is not running | `docker compose -f docker/runner/compose.yml up --detach` |
| Its Docker cannot limit a sandbox's memory and processes | Turn on the kernel's cgroup limits for memory and processes |
| It runs another version of AI Office | Update the older of the two (below) |

## 4. Let its sandboxes reach what they need

As on AI Office's own machine, a sandbox reaches the AI Gateway and the
hosts `SANDBOX_EGRESS_HOSTS` names, and nothing else. Set the same hosts on
the Runner's machine as in AI Office's `.env`, before the command:

```bash
export SANDBOX_EGRESS_HOSTS="registry.npmjs.org,github.com"
```

## Look after it

- **Its log:** `docker compose -f docker/runner/compose.yml logs runner`.
  Set `AI_OFFICE_URL` first, as compose asks for it: any command below
  needs it.
- **Stop it:** `docker compose -f docker/runner/compose.yml stop`. It tells
  AI Office, and its work goes back in the queue at once. `start` brings it
  back with the same key.
- **Update it** after AI Office: check the new version out, then run
  `docker/runner/start.sh https://ai-office.example.com`, with no code.
- **Remove it:** on the Runners page, **Remove**. Its key stops working and
  its connection closes at once. Then, on the machine,
  `docker compose -f docker/runner/compose.yml down --volumes`.
- **Add it again** after removing it: make a new code and run the command.

## Without compose

The program is `apps/runner/src/main.ts`. It needs a sandbox relay on the
Docker network `SANDBOX_NETWORK` that hands calls on to it, as the compose
file has.

| Variable | What it is | Unless set |
|---|---|---|
| `AI_OFFICE_URL` | AI Office's address | Needed |
| `RUNNER_CODE` | The code, the first time | None |
| `RUNNER_STATE_DIR` | Where its key is kept | `~/.ai-office-runner` |
| `SANDBOX_WORK_DIR` | Where its sandboxes' files are | `sandboxes` in the folder above |
| `SANDBOX_NETWORK` | The network its sandbox relay is on | `ai-office-runner-sandboxes` |
| `RUNNER_GATEWAY_HOST`, `RUNNER_GATEWAY_PORT` | Where the relay hands on calls to the AI Gateway | `127.0.0.1`, `3047` |
| `RUNNER_WAIT_WHEN_REFUSED` | `true` to wait, not end, once AI Office refuses it | Ends |
