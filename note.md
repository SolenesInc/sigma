# Sigma has no TUI

Clients draw what the server commits, and attn will be the first. The terminal UI and its 59 screen tests are gone, along with OpenTUI, Solid and xterm. `sigma` with no subcommand prints its help, and people use `sigma exec`, `ephemeral`, `login`, `logout` and `serve`. Every promise the screen tests guarded is now guarded by a timeline, stack or provider test, or was a TUI-only promise and left the feature map (21 use cases). `bun run check` loses its slowest part.

Trade-off: attn starts `sigma --conversation <id>` in a pane today, and that launch now fails with "Unrecognized flag". The plan accepts this (s-t2cnjc, D11): attn's Sigma integration is experimental and will draw the timeline instead.
