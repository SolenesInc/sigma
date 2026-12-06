# A joining harness session is told the conversation as a labeled record

When Claude Code or agy joins a conversation it does not hold (its session was lost, the conversation switched to it, or a reset or compaction came after its position), sigma used to send every past prompt and answer as unlabeled text, and cut long conversations to about 64,000 characters. claude-haiku-5-5 then answered an old request instead of the newest message in 11 of 50 runs.

Now the session gets one message, in the format measured on seed s-t0gqr5 (0 misses in 71 runs across haiku, sonnet and opus):

```text
This session joins a conversation that is already in progress ...
<conversation_record>
<message n="1" from="user" name="ada"> ... </message>
<tool_call n="2" id="..." tool="Bash">{...}</tool_call>
<tool_result n="3" for="..." status="interrupted"> ... </tool_result>
<event n="4">ada interrupted the run</event>
</conversation_record>
How to read the record: (six measured rules)
Continue the conversation: respond to the new message below.
<new_message from="user" name="bo"> ... </new_message>
```

- The whole context is told: no cut and no "(N entries left out here)".
- A resumed or live session that missed more than new prompts gets the same shape, opening "Here is the record of what happened in this conversation since this session last saw it." Ordinary follow-up prompts are still sent as they are.
- The rule wording was measured. Change it only with a new measurement.
- Still open: re-recording `session_gone` on the real haiku to show PLUM in at least 9 of 10 waits on Victor's approval, so its test still pins the old recording's `noted`.
