# Paseo Legion

Run a small team of agents across connected Paseo hosts. A coordinator collects reports, proposes a plan for code changes, and asks for approval before assigning implementation work. The interface is primarily in Chinese. [中文使用说明](OVERVIEW.md)

## Install

Use the Paseo CLI on the machine running your daemon. Tested with Paseo 0.22.4. Paseo plugins run with the privileges of the daemon user. Review the code before installing.

```sh
paseo plugin install https://github.com/BoYanZh/paseo-legion.git --ref main
paseo plugin ls legion
```

To update a GitHub installation, run `paseo plugin update legion --ref main` on each daemon host. Reloading alone does not fetch changes.

## Try a read-only investigation

1. Open **New workspace** and select a project and host.
2. In the composer toolbar, change **Legion · Off** to **Legion · 调查**.
3. Ask a focused question such as “Which tests cover authentication, and what is missing?” Send the message normally.
4. Follow up with the coordinator. Open the Legion panel to review progress or stop the whole team.

Use **Legion → 高级设置** to assign specific hosts and workspaces. For coding tasks, review the plan, file ownership and commands before approval. Workers use separate Git worktrees. Review and merge branches yourself.

## Permissions, data and costs

- New squads default to Codex Auto-review. The native composer follows your selected mode. Reused squads retain their settings. Read-only prompts do not enforce filesystem isolation.
- Tasks, instructions and reports can cross host boundaries and reach model providers. Use trusted hosts. The coordinating daemon stores snapshots in its Paseo data directory under `legion-runs`. The plugin can read usage records from the matching local Codex session under `~/.codex-paseo`.
- Each agent can consume paid usage. Budget checks depend on provider reports and estimates. Missing data can lead to undercounting. Quota checks default to warning on missing data. Enable strict mode to pause instead.
- Closing the UI leaves background dispatch running. Keep the coordinating daemon online. Use **全队停止** to stop dispatch and request interruptions. Check offline hosts separately.

## Development

For local development only, clone this repository and run `npm ci` with Node.js 22. Run `npm run typecheck` and `npm test`. After local changes, run `paseo plugin reload legion`. The legacy `deploy.cjs` helper is for directory installs only. Use GitHub installs for deployment.

## License and credits

[MIT](LICENSE). An independent plugin for [Paseo](https://github.com/getpaseo/paseo), inspired by [Alma](https://github.com/yetone/alma) Legion. See [third-party notices](THIRD_PARTY_NOTICES.md).
