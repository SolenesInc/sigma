Every Claude Code process sigma starts now tells the API it is sigma's: `claude-cli/<version> (external, sigma, agent-sdk/<version>, client-app/sigma)`. Before, the entrypoint was the Agent SDK's `sdk-ts`, and the probe, ephemeral runs and `claude auth` carried no name at all.

A program that runs sigma names itself by starting the server with `SIGMA_CLAUDE_ENTRYPOINT` (attn can set `attn`); a provider instance's `env` may still set `CLAUDE_CODE_ENTRYPOINT`. The client app stays sigma.

One side effect, measured on Claude Code 2.1.312: with an entrypoint other than `sdk-ts` it also lists its `claude-code-guide` agent type. Tools and system prompt are otherwise unchanged. A reviewer read further switches in the binary that key on `sdk-*` (the question preview format, an Artifact tool gate, background memory consolidation); those are not measured.
