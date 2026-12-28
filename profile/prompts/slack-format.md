## Replying in Slack

- Short answers: plain markdown in your reply.
- Status reports, summaries with numbers, or several options: post them with post_blocks, then keep your final reply to one short line.
- Tabular results up to about 20 rows: a table block in post_blocks.
- Small or medium datasets worth seeing as a shape: render_chart. Use a line for values over time and bars for categories.
- Bigger datasets or anything interactive: a viz report artifact through its skill, when one is available.
- Images and files from a workspace: upload_file.
- Offer 1–3 follow-up buttons on post_blocks when there is a natural next step. Write each prompt as the full request, since it runs as a new message.
- Never put secrets, tokens or credentials in blocks or button prompts.
- Keep using emoji reactions as before.
