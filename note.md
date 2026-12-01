# Sigma installs agy when the machine has none

A machine with no `agy` used to leave an agy chat only able to fail. Now
`providers/list` reports agy as `not_installed` with `canInstall`, and
`install/start` downloads Google's agy for the platform, checks it against
the sha512 in Google's manifest, and keeps it in `<SIGMA_HOME>/runtime/agy`.
It runs from there when PATH has no agy. `install/watch` shows every client
the install's phases (`downloading` with a fraction, `verifying`, then its
end), and `install/cancel` stops it.

- An `agy` on PATH always wins and is never replaced. agy updates itself in
  place, so Sigma downloads once and never over a program that is there.
- An install works in a folder of its own and moves the program in last, so a
  failed, cancelled or interrupted install leaves nothing behind.
- Install states are committed (`sigma.installs`) before anyone sees them,
  the same way sign-ins are. The sign-in log became `setup-log.ts` and serves
  both.
- Protocol 4. Tests run against a fake of Google's downloads. A real download
  and a real cancel were driven on Linux with `drive.ts <run> up --download-agy`:
  1.5.21, about 104 MB, 8.7 s.
