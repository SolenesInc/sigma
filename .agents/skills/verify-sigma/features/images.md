# Images

People and tools attach images; large ones are prepared off the server's line, and a model without image input still works.

## Sub-features

- `image-input` [kernel] Images in user input (R245-305): A person attaches a screenshot
- `image-tool-result` [kernel] Images in tool results (R279, §7.3): Tools show pictures to the model
- `image-worker` [kernel] Image preparation in a worker, node variant (R245-305, `images/node`): Large photos get resized without blocking the server
- `image-placeholder` [kernel] Placeholder for a model without image input (R245-305): Switching to such a model still works
- `image-attach` The client path for image attachments in `sigma exec` and the wire (R245-305): People send images from a client, and the message's timeline row names them

## How to get to it

### People

- `sigma exec "<prompt naming an image file>"` attaches each image file the
  prompt names, anywhere in it: PNG, JPEG, GIF, WebP and BMP files, by
  absolute path, a path relative to the conversation's folder, `~/`, a quoted
  or backslash-escaped path, or a `file://` URL. The text is sent as written,
  path included, and the timeline shows `with <names>` under the message. An
  image the server refuses exits 1 with its reason.

### Agents

- Call `conversation/submit` with `images`: `[{name, data, mimeType}]`, `data`
  the file's bytes in base64. The server prepares each image to the model's
  limits (2000x2000 pixels and 4.5 MiB of base64 unless the model says
  otherwise), resizing or converting it, places them after the text, and
  names them in the user entry's `images`. An image it cannot decode or make
  fit refuses the whole input with `UnreadableImage` naming it.

## Driving it with drive.ts

Preconditions: a run made with `drive.ts r up --fake-openai text_answer`,
and a PNG at `/tmp/sigma-verify/r/Screen Shot.png` (any screenshot; a space in
the name checks the escaping).

- **Sent.** Run `drive.ts r serve` and `drive.ts r client`, then
  `drive.ts r sigma exec --provider openai 'what is this? /tmp/sigma-verify/r/Screen\ Shot.png'`:
  stdout `Hello there`, exit 0. `drive.ts r rpc conversation/list` for the
  `<id>`, then `drive.ts r timeline <id> --save attached.timeline.txt`:
  `ada: what is this? /tmp/sigma-verify/r/Screen\ Shot.png` over
  `with Screen Shot.png`, then `sigma: Hello there` and `── idle`.
  `evidence/fake-openai.ndjson` shows the request's user message as
  `input_text` then `input_image` with a `data:image/png;base64,` URL; its
  row is `differs` only in that input.
- **Committed.** `drive.ts r watch <id> --save attached`: the `sigma.user`
  entry's data has `images: ["Screen Shot.png"]` and its message an `image`
  block.
- **Refused.** `drive.ts r rpc conversation/submit '{"conversation": "<id>", "requestId": "bad-1", "author": {"id": "ada", "name": "ada"}, "text": "look", "images": [{"name": "broken.png", "data": "bm9wZQ==", "mimeType": "image/png"}]}'`
  answers `UnreadableImage` naming `broken.png`, and nothing is added:
  `drive.ts r timeline <id> --save refused.timeline.txt` still ends
  `sigma: Hello there` over `── idle`.

## Sources

Feature ledger area O: spec §7.3; README Tools.

## Contexts

- **Provider.** ChatGPT gets each image as an `input_image`; Claude Code as an
  `image` block beside the text (`image-input`); a model without image input
  sees a placeholder (`image-placeholder`).

## Tests

Wire, `packages/sigma/test/timeline.test.ts`:

- skills-attach, image-attach: a person's message reads with the skills it named and the images sent with it, to the client that watched and one that opens it later

Stack, `packages/sigma/test/stack.test.ts`:

- image-attach: sigma exec sends an image file its prompt names, resized to fit, and refuses one it cannot decode
- image-attach: sigma exec with --cwd reads an image its prompt names from that folder

Provider, `packages/sigma/test/openai.test.ts`:

- image-attach: images sent with a prompt reach the model after its text, one past its limits resized, and every client sees their names
- image-attach: an image the server cannot decode is refused by name, and nothing is submitted

Package, `packages/tools/test/images.test.ts`:

- image-input, image-tool-result: an attached image and an image read from a file reach the model as images

Package, `packages/claude/test/claude.test.ts`:

- image-input: an image in a prompt reaches Claude Code beside its text

## Gotchas

- `sigma exec` reads the file from the machine it runs on, so a path names a
  file there, not on the server's machine.
- A path to a file that is not an image, or a `.png` that is something else,
  stays plain text: nothing is attached.
