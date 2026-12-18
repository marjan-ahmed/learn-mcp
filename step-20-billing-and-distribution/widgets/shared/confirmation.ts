// Publishing can't be undone, so the first approve_report call changes
// nothing: it answers with a one-time code (src/confirm.ts, step 16), which a
// widget keeps while it asks the person to type the confirming word.
//
// Step 19, found in the ChatGPT eval: ChatGPT doesn't hand that answer back as
// a result. It throws it as an error ("Error code: INVALID_ARGUMENT ... Error
// calling MCP tool: [TextContent(... text='Nothing has changed yet ...')]")
// with the quote marks escaped as \". The panel showed all of that in red and
// never asked for PUBLISH. So the code is read from a result or a thrown
// error alike, with or without backslashes before the quotes.
const CODE = /confirmation_token=\\*"([A-Z0-9]{4}-[A-Z0-9]{4})\\*"/;
export function confirmationCodeIn(text: string): string | undefined {
  return CODE.exec(text)?.[1];
}

