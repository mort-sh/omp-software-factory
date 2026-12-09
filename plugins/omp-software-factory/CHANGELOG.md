# Changelog

## 0.1.0 - 2026-12-09

Initial release.

- Three enforcement levels (`off`, `nudge`, `strict`) with global and per-project config.
- `/factory` command with picker, argument forms, `status`, `reset` and `init`.
- Context injection of the work protocol and live bead state.
- Edit gate with `allowPaths`, optional bash gating, and claim tracking across bash and tools.
- Tools: `factory_status`, `factory_claim`, `factory_close`, `factory_discover`, `factory_plan`.
- Advisory stop gate, compaction carry-over, subagent support.
- Degrades to inert when `bd` is missing, uninitialized, failing or hanging.
