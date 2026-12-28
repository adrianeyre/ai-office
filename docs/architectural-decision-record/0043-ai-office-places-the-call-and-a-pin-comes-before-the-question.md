# AI Office places the call, and a PIN comes before the question

A call can ask the Owner what is holding work up, and carry on with the answer. But a caller's number can be faked, anyone may pick up a ringing phone, and voicemail records what it hears. So **AI Office only ever rings the Owner's confirmed number. It says nothing about the work until the PIN is entered, and an answer counts only once it has been read back and accepted with a key.** ([PRD](../product-requirements-document/texts-and-calls.md), FR-720 to FR-738.)

## Considered Options

- **Let the Owner ring or text AI Office**: handy, but it would trust a number that can be faked, and would leave a line open to everyone.
- **Ring and ask at once, with no PIN**: simplest, but voicemail and whoever picks up would hear about private work and could answer.
- **Recognise the Owner's voice**: nothing to remember, but a voice can be copied, and AI Office would keep a voiceprint.
- **A Model that talks**: more natural, but it could be talked into things, would send whole conversations to one more service, and costs more a minute.
- **Ring, PIN, one question, read back, a key** (chosen).

## Consequences

- A call that asks needs a public HTTPS address, since Twilio fetches each step from AI Office. Without one, calls name only the Floor and the kind of Notice, which voicemail may record.
- That address is a new way in without a session. It takes only signed requests for a call in progress, and is part of the next pen test.
- Twilio handles the PIN, the question and the answer. The PIN is therefore used for nothing else, and approves nothing.
- A phone taken over by moving its number rings somewhere else, but still meets the PIN.
- Answering takes a little longer than talking to a person would. That is the price of never acting on what was misheard.
