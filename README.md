# Naukri Profile Refresh

## Run and monitor automation

Use `npm run preview` for India and `npm run preview:gulf` for Gulf. These
commands still sign in and read live job pages. They write a local log, stop
before any application click and skip all history and recruiter writes.
Manual auto-apply dispatches default to preview. Scheduled runs and the existing
`npm run apply` and `npm run apply:gulf` commands are live. Refresh commands
edit the profile and reject preview flags. Run `npm test` for offline checks.

| Setting | India default | Gulf default |
|---|---:|---:|
| MAX_APPLIES_PER_DAY | 25 | 15 |
| BATCH_SIZE_PER_RUN | 5 | 3 |
| RUN_MINUTES | 15 | 15 |

The legacy MAX_APPLIES_PER_RUN setting is still a daily limit. The new daily
setting takes precedence. Confirmed and pending attempts reserve capacity by
India date. Preview ignores remaining quota and stops after one batch of eligible
matches. The time budget stops new searches and applications, then allows time
for recruiter sync and state persistence.

Refresh and application jobs share one concurrency group per account in Actions.
Local runs use exclusive `.india.run.lock` and `.gulf.run.lock` files. After a
hard kill, verify the recorded PID has stopped before removing a stale lock.
Local live application runs check origin/main for diverging history. Reconcile
the history before starting. Separate computers and Actions do not share a
distributed lock. Avoid simultaneous live runs across environments.

Each new application log entry is JSON. Check the summary for counts, run time,
partial searches and time limits. The Actions job summary and step results also
show failures. Incomplete syncs retain the last good recruiter file. A preview
does not refresh metrics. Hourly profile schedules remain in place. Pushing
code no longer triggers an extra profile edit.

Live Actions jobs check out main, commit only their two data files and retry
ordinary Git transport failures. A competing edit to the same platform's state
stops persistence. On failure, check the recovery artifact within three days.
Compare it against main and platform history before resuming. Do not blindly
overwrite either copy. A hard runner termination can prevent artifact upload.
Run logs expire after seven days. Treat artifacts and committed records as
potentially public in public repositories.

## Private configuration and recovery

Keep this workspace private. The application and recruiter JSON files are tracked
and reveal job search activity. Never serve the repository root publicly. If
hosting the dashboard, publish only reviewed assets and data behind access controls.
Treat workflow logs, screenshots and local backups as private too.

For auto-apply, set the following names in your local `.env` and as GitHub Actions
repository secrets for scheduled runs. Missing optional answers send the relevant
form to review. The Google login instructions below cover the separate local
profile script. The npm refresh command uses India session cookies.

| Platform | Login | Optional questionnaire settings |
|---|---|---|
| India | NAUK_RT, NAUK_SID | NOTICE_PERIOD, CURRENT_CTC, EXPECTED_CTC, LOCATION, COUNTRY_ANSWERS |
| Gulf | NAUKRIGULF_EMAIL, NAUKRIGULF_PASSWORD | NOTICE_PERIOD, LOCATION, COUNTRY_ANSWERS |

Never commit a browser profile or archive. A previously committed archive remains
in Git history even after removal. Review account sessions, revoke exposed sessions
and replace affected secrets before resuming automation. Coordinate any history
rewrite across affected branches and clones.

Each changed JSON file gets one previous version in a sibling `.bak` file before
replacement. Backups on hosted runners expire with the runner. Git commits remain
the durable history. If validation fails, stop all writers, preserve the damaged
file, inspect the backup or a known good commit, then restore the verified copy.
Run `node --test test/protected-json.test.js` before restarting.

Keeps your Naukri profile "recently updated" — recruiters see fresh profiles first.
Every run it toggles a trailing `.` on your **resume headline**, which counts as a
profile update on Naukri. Schedule it hourly and forget about it.

- Logs in automatically with your **Google account** (session is saved after the first login).
- Runs in an off-screen Chrome window (Naukri blocks headless browsers).
- Verifies the save actually stuck on the server before reporting success.
- All personal data lives in `.env` — nothing sensitive is in the code.

## Job matching

Set `YEARS_EXPERIENCE` to professional years as a number (for example, `2` or
`2.5`) and replace the example `SKILLS` with a comma-separated list of your
skills. Both values are required locally and as Actions secrets. Optional
repository variables or local settings are `JOB_KEYWORDS`, `JOB_LOCATIONS`,
`GULF_JOB_KEYWORDS` and `GULF_JOB_LOCATIONS` (comma-separated).

The scripts check title and experience before opening a listing. Within each
results page they try newer cards first. Before Apply, they compare the card,
URL and job detail requirements against your experience. An explicit maximum
is inclusive. A single number is treated as a minimum unless marked as an upper
limit. `EXP_FILTER_MAX` limits the minimum required years even when the candidate
has more experience.

The score is a heuristic, not an estimated chance of getting hired.

| Factor | Points |
|---|---:|
| Fraction of recognized skills matched in title and description | 0–45 |
| Compatible experience | 25 |
| Target role or known title skill | 10–15 |
| Location (specific preference or wider India search) | 7–10 |
| Posting age (within one, three or seven days) | 5, 3 or 1 |

Scores of 85 or more can proceed to application verification, 70–84 go to
review and lower scores are skipped. Eligibility overrides the score. Missing
descriptions, unresolved locations, conflicting or missing experience and
recognized mandatory skill gaps cannot auto-apply. Skill and location vocabulary
is limited. Salary is not scored.

