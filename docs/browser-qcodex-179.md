# Files and browser QCodex 0.179

**20 December 2026** · [Files source 949fccf1](https://github.com/CC-David-CC/files/tree/949fccf1db467be8519aab0851c623207bee9e4d) · [WebOS source 12f69a08](https://github.com/CC-David-CC/WebOS/tree/12f69a08059add02c2d55c896c86af15d8858b2f)

On signed viewer `e0108600`, **two Files functions** were offered among 28 app functions. The 274-function review catalog includes the same pair. In the browser, guest Bash and QCodex can also read or change the entire signed-in Files drive under `/workspace`. Disconnecting an editor leaves that drive available. A guest using Files without an account has temporary storage in the current tab.

## Open the intended copy

1. In **System Tools → Files**, choose **Search files** and enter a filename or part of it. Use **This folder only** to narrow the results. Select a match to reveal it, compare the folder path and choose **Open** or press **Enter**.
2. In signed-in **qcodex**, try “Open Report.docx. If several copies match, ask me which one. Leave the contents unchanged.”
3. Reply with the exact displayed path, such as `/workspace/Documents/Report.docx`, or a number from the current list. You can also click a location. After a restart or a change in the folder, use a fresh list or the full path. Check the filename and linked window in **Apps**.

[`mcp__files__open_document`](../src/open-document.mjs) accepts `file` as an exact filename or absolute guest path. It checks a complete inventory of at most 2,048 entries and up to eight matches. A folder or revision change can stop the open. If the result is uncertain, check Files and the editor before trying again.

The source maps DOCX to WordCraft, XLSX to GridCraft, PPTX to DeckCraft, PDF to PdfCraft, SC to SolidCraft, PCRAFT to PhotoCraft and DXF to CADCraft. Use **Open With** for OpenCADStudio on DXF. The mapping describes available routes in source. Only WordCraft had its editor MCP functions enabled in this signed profile.

## Convert a short recording

In Files, select a recording and choose **Convert** or open its menu and choose **Convert audio**. Check the destination name, choose **Convert**, then **Save new copy**. Use **Open copy** when available. Compare playback and duration with the original.

> Convert /workspace/Audio/Clip.wav to Clip.flac. Keep the original and tell me the duration.

[`mcp__files__convert_audio`](../src/convert-audio.mjs) takes `file` as the complete source path and `output` as a new filename in the same folder. It converts between 16-bit PCM WAV and 16-bit FLAC, mono or stereo, at [supported sample rates](../src/audio-conversion.mjs). Limits are 16 MiB input and 15 MiB decoded. Metadata is omitted. This workflow covers audio only.

The [pinned FFmpeg engine](https://github.com/CC-David-CC/engine-ffmpeg/tree/f076ef7e2a765721c9e858bf6c737f0d0c5391bb) runs in a browser worker inside the Files workflow. Files uses React, Chonky, WebOS storage and a [checked copy operation](../src/checked-copy.mjs). It checks the source revision, rejects occupied names and verifies saved bytes. If interrupted, look for the new copy before retrying. A save may already have reached storage.

## Verification and gaps

| Evidence | What it covers |
| --- | --- |
| Live signed WordCraft on `e0108600` | An R730 request edited a linked DOCX copy. A fresh download, XML inspection and reopen confirmed the bold heading, corrected quantity and typed note. The original stayed unchanged. An initial version lookup returned 404 before successful storage operations. |
| Isolated ARM64 selection | A scripted provider and simulated editor opened only the chosen path. An old number after restart opened nothing. A fresh full path worked. See [selection checks](../tests/open-document.test.mjs). |
| Isolated browser FFmpeg | Eight manual and scripted Chromium runs across Intel and SwiftShader, desktop and touch emulation. WAV → FLAC → WAV preserved 132,000 samples and playback worked. See [conversion checks](../tests/convert-audio.test.mjs) and the [engine test](../tests/audio-engine.py). |

Still open are signed natural-language duplicate selection and conversion with live storage, plus physical phone checks for those paths. The [earlier Galaxy S10+ test](webos-qa/PHONE.md) covered upload and editor handoff on an earlier Files revision.
