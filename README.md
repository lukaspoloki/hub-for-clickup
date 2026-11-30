# Hub for ClickUp

Several ClickUp accounts in one window. A slim sidebar on the left switches between workspaces,
like ClickUp's own web switcher or Slack. Each workspace signs in separately and keeps its own
session, so you can be logged in with different emails at the same time.

Not affiliated with ClickUp. It loads `app.clickup.com`, the same app you get in a browser.

## Using it

| Action | How |
| --- | --- |
| Switch workspace | Click it in the sidebar, `⌘1`–`⌘9`, or `⌃Tab` / `⌃⇧Tab` |
| Add a workspace | `+` at the bottom of the sidebar, then sign in |
| Rename, recolor, reorder, sign out, remove | Settings (`⌘,`) or right-click a workspace |
| Back / forward / home | `⌘[` / `⌘]` / `⌘⇧H` |
| Copy link to the current page | `⌘⇧C` |
| Zoom (remembered per workspace) | `⌘+` / `⌘-` / `⌘0` |

Other behavior:
- Closing the window keeps the app running, so you stay signed in and notifications keep arriving.
- Each workspace button shows its unread count, and the Dock icon shows the total.
- Clicking a notification jumps to the workspace it came from.
- Links to ClickUp tasks open inside the app. Other links open in your browser.
- Downloads go to `~/Downloads` and show progress on the Dock icon.
- If the connection drops, the workspace shows a retry page and reconnects by itself. A crashed workspace reloads automatically.

## Staying on the latest ClickUp

There are three kinds of updates, and each one arrives on its own:

| What updates | How it reaches you |
| --- | --- |
| **ClickUp itself** (features, fixes) | ClickUp deploys them to `app.clickup.com`. A workspace runs the new version as soon as it reloads. Because the hub stays open for days, any workspace whose page is more than 8 hours old reloads automatically after the computer wakes, the screen unlocks, the window reopens, or every 30 minutes. It never reloads the page you're using. Background workspaces, a hidden window, or 15+ minutes away from the computer all count as safe. `⌘⌥R` reloads all workspaces immediately. |
| **The browser engine** (Electron and Chromium) | Dependabot (`.github/dependabot.yml`) opens a pull request for each Electron release. Merge it and publish a release, and users get it through auto-update. |
| **This app** | Comes from GitHub Releases through auto-update (see below). |

The official ClickUp desktop app is not touched and keeps updating itself as usual.

## Development

```sh
npm install
npm start        # run from source
npm test         # unit tests (node:test)
```

| Path | Contents |
| --- | --- |
| `src/main/main.js` | Window, sidebar, workspace views, menus, IPC, updater |
| `src/main/lib.js` | Pure helpers, unit-tested |
| `src/main/store.js` | Atomic JSON config (`~/Library/Application Support/Hub for ClickUp/config.json`) |
| `src/preload/` | Small, sandboxed bridges for the sidebar, settings and ClickUp pages |
| `src/renderer/` | Sidebar, settings and offline pages (strict CSP, no remote code) |
| `scripts/make-icon.swift` | Regenerates `build/icon.png`; see the script for the `.icns` step |

Each workspace uses the session partition `persist:clickup-<id>`. That is why ids never change
after a workspace is created: renaming a workspace keeps its login.

## Building for other people (macOS)

```sh
npm run dist     # → dist/ (Apple Silicon + Intel)
```

| File | What it is |
| --- | --- |
| `Hub for ClickUp-<v>-universal.pkg` | **Installer wizard** (Introduction → Install → Summary) that installs to /Applications. Send this one to your team. |
| `Hub for ClickUp-<v>-universal.dmg` | Drag-to-Applications disk image, for people who prefer that |
| `Hub for ClickUp-<v>-universal-mac.zip` | Used by auto-update. Upload it with each release; nobody installs it directly |

The `.pkg` is signed with a **Developer ID Installer** certificate when one is in your keychain.
This is a different certificate from Developer ID *Application*, so create both. A post-install
script hands ownership of the app to the logged-in user, so the app can update itself without
asking for an admin password.

`electron-builder.config.js` chooses the signing mode automatically:

| What's available | Result |
| --- | --- |
| A **Developer ID Application** certificate in your keychain | Signed with the hardened runtime |
| The certificate plus notarization credentials | Also notarized and stapled, so it opens on any Mac without warnings |
| Neither | Ad-hoc signed. Runs on the Mac that built it; other Macs block it |

### One-time setup

1. **Certificate.** Open Xcode → Settings → Accounts → your team → Manage Certificates → `+` →
   **Developer ID Application**. Only the team's Account Holder can create one. An "Apple
   Development" certificate is not enough to share the app.
2. **Notarization credentials.** Create an app-specific password at appleid.apple.com, then
   store it in the keychain once:
   ```sh
   xcrun notarytool store-credentials hub-notary --apple-id <you@example.com> --team-id <TEAMID>
   ```