After a detail check, the application JSON includes `match` with the score,
experience bounds, skill overlap, posting age where known and a duplicate key
where available. This key compares normalized company, title, card location
and description across different IDs on the same platform. Historical rows
without keys still use ID matching. Card-level exclusions are not stored.
Inspect `status: "review"` and `reason` in the JSON. These rows do not consume
quota and may be reconsidered the next day. The dashboard shows confirmed rows only.
Application JSON is tracked, so keep the repository private.

## Employer questionnaires

Both platforms use the same local rules. Provide notice in days, professional
experience in years, and Indian CTC in lakhs per annum. Current and expected
CTC are separate. The field must specify LPA, lakhs per annum or INR per annum.
Questions about years using a specific technology require review.

Set `COUNTRY_ANSWERS` to one JSON object in local .env and the corresponding
Actions secret. Use only verified values. For example, the following partial
configuration specifies only relocation for India.

```dotenv
COUNTRY_ANSWERS={"IN":{"relocate":true}}
```

Supported country and currency pairs are IN/INR, AE/AED, SA/SAR, QA/QAR, OM/OMR,
KW/KWD and BH/BHD. Each country accepts independent boolean values for
`relocate`, `workAuthorized`, `needsSponsorship` and `workVisa`. Omit unknown
keys. False means an explicit No. A missing value triggers review.
Optional `currentMonthly` and `expectedMonthly` are positive numbers in that
country's currency. The question must specify the currency and monthly period.
The old EXPECTED_SALARY_AED and free-text WORK_AUTH settings are ignored.

Native input fields, dropdowns and Yes/No radios with fieldset legends are
supported. Unsupported or ambiguous forms stay unsubmitted. Filter application
JSON by `status: "review"` and `reason: "questionnaire_review"` or
`"questionnaire_failed"`. Answer values are excluded from these records.
Question text and responses are not sent to an AI service.

## Application verification

Both auto-apply scripts save a pending record before clicking Apply. A new
confirmation message or a change to Applied on the same job confirms submission.
An existing application gets `already_applied`. Redirects alone do not confirm
submission. Unknown questionnaires are skipped for review.

Check `pending_verification` entries in the application JSON against the platform's
application history by job ID. They reserve capacity for the day and prevent
automatic retries across days. The dashboard counts only confirmed applications.
With all writers stopped, change a pending record to `applied` if verified or
`skipped` if definitely unsent. Leave uncertain records pending. Remove the old
reason when confirming. Never retry a submission just because a click timed out.

Run `node --test test/*.test.js` with Playwright Chromium installed. The verification
tests intercept browser requests locally and use temporary or in-memory records.

## Requirements

- Windows 10/11 (uses Task Scheduler for the hourly run)
- [Node.js](https://nodejs.org/) 18+
- Google Chrome installed
- A Naukri account that signs in with Google

## Setup

**1. Clone and install:**

```powershell
git clone https://github.com/ankitbaghel01/naukri_update.git
cd naukri_update
npm install
```

**2. Create your `.env`:**

```powershell
copy .env.example .env
```

Open `.env` and fill in at least:

| Variable | What it is |
|---|---|
| `GOOGLE_EMAIL` | The Google account your Naukri profile uses |
| `GOOGLE_PASSWORD` | Its password (used only for the automated sign-in) |
| `NAUKRI_PROFILE_URL` | Your Naukri profile page — the default `https://www.naukri.com/mnjuser/profile` works for every account |

`.env` is git-ignored, so your credentials never get pushed.

**3. First login (one time, visible browser):**

```powershell
node naukri-profile-refresh.js login
```

A Chrome window opens and signs in with Google. If Google asks for 2-step
verification, approve it once — the session is saved to `.naukri-chrome-profile/`
and reused by every later run.

**4. Test a silent run:**

```powershell
node naukri-profile-refresh.js
```

Check `naukri-refresh.log` — you should see a line like:

```
[27/7/2026, 1:05:12 pm] OK: headline dot added (verified) → "AI Full Stack Developer | ..."
```

## Run it hourly (Task Scheduler)

Run this once in PowerShell (adjust the path to where you cloned the repo):

```powershell
$repo = "C:\path\to\auto-apply"
$action  = New-ScheduledTaskAction -Execute "node.exe" -Argument "`"$repo\naukri-profile-refresh.js`"" -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 1)
Register-ScheduledTask -TaskName "NaukriProfileRefresh" -Action $action -Trigger $trigger -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable)
```

That's it — the script now refreshes your profile every hour while your PC is on.

Useful commands:

```powershell
Get-ScheduledTask NaukriProfileRefresh            # check status
Start-ScheduledTask NaukriProfileRefresh          # run now
Disable-ScheduledTask NaukriProfileRefresh        # pause
Enable-ScheduledTask NaukriProfileRefresh         # resume
Unregister-ScheduledTask NaukriProfileRefresh     # remove
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Google login did not complete` in the log | Run `node naukri-profile-refresh.js login` and approve the 2-step verification prompt once manually. |
| `save did not stick` in the log | Naukri changed its headline editor — open an issue. |
| Any other error | Check `naukri-refresh-error-*.png` screenshots in the repo folder — they show exactly what the browser saw when it failed. |
| Want to start fresh | Delete the `.naukri-chrome-profile/` folder and run the `login` step again. |

## Files

| File | Purpose |
|---|---|
| `naukri-profile-refresh.js` | The refresh script |
| `config.js` | Loads `.env` (no dependencies) |
| `.env.example` | Template — copy to `.env` and fill in |
| `naukri-refresh.log` | Run history (git-ignored) |
| `.naukri-chrome-profile/` | Saved Chrome session (git-ignored) |

## Disclaimer

Automating your own profile may be against Naukri's Terms of Service. It only
edits your own headline at a slow, human-like rate, but use at your own risk.
