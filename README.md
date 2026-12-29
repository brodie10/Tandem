# Tandem

**Use Claude Code and Codex together in one Windows app.** Describe a change, let Tandem split it into independent tasks, and review the resulting files before applying them.

[Download Tandem.exe for Windows x64](https://github.com/brodie10/Tandem/releases/latest/download/Tandem.exe) · [Release notes and checksums](https://github.com/brodie10/Tandem/releases) · [Report an issue](https://github.com/brodie10/Tandem/issues)

## Get started

1. Download **Tandem.exe** from Releases and double-click it. The executable includes Node.js. You need a Windows x64 PC with Microsoft Edge and .NET Framework 4.8.
2. In **Setup**, choose [Claude Code](https://code.claude.com/docs/en/setup), [Codex CLI](https://learn.chatgpt.com/docs/codex/cli), or both. Use the official Windows installer instructions and sign in with your own account.
3. Click **Check again**, then **New project**. Choose a folder or limit the project to specific subfolders.
4. Describe the work. Review each thread's changes and choose **Apply** or **Discard**. Use **Undo last Apply** to restore a batch if the files have not changed since.

For example, ask Tandem to update the installation guide and add tests for a separate module. The coordinator can split one request into up to four threads. Two can work at once across all projects. Each thread has its own copy, so keep work on the same files together.

## What's inside

- **Custom agents** let you reuse a role, instructions, provider, model, effort and file permissions across projects.
- **Agent dashboard** shows running, queued, waiting and finished tasks across projects. Filter by status or project, search for an agent or model, and open a thread or its file review.
- **Projects** keep a goal, instructions, conversations and review history together.
- **Side-by-side chats** let you ask Claude and Codex questions directly.
- **File review** shows additions, edits and deletions. Conflicts stop a batch from overwriting newer changes.
- **Pictures** support image attachments, sprite sheets and optional web reference search with Codex.

## Assign a custom agent

1. Open **Custom agents** in the sidebar. Choose **New agent** or start with Code reviewer, UI developer or Test writer.
2. Set a role and instructions. Leave the provider on **Automatic** or choose Claude Code or Codex. A connected provider offers model and effort choices.
3. Pick **Read only** for a chat response based on a limited snapshot of project text. Pick **Suggest edits** to prepare changes on a working copy for your review.
4. Select **Use agent** and choose a project, or pick the agent above the project message box. Each assignment starts a dedicated thread. Reply in that thread to continue it. Choose **Project planner** to resume automatic task splitting.

Editing or deleting a saved profile leaves existing threads intact. They keep the original instructions and file permissions. Profiles are saved locally in `%LOCALAPPDATA%\Tandem\agents.json`. Only include instructions you want sent to the selected provider.

## Windows updates

If you have v0.1.0, download the latest executable once and replace the old one while Tandem is closed. Your projects and settings stay in place.

From v0.2.0, **Settings → Software updates** checks GitHub for the latest stable release when Tandem starts and every 12 hours while it runs. You can disable checks or check manually. Checks send no chats, agent instructions or project files.

The portable app offers **Download and install on exit**. You can opt into automatic downloads and installation on normal exit. The build is unsigned, so enable this only if you trust releases from this repository. Tandem compares the download size and SHA-256 digest with GitHub's metadata. The launcher rechecks the digest, application identity and version before replacing the executable in a writable folder. Open Tandem again to use the new version. The previous executable is kept beside it as a `.bak` file.

When running from source, updates are informational. Update your checkout to use the latest code.

## Privacy and costs

Tandem stores chats, working copies, backups and settings under `%LOCALAPPDATA%\Tandem`. The launcher unpacks its runtime into a temporary directory and cleans it up on normal exit. Closing the app preserves your saved projects.

Tandem uses your existing CLI sign-ins. Your prompts, attachments and files the tools read can be sent to the selected provider. Web reference searches also contact external sites. Limit the folder selection to files you intend to share. Automatic exclusions cannot catch every secret. API keys may incur separate charges.

This is an independent project, unaffiliated with OpenAI and Anthropic. Neither CLI is bundled. The Windows release is unsigned. Get it from this repository and compare the SHA-256 checksum with the release asset.

## Run from source

Use x64 Node.js 22.2 or newer on Windows. No npm packages are required.

```powershell
node server.js
```

You can also double-click `Open Tandem.vbs` in the source checkout if Windows Script Host is enabled.

## Test and build

Run these commands from the repository root. Tests use temporary directories and do not send AI requests.

```powershell
node --test
node packaging/self-test.js
node packaging/build.js
```

The build uses the C# compiler included with .NET Framework 4.8 and bundles your current x64 Node.js executable. Use an official Node.js distribution. The builder looks for the matching Node.js license beside the runtime or in `build/node-v<version>-LICENSE.txt`, downloading it from the corresponding Node.js release tag if needed.

The build tests the packaged server before writing `dist/Tandem.exe` and `dist/Tandem.exe.sha256`. To check a downloaded copy, run the following commands in its folder.

```powershell
Get-FileHash .\Tandem.exe -Algorithm SHA256
Start-Process .\Tandem.exe -ArgumentList '--self-test' -Wait -PassThru | Select-Object ExitCode
```

A successful self-test returns exit code 0. It checks the bundled interface, local request permissions, custom agents, update preferences and a temporary project.

For a new release, match `version.txt` and the assembly version in `packaging/Launcher.cs`. Build from the tagged source, use a stable tag such as `v0.2.0` and attach `Tandem.exe` and `Tandem.exe.sha256` to the GitHub release. The updater expects the exact executable name and GitHub's release asset digest.

## Contributing

Issues and pull requests are welcome. Include your Windows version and steps to reproduce problems. Remove tokens, account details, private project content and local app URLs before posting logs or screenshots.

## License

Tandem is available under the [MIT License](LICENSE). Node.js and its dependencies retain their own licenses. Run `Tandem.exe --licenses` to view the included notices.
