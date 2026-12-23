# NightWatch

NightWatch monitors one GitHub repository for open issues, failed GitHub Actions runs, and outdated dependencies declared in that repository's `package.json`. Two Omega agents analyze the findings and write a prioritized `morning-report.md`.

## Requirements

Node.js 22.18 or newer. From the NightWatch project directory, install dependencies with:

```sh
npm install
```

Set `GITHUB_OWNER`, `GITHUB_REPO`, and a read-only `GITHUB_TOKEN`. For live agent runs, set `OMEGA_MODEL` (for example `openai:gpt-4o-mini`) and the matching provider credential such as `OPENAI_API_KEY`.

## Run

## Architecture

NightWatch uses exactly two Omega agents. The **Repository Health Analyst** analyzes the evidence collected by deterministic Node.js functions; the **Prioritized Maintenance Reporter** turns that analysis into a maintenance report. They run sequentially in one `defineWorkflow` graph under `AgentWorkflowRunner`.

The runner's `workflow.checkpointed` events are persisted atomically to `runs/state.json` (a temporary file is renamed over the state file). On startup, NightWatch checks for an incomplete checkpoint before collecting new evidence. It resumes that workflow with its saved cycle ID, input, and Omega checkpoint. A cycle is marked complete only after the workflow succeeds. Completed cycle IDs prevent the same half-hour cycle from generating another report.

The autonomous loop starts a cycle and waits 30 minutes before the next one by default; `NIGHTWATCH_INTERVAL_MS` changes the interval. It runs indefinitely and does **not** implement an automatic six-hour stop. `runs/cycles.jsonl` is append-only JSONL with an ISO timestamp on each event, including checkpoint, retry, report, and final error events. `morning-report.md` contains the latest report. `NIGHTWATCH_STATE_DIR` changes the state and log directory (default `runs`).

## Run modes

### Mock mode

Mock mode uses fixture GitHub evidence and Omega's Echo provider; it needs no credentials. In PowerShell:

```powershell
$env:NIGHTWATCH_MOCK = 'true'
npm.cmd run cycle
```

This runs a single cycle. To run the recurring loop in mock mode, use `npm.cmd start` instead.

### Live mode

Configure the values below for a repository and provider. `MONITORED_REPO_PATH` must be a local checkout of that same repository so dependency checks inspect its `package.json`.

```powershell
$env:GITHUB_OWNER = '<owner>'
$env:GITHUB_REPO = '<repository>'
$env:GITHUB_TOKEN = '<read-only GitHub token>'
$env:MONITORED_REPO_PATH = '<local checkout path>'
$env:OMEGA_MODEL = 'openai:gpt-4o-mini'
$env:OPENAI_API_KEY = '<provider API key>'
npm.cmd start
```

`npm.cmd start` runs continuously, checking every 30 minutes by default. Stop it manually with Ctrl+C. Do not put real credentials in source files or commit them.

## Verification status

**Covered by automated tests:** mock report generation and duplicate-cycle skipping; resuming a saved Omega checkpoint after a restart in a later cycle slot without recollecting evidence; Windows npm command/argument/working-directory selection using a mocked process call; and bounded transient retries with timestamped retry/final-failure logging. These tests do not establish live service behavior.

**Not tested against live services:** authenticated GitHub issue and Actions collection; `npm outdated` against a real monitored checkout; a real model provider's report output; a six-hour run; and SonarQube Cloud analysis or a quality gate. No passing SonarQube quality gate is claimed.

## Structure

- `src/collector.mjs` — deterministic real and mock GitHub evidence collection, including `npm outdated` against the configured repository directory.
- `src/agents.mjs` — the two Omega agent definitions and workflow graph.
- `src/persistence.mjs` — atomic checkpoint/state writes and JSONL logs.
- `src/nightwatch.mjs` — cycle orchestration, recovery, reporting, and autonomous loop.
- `src/index.mjs` — command-line entry point.
- `test/` — tests for collection, idempotency, and recovery.

The GitHub token requires read access to repository issues, Actions, and contents. Collection/API errors retry at most three attempts when classified as transient; retry attempts and final cycle failures are timestamped in `runs/cycles.jsonl`.

## Structure

- `src/collector.mjs` — deterministic real and mock GitHub evidence collection, including `npm outdated` against the configured repository directory.
- `src/agents.mjs` — the two Omega agent definitions and workflow graph.
- `src/persistence.mjs` — atomic checkpoint/state writes and JSONL logs.
- `src/nightwatch.mjs` — cycle orchestration, recovery, reporting, and autonomous loop.
- `src/index.mjs` — command-line entry point.
- `test/` — tests for collection, idempotency, and recovery.

The GitHub token requires read access to repository issues, Actions, and contents. Dependency inspection runs npm with the monitored repository as its working directory, not NightWatch's directory. Collection/API errors retry at most three attempts when classified as transient; retry attempts and final cycle failures are timestamped in `runs/cycles.jsonl`.

## SonarQube Cloud

`sonar-project.properties` provides the project settings. Replace its `sonar.projectKey` and `sonar.organization` values with the exact key and organization shown in SonarQube Cloud before scanning. In SonarQube Cloud, import this GitHub repository through the SonarQube Cloud GitHub App/integration, select the same organization and repository, and verify the configured main branch. Configure the repository's `SONAR_TOKEN` GitHub Actions secret for whichever Sonar analysis workflow is established by the project. No SonarQube Cloud scan has been run by this project yet; a quality gate is **not verified** and must not be reported as passing until analysis runs against `main` and returns a passing gate.