3. Build:
   ```sh
   APPLE_KEYCHAIN_PROFILE=hub-notary npm run dist
   ```
   Check the result with `spctl -a -vv "dist/mac-universal/Hub for ClickUp.app"`. It should
   report `source=Notarized Developer ID`.

For CI, use `CSC_LINK` / `CSC_KEY_PASSWORD` (a base64 `.p12`) and `APPLE_API_KEY` /
`APPLE_API_KEY_ID` / `APPLE_API_ISSUER` instead of the keychain.

### Releases and auto-update

The app checks GitHub Releases for updates on launch and every 4 hours. It downloads them in the
background and installs them on the next restart. To set this up:

1. Create a **public** GitHub repo that matches `publish` in `electron-builder.config.js`
   (currently `lukaspoloki/hub-for-clickup`). A private repo would require shipping a token
   inside the app.
2. Bump `version` in `package.json`, commit, then:
   ```sh
   APPLE_KEYCHAIN_PROFILE=hub-notary npm run release
   ```
   `scripts/release.sh` builds the app, notarizes the app, the pkg and the DMG, runs Gatekeeper
   checks, and publishes a GitHub release with the installer and update files. Installed apps
   pick it up within a few hours.

Auto-update on macOS works only with Developer ID–signed builds.

### Windows

`npm run release` also builds a Windows installer (one `.exe` for x64 and ARM, a wizard with
install location and shortcuts) and publishes it with `latest.yml`, so Windows installs update
themselves too.

#### Windows code signing (Azure Artifact Signing)

Until this is set up, the installer is unsigned and SmartScreen warns on first run ("More info" →
"Run anyway"). Signing goes through [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart),
formerly Trusted Signing, about $10/month. From Poland it must be done as an **organization**,
because Azure only verifies individuals in the US and Canada. Windows then shows the organization's
legal name as the publisher. `scripts/sign-win.js` signs every Windows executable through
[jsign](https://ebourg.github.io/jsign/) (`brew install jsign`), so this works from macOS.

One-time setup:
1. A **subscription Owner** registers the service and gives you a resource group:
   ```sh
   az provider register -n Microsoft.CodeSigning --subscription <subscription-id>
   az group create -n rg-codesigning -l westeurope --subscription <subscription-id>
   az role assignment create --assignee <you@company> --role Owner \
     --scope /subscriptions/<subscription-id>/resourceGroups/rg-codesigning
   ```
2. Create the signing account:
   `az trustedsigning create -n <account> -g rg-codesigning -l westeurope --sku Basic --subscription <subscription-id>`
3. **Identity validation (portal only):** open the account → *Identity validations* → *New* →
   *Public Trust* → *Organization*, and submit the company details. Microsoft reviews them, which
   takes a few days.
4. Once it's approved, create a certificate profile (*Certificate profiles* → *Public Trust*) and give
   whoever signs the *Artifact Signing Certificate Profile Signer* role on the account.
5. Release with these set (plus `az login` as the signer):
   ```sh
   export AZURE_SIGNING_ENDPOINT=https://weu.codesigning.azure.net
   export AZURE_SIGNING_ACCOUNT=<account>
   export AZURE_SIGNING_PROFILE=<profile>
   export AZURE_SIGNING_PUBLISHER="<validated legal name, exactly as on the certificate>"
   APPLE_KEYCHAIN_PROFILE=hub-notary npm run release
   ```
   `AZURE_SIGNING_PUBLISHER` is written into the app's update config. Later updates must be
   signed by that same publisher, so never change it casually.

## Security notes

- ClickUp pages run sandboxed with context isolation and no Node access. Their only bridge is
  one IPC message that reports a notification click.
- The IPC handlers accept messages only from the app's own sidebar and settings pages.
- Camera, microphone, notification and clipboard permissions are granted only to `*.clickup.com`.
- Electron fuses are hardened: no `ELECTRON_RUN_AS_NODE`, no `NODE_OPTIONS`, no inspector flags,
  code loads only from the integrity-checked `app.asar`, and cookies are encrypted with the
  macOS keychain.
- The user agent is plain Chrome, without "Electron", because Google refuses sign-in from
  embedded browsers that identify themselves.

## Limitations

- This is ClickUp's web app. Features that exist only in ClickUp's own desktop app, such as its
  global quick-add shortcut, are not available.
- Unread counts are read from the page title, so they depend on ClickUp keeping that format.

## Download site

**https://clickuphub.croovka.com** is a Cloudflare Worker in `site/`. It serves the landing page,
and streams `/download/mac` (pkg), `/download/mac-dmg` and `/download/win` (exe) from the latest GitHub release under the
site's own domain. Cloudflare's static hosting caps files at 25 MB, so the installer can't be hosted
there directly. New releases appear on the site automatically.

```sh
cd site && npx wrangler deploy   # after editing the page
```
