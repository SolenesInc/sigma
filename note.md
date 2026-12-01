# Sigma removes the agy it installed

`install/remove` takes away the agy Sigma downloaded into
`<SIGMA_HOME>/runtime/agy`, and the provider is `not_installed` again, ready
to install. It never touches an agy on PATH. It succeeds when there is
nothing to remove, and is refused while an install of that copy runs.
`providers/list` says `canRemove` while Sigma's copy is there.

- A conversation's agy process keeps running from a removed program until
  it closes (measured on Linux); the next one finds none.
- A running install now holds the server's lifetime, so the 30 s idle grace
  never ends a download whose client left.
- Protocol 5. A real install and remove were driven on Linux with
  `drive.ts <run> up --download-agy`.
