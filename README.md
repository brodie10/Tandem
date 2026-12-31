# Tandem

**Give a task to a team of AI agents on Windows.** Watch two specialists work, read a separate review, and choose which changes to apply. Use Claude Code, Codex CLI, Google Gemini, Grok or DeepSeek individually or together.

[Download Tandem.exe for Windows x64](https://github.com/brodie10/Tandem/releases/latest/download/Tandem.exe) · [Release notes and checksums](https://github.com/brodie10/Tandem/releases) · [Report an issue](https://github.com/brodie10/Tandem/issues)

## Get started

1. Download **Tandem.exe** from Releases and double-click it. The executable includes Node.js. You need a Windows x64 PC with Microsoft Edge and .NET Framework 4.8.
2. Try the **Interactive demo** to follow a sample bug fix from the initial request through peer review. Click a node to inspect the work. The replay uses simulated responses, needs no account and leaves your projects alone.
3. In **Setup**, connect at least one provider. Sign in to a command-line tool and select **Check again**, or select **Connect with an API key**, choose a provider, paste its key and click **Connect**.
4. Pick **Teams → Use team** and choose a project. A folder is optional. For code changes, select a folder and limit access to the subfolders needed for your task.
5. Write a request or try **Use example prompt** in an empty project. Send it, then click a specialist or reviewer on the **Agent dashboard**. Review file changes and choose **Apply** or **Discard**. **Undo last Apply** restores a batch if the files have not changed since.

## Connect a provider

| Provider | How to connect | Supported input |
| --- | --- | --- |
| Anthropic Claude | [Claude Code](https://code.claude.com/docs/en/setup) sign-in | Text and images on compatible models |
| OpenAI Codex | [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) sign-in | Text and images on compatible models |
| Google Gemini | [Google AI Studio API key](https://aistudio.google.com/apikey) | Text and project file excerpts |
| Grok | [Grok API key](https://console.x.ai/team/default/api-keys) | Text and project file excerpts |
| DeepSeek | [DeepSeek API key](https://platform.deepseek.com/api_keys) | Text and project file excerpts |

Tandem checks the provider's model list when you connect and offers supported models available to your key. No CLI installation is required for the three API connections. Those providers can propose changes to a project copy using text edits. Picture reference search still requires Codex.

**Keys and costs.** Enter API keys only in Setup. Tandem keeps them in memory until you disconnect or close the app. Reconnect after restarting. Disconnecting stops active requests for that provider and starts a fresh side chat next time. Existing saved projects remain on disk. The billing checkbox confirms that API usage may incur charges. A single task may use several calls. Check actual usage with the provider.

**Choose where work goes.** Agents set to Automatic, project planning, teams and reviews may use any connected provider. Choosing a planner sets who plans the task. Individual assignments may go to another provider. To keep a task with one provider, use a custom agent pinned to it or connect just that provider. A separate peer review can share the results with another connected provider.

## Pick a team

| Team | Specialists | Independent review |
| --- | --- | --- |
| Build & review | A developer proposes an edit and a test designer plans checks. | A code reviewer checks the result against the request and test plan. |
| Bug triage | An investigator and a reproduction specialist study the symptoms. | A triage lead recommends the next diagnostic step. |
| Product research | A customer analyst and product strategist examine evidence you provide. | A research lead weighs trade-offs and points out missing evidence. |
| Content studio | A writer and an audience editor try different approaches to your brief. | An editor combines their work into a final draft. |

Each run uses three sessions. Tandem prefers different providers for the two specialists and the reviewer when available. With one provider, the reviewer still works in a separate session. Two tasks can run at once across projects. Review starts after both specialists succeed. Only the Build & review developer can propose edits on a working copy.

Choose **Request peer review** on an individual finished thread for a second opinion. A reviewer gets excerpts of the latest request and answer from each source and a limited set of verified text changes. Original attachments are excluded. Large, binary or unavailable changes may be omitted. If the source changes, an earlier review can become outdated. Reviewers cannot run tests, edit files or apply changes.

For work that needs a different split, select **Project planner** above the message box. For example, ask it to update the installation guide and add tests for a separate module. The planner can divide one request into up to four threads. Keep changes to the same files together.

## Standalone skills

The four teams above are included in Tandem. If you want to use the same workflows in a single agent conversation, I also sell [standalone skills on Agensi](https://www.agensi.io/creators/brodie-bulman). Each comes with worked examples and a reusable template. They guide one agent through the specialist and review steps in sequence.

| Skill | What you get | One-time price |
| --- | --- | ---: |
| [Bug Triage](https://www.agensi.io/skills/tandem-bug-triage-and-reproduction-planner) | A bug ticket and a test that distinguishes competing explanations | $7 |
| [Build and Review](https://www.agensi.io/skills/tandem-build-and-review-for-small-code-changes) | A proposed patch or diff review with boundary tests | $12 |
| [Product Research](https://www.agensi.io/skills/tandem-product-research-and-feature-prioritization) | A feature decision and a measurable pilot | $9 |
| [Content Studio](https://www.agensi.io/skills/tandem-content-studio-for-product-launch-copy) | Launch copy checked against the approved brief | $5 |

## What's inside

- **Custom agents** let you reuse a role, instructions, provider, model, effort and file permissions across projects.
- **Agent dashboard** maps specialists and their reviewer. Select a node to see progress, filter by status or project, search for an agent or model, and open a thread or its file review.
- **Workspace** includes light and dark themes, a guided setup screen and quick search with **Ctrl+K**.
- **Projects** keep a goal, instructions, conversations and review history together.
- **Side-by-side chats** let you select any two providers in the column headers. Each provider keeps its own conversation and draft. Send a question in each column to compare responses.
- **File review** shows additions, edits and deletions. Conflicts stop a batch from overwriting newer changes.
- **Pictures** support image attachments, sprite sheets and optional web reference search with Codex.

## Assign a custom agent

1. Open **Custom agents** in the sidebar. Choose **New agent** or start with Code reviewer, UI developer or Test writer.
2. Set a role and instructions. Leave the provider on **Automatic** or select a specific provider and model. Effort controls appear for models that support them.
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

Tandem uses your existing CLI sign-ins or the API keys you connect. Depending on the task, participating providers may receive prompts, earlier conversation excerpts, file contents, proposed changes and supported attachments. Web reference searches also contact external sites. Limit the folder selection to files you intend to share. Automatic exclusions cannot catch every secret.

Tandem is independent of the providers listed above. Neither CLI is bundled. The Windows release is unsigned. Get it from this repository and compare the SHA-256 checksum with the release asset.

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

A successful self-test returns exit code 0. It checks the bundled interface, local request permissions, disconnected providers, agents, teams, review routes, update preferences and a temporary project.

For a new release, match `version.txt` and the assembly version in `packaging/Launcher.cs`. Build from the tagged source, use a stable tag such as `v0.4.0` and attach `Tandem.exe` and `Tandem.exe.sha256` to the GitHub release. The updater expects the exact executable name and GitHub's release asset digest.

## Contributing

Issues and pull requests are welcome. Include your Windows version and steps to reproduce problems. Remove tokens, account details, private project content and local app URLs before posting logs or screenshots.

## License

Tandem is available under the [MIT License](LICENSE). Node.js and its dependencies retain their own licenses. Run `Tandem.exe --licenses` to view the included notices.
