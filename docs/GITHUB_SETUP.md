# Keeping the records online (GitHub)

The Smart School Fees keeps the school's records in one **private GitHub repository**. Every
computer saves its changes there and receives the other computers' changes. Nobody signs in to
GitHub in the app: the app opens the repository with an **access token**.

## 1. One-time setup (whoever looks after IT)

1. **Repository.** On GitHub, create a **private** repository for the records only (not the one
   with the app's code), for example `smart-school-fees-data`. It can stay empty.
2. **Access token.** On GitHub: your picture, **Settings**, **Developer settings**,
   **Personal access tokens**, **Fine-grained tokens**, **Generate new token**:
   - Expiration: **No expiration** (or the longest offered).
   - Repository access: **Only select repositories**, then the records repository.
   - Permissions, Repository permissions: **Contents: Read and write**.
   - Generate, and copy the token (it starts with `github_pat_`). GitHub shows it only once.
3. **Setup file** (first day only). In the repository: **Add file**, **Upload files**, choose
   `SmartSchoolFees-Setup.xlsx` (see [SETUP_FILE.md](SETUP_FILE.md)), **Commit changes**.

The app refuses a public repository and a token that cannot save to the repository.

## 2. Put the token in the app

Either one:

- **Built into the installer** (nothing to type on any computer). Build with:

  ```powershell
  $env:FMS_GITHUB_REPO = "owner/records-repository"
  $env:FMS_GITHUB_TOKEN = "github_pat_..."
  npm run tauri build
  npm run tauri build -- --target i686-pc-windows-msvc
  ```

  The token is kept only in the built app, not in any project file.
- **Typed once on each computer**, on the first screen or in **Settings, Online copy, Change
  access token**.

## 3. Changing the token later

**Settings, Online copy, Change access token** (administrators). The new token is checked first
(it must open the records repository and be allowed to save), then:

- it is saved in Windows Credential Manager on that computer and used from then on, also after
  the computer restarts or shuts down;
- it replaces the built-in token completely on that computer;
- it stays until it is changed again, **Use the built-in token** is pressed, or the app is
  uninstalled. Uninstalling removes it; updating the app keeps it.

Each computer keeps its own token. If a token is deleted on GitHub, every computer shows
"Access token needs replacing"; work continues on each computer and is sent once a new token is
entered.

## What is kept in the repository

| What | Where | Kept |
|---|---|---|
| Which full copy is current | `school-records.json` | always |
| Full copy of the records | release **school-records**, `copy-...db.gz` | the current one and the previous one (recent tier) |
| Small change files from each computer | release **school-records**, `pack-...json.gz` | until the next full copy (at most 40, or 6 hours) |
| Daily copies | release **daily-copies**, `daily-YYYY-MM-DD.db.gz` | one per day, last 30 days (day-old tier) |
| Payment screenshots | releases **payment-proofs-YYYY-MM** | always |

Please do not edit or delete these files by hand. Release files can be replaced and removed, so the
repository itself stays small.

## Backups, two tiers in two places

| | Recent | A day old and older |
|---|---|---|
| On each computer | `latest.db`, refreshed a few minutes after any change and when the app closes | one copy per day, made when the app first opens that day, last 30 days |
| Online | the current and the previous full copy | one copy per day, made by the first computer that saves that day, last 30 days |

Any of them can be restored from **Settings, Backups** or **Settings, Online copy**.

## Forgotten password

On the sign-in screen, **Forgot your password?** asks for the school's access token. Whoever has it
can set a new password for any account.

## Testing without touching the school's records

Testers can set `FMS_CLOUD_SPACE=some-name` (and `FMS_DATA_DIR` for a separate data folder) before
starting the app. Everything then goes to a separate test area in the repository.
