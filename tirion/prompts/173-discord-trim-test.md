Add one test to the end of test/handover/discord.test.ts. Change nothing else. You do not need to read any source file: everything you need is here. Append the test with one shell command, then run it once.

The function trimEmbedText in src/handover/discord.ts shortens a Discord embed whose text is over 6000 characters. No test reaches it yet. It runs inside buildDiscordMessage(model, { headline }).

The test, in its own describe block "trimEmbedText over the limit":
- Build the model with the helper makeModel that the test file already has. Give it treatments with 10 entries whose title is 200 characters long, complications with 10 entries of { kind: "rejected fix", job: "job-9", text } whose text is 200 characters long, and doctor with 10 strings of 200 characters. Take one treatment of makeModel() and copy it with a new title.
- Call buildDiscordMessage with a headline of 5000 characters.
- Check that the sum of the title, the description and every field's name and value is at most 6000 characters; that the description is at most 4096; that every field value is at most 1024; and that the first field is still called "Fixed".

Run: npx vitest run test/handover/discord.test.ts
It must pass. If the sum is over 6000, that is a real bug in trimEmbedText: say so in your answer and do not change the check.
