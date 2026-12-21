# Roadmap

1. **Move the engine source here.** `factory.cjs` and `sandbox.cjs` are built in a separate project and copied in with
   `scripts/import-engine.mjs`. Move their TypeScript sources to `engine/` and build the scripts here.
2. **Enforce F1-F3 in the engine**: reject a `stages:` plan that builds before a spec or lands without review and
   approval, so it holds even without `doctor`.
3. **Make `.river/factory` the engine's default**, so `.vscode/settings.json` is no longer needed.
4. **Overrides for stage prompts and the constitution**: a repo constitution that extends the template by section, so
   generic review rules improve everywhere.
