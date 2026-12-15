# Development

```sh
git clone https://github.com/jukkaturunen/foundry-mcp
cd foundry-mcp
npm install
npm test               # unit tests (bridge + module handlers)
npm run typecheck
npm run build          # dist/index.js, to run from the clone: node dist/index.js
npm run release:build  # bundle/foundry-mcp.mjs, foundry-mcp.tgz and foundry-mcp.mcpb
node scripts/smoke.mjs # starts the bundle and checks that it lists its tools
```

To release, bump the version in `module/module.json`, `package.json` and `src/index.ts` (all three must match) in a PR and merge it. The auto-tag workflow then tags the merge commit `vX.Y.Z` and runs the release workflow. It does nothing if the three versions differ or the release already exists. You can still release by hand: publish a GitHub release with a new tag `vX.Y.Z` in the GitHub web UI, or push such a tag. The release workflow attaches `module.json`, `mcp-bridge-for-foundry.zip`, `foundry-mcp.mcpb` and `foundry-mcp.tgz` to the release.
