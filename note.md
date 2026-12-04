# Sigma answers a ChatGPT model its list lacks

A fresh Sigma home's first run on a model that ChatGPT lists but the bundled `models.json` lacks used to end `no_model` ("Model openai/gpt-6.2-sol is not available") until something called `models/list`. attn starts chats and delegations on the model picked last, so every new machine hit this.

Now a model lookup that misses asks the provider which models it can serve now (`findModel` over `Models.getAvailableOfType`). The ChatGPT provider answers by asking ChatGPT for its list on each miss. A model added while the server runs, or after an ask that failed, is answered too. The run's prepare, compaction's select and `start_worker`'s model check use it. A model ChatGPT doesn't list still ends `no_model`.

```mermaid
flowchart LR
  run[run on openai/X] --> listed{X in the list sigma has?}
  listed -- yes --> answer[request]
  listed -- no --> ask[ask ChatGPT for its list]
  ask --> again{X listed now?}
  again -- yes --> answer
  again -- no --> nomodel[no_model]
```

`models.json` now holds ChatGPT's listing from 2026-12-04. That listing no longer has `gpt-5.5`, the model the recordings use. The fake ChatGPT therefore lists `gpt-5.5` ahead of the shipped list, so every recorded test now runs through the new path.

Trade-off: a signed-out home's run on a model the shipped list lacks ends `no_model` instead of "not signed in", because the list can't be asked for. That was true before this change too. A model ChatGPT doesn't list costs one `/models` request per run on it; idle costs nothing.

Verified live with a test account on a fresh home: `sigma exec --model gpt-6.2-sol` answered, where the base said the model was not available.
