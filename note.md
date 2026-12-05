The user: "lets remove the 'remove' button for agy, and if we store state about 'attn installed agy on this host', lets remove that kind of tracking. We do not need to track that. We support installing but not uninstalling."

attn dropped its Remove button and `chat_remove` (attn 809b3e071), so nothing calls `install/remove` or reads `canRemove`. Sigma drops both:

- protocol: `install/remove` (`RemoveInstall`) and the health field `canRemove` are gone; PROTOCOL_VERSION stays 6, since attn binds to exactly 6 and no longer uses either. The version comment no longer says a 5 serves them.
- Setup: `removeInstall` and `canRemove` go; `OwnProgram` loses `remove` and `present`; the agy installer keeps one install at a time and its generation.
- Tests: the three install/remove tests and the PATH-agy remove test go; the shared-provider test keeps its promise that every agy provider of the home reports the install.
- verify-sigma feature map: `agy-install-remove` and its recipe are gone.
