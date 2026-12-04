# A credential_command's turned-down token is never sent again

After ChatGPT turned a credential_command's token down twice, the next run
asked the command again and sent whatever it printed, even the same token,
while `providers/list` already said signed out. Now a token ChatGPT turned
down is refused when the command prints it again: the run ends `signed_out`
with `ChatGPT turned down the token \`<command>\` prints` and sends nothing,
and a different token from the command is used as soon as it arrives.
