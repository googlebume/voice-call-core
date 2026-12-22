# @livekit/agents-plugin-google 1.12.0, modified

Built files (ESM) of `@livekit/agents-plugin-google` 1.12.0 by LiveKit, Apache-2.0 (see LICENSE),
with the changes of `patches/@livekit%2Fagents-plugin-google@1.12.0.patch` in this repository.

Why it is bundled: a package cannot ship a dependency patch to its consumers, and without these
changes Gemini Live goes silent after the caller interrupts it and takes no text prompts mid-call.

How to update: `node scripts/vendor-google-plugin.mjs` after the patch applies to the new version.
