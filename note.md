Every entry, document and task kind is now named for what it is: `pi.user` is `user`, `pi.live` is `live`, `sigma.run_end` is `run_end`, `sigma.user` is `input` (a person's input), `sigma.model` is `model_changed`, `pi.provider` is `provider_session`. A kind every conversation can have has no prefix; a kind that belongs to one mechanism keeps its name (`hosted.`, `codemode.`, `claude.`, `agy.`). Telemetry is `sigma.kernel.*` and `sigma.model.request`. The rule is in docs/glossary.md under "kind".

- Clients read these names, so the protocol is now 7. attn takes the names in its own landing right after this; until then an attn on 6 refuses a Sigma built from here, by name, and never misreads it.
- Homes made before this are not migrated (Victor's call): their old conversations keep the old kinds.
- The `pi.` prefix also reserved the engine's names; an input entry and an afterRun task now refuse the built-in kinds by name.
- Conformance runs pi-durable's suite unedited: `packages/conformance/names.ts` translates each upstream module to Sigma's names as it loads against the adapter, keeping titles so rows keep their ids.

Seed s-3hvpn5.
