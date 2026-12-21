# Run Lazarus on your own repo

This guide sets up the whole night crew with your own accounts: your patient repo, your SonarQube Cloud, your Jira board, your Slack and Discord, and GitHub issues on your fork. Every tool except GitHub and SonarQube is optional. Leave one out and the night still runs, it just stays quiet there.

You need about 45 minutes. Everything here is on a free plan.

## What happens in one night

1. **Omega plans.** The Triage and Planner agents read the patient's build, tests, `npm audit` and SonarQube issues, then write a short plan: at most four jobs a night by default.
2. **Jira gets the plan.** Each job becomes a ticket with a plain name, like "Upgrade minimist safely", assigned to the agent doing that step. Each ticket also opens a GitHub issue on your fork that explains the job, and the two link to each other.
3. **Tirion fixes.** For each job, Tirion writes the change on its own branch. The ticket moves to In Progress.
4. **SonarQube checks.** The build and tests run again, then SonarQube's quality gate scans the change. The ticket moves to Gate.
5. **Omega decides.** A green gate merges and the ticket moves to Done. A change with no safe fix moves to "No safe fix". Anything that keeps failing moves to "Needs a person" and is assigned to you.
6. **Every move posts one line** to Slack and Discord, and a comment on the GitHub issue.
7. **The morning report** lands in `reports/<run id>/`: an ICU-style monitor of the night, what merged, what needs you, and Future AGI scores that check the report's claims against the night's log. A short card goes to Slack and Discord.

## 1. Fork and patient

1. Fork this repo (Lazarus) to your account. The workflows run there.
2. Fork the repo you want to bring back (the patient). Lazarus only pushes to the patient when you set `push_patient` to `true`.

## 2. SonarQube Cloud (required)

1. Sign in at sonarcloud.io with GitHub and create an organization.
2. Import the patient fork as a project. Note its project key.
3. Create a token under My Account > Security.
4. In your Lazarus fork, go to Settings > Secrets and variables > Actions:
   - Secret `SONAR_TOKEN`: the token.
   - Variable `SONAR_ORGANIZATION`: your organization key.

## 3. A free model key (required)

Create a free API key at build.nvidia.com and save it as the secret `NVIDIA_API_KEY`. A second key in `NVIDIA_API_KEY_2` and a Groq key in `GROQ_API_KEY` are optional fallbacks when one is rate limited.

## 4. Jira (optional)

1. Create a free Jira site and a team-managed Kanban space.
2. Add these statuses to its workflow: To Do, In Progress, Gate, Done, No safe fix (in the Done category) and Needs a person (in the In Progress category). Let every status move to every other.
3. Create an API token at id.atlassian.com > Security > API tokens.
4. To show agents as real assignees, invite one user per agent (an email alias like `you+omega@gmail.com` works) and accept the invites. Their account ids are in each user's profile URL.
5. Save in your Lazarus fork:
   - Secret `JIRA_API_TOKEN`.
   - Variables `JIRA_BASE_URL` (like `https://your-site.atlassian.net`), `JIRA_EMAIL` (the token's owner), `JIRA_PROJECT_KEY` (like `KAN`).
   - Variable `JIRA_AGENT_ACCOUNTS`: `omega=<id>,tirion=<id>,sonarqube=<id>,human=<your id>`. Leave it out and tickets stay unassigned.
   - Variable `JIRA_MAX_TICKETS` if you want more or fewer than 4 tickets a night.

## 5. Slack and Discord updates (optional)

- Slack: create an app at api.slack.com/apps, turn on Incoming Webhooks, add one to your channel, and save the URL as the secret `SLACK_WEBHOOK_URL`.
- Discord: in your channel's settings, Integrations > Webhooks > New Webhook, and save the URL as the secret `DISCORD_WEBHOOK_URL`.

Ticket moves and the morning card post to whichever of the two you set.

## 6. GitHub issues (no setup)

The night opens one issue per ticket on the Lazarus fork it runs in, using the workflow's own token. Nothing goes to the upstream project.

## 7. Future AGI scores (optional)

Create an account at futureagi.com, copy the API key and secret key, and save them as the secrets `FI_API_KEY` and `FI_SECRET_KEY`. Without them the report still runs Future AGI's offline checks, and skips the cloud scores.

## 8. Chat commands (optional)

The `api/` folder is a small Vercel app that lets you run `/lazarus status`, `report`, `goodnight 6` and `wakeup` from Slack and Discord.

1. Import your Lazarus fork into Vercel.
2. Create a fine-grained GitHub token for the Lazarus fork only, with Actions read and write and Contents read.
3. Set these Vercel environment variables: `LAZARUS_REPO` (`you/lazarus`), `LAZARUS_GITHUB_TOKEN`, and for each chat app you use:
   - Discord: `DISCORD_PUBLIC_KEY` and `DISCORD_ALLOWED_USER_IDS` (your user id). Set the app's Interactions Endpoint URL to `https://<your app>.vercel.app/api/discord` and register the command with the `bot-register` workflow.
   - Slack: `SLACK_SIGNING_SECRET` and `SLACK_ALLOWED_USER_IDS`. Add a slash command `/lazarus` pointing to `https://<your app>.vercel.app/api/slack`.

Only the user ids you list can start or stop a night.

## 9. Run a night

Actions > night > Run workflow:

| Input | Set it to |
|---|---|
| `target_repo_url` | Your patient fork's URL |
| `target_branch` | Its main branch |
| `sonar_project_key` | The patient's SonarQube project key |
| `night_hours` | How long the shift runs, like `6` |
| `max_jobs` | Jobs to attempt, like `4` |
| `push_patient` | `false` for a dry run, `true` to push merged fixes to the patient fork |

Or type `/lazarus goodnight 6` in Slack or Discord.

Watch the Jira board fill in, or check back in the morning.

## Try it without your own Jira or chat

`.github/workflows/jira-replay.yml` plays a finished night's log through the same Jira sync, with a few seconds between steps, so you can watch tickets move without waiting a whole night.
