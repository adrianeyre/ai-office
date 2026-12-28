# Reaching the Owner

Ways to hear from AI Office, answer it and hand it work away from your desk,
and two more ways it can find work to do: [Telegram](#telegram),
[texts and calls](#texts-and-calls), [dictation](#dictation),
[Hooks a webhook runs](#hooks-a-webhook-runs) and
[Skills proposed from work that repeats](#skill-proposals). Each can cost
money, so each is a [Paid Feature](#paid-features): off until you turn it
on, and stopped at a limit you give it.

## Paid Features

**General Settings → Paid Features** has every optional feature that can
cost money, on one card. Each has its switch, what it costs money for, its
monthly limit, what it used this month, and what it still needs before you
can turn it on.

- **All start off**, after an install and after an upgrade. Importing a
  configuration never turns one on. The card says which ones it had on.
- **Turning one on asks for a monthly limit.** Telegram, Webhook Hooks and
  Skill Proposals are limited in tokens, Texts and Calls share one limit in
  money, and Dictation takes either. A limit in money is given in the
  Office's currency, and kept in US dollars at that day's rate.
- **The switch and the limit are checked just before the money is spent**,
  not only on the page: before every Model call, text and phone call.
- **Token Caps and Spend Caps still apply** to what a Model uses. The lowest
  one reached stops it.
- **A text or a call is counted at its estimated cost first**, and corrected
  once Twilio gives the price. One that would pass the limit is not sent.
- **Turning one off** stops new use at once and keeps its settings. **Turn
  all off** does this for every one of them.

A Notice comes at 80% and at 100% of a limit, once each a month. It is never
sent by the feature that reached its limit. A month begins on the first, in
the Office's time zone. Costs are estimates, not your bill.

## Telegram

## Texts and calls

## Dictation

A microphone beside the boxes you write in turns what you say into text. It
is by the message box of a Manager chat, by your own answer to each question
of a Grilling Session, and by the answer to an Open Decision about an issue.

### Set it up

1. In **AI Settings → Dictation**, name the **Dictation Model**: one that
   turns speech into text, from an AI Account of yours. Suggestions show as
   you type.
2. The Model needs a price, so that its cost can be counted. Most suggested
   ones have one. For another, set it under **AI Settings → Model prices**: a
   price for tokens or for a **minute of audio**, 0 if it costs nothing.
3. In **General Settings → Paid Features**, turn **Dictation** on with a
   monthly limit. A Model billed by the minute needs a limit in money, since
   it may report no tokens.

These AI Accounts can turn speech into text: an API key of OpenRouter, Grok,
Gemini, Qwen or Z.ai (up to 30 seconds at a time), your own Ollama server, and
an OpenAI-compatible endpoint, which OpenAI's own API is. Coding plans and
subscriptions cannot.

### Use it

- **Press the microphone** and speak. The line under the box shows that it
  is recording, and for how long. Press the button again to stop. It stops
  by itself at 5 minutes.
- **Your words arrive at the cursor.** Nothing you wrote is replaced, and
  nothing is sent until you send it. A command such as `/goal` that you say
  is only text until then.
- **If the Model fails**, press **Try again**. You need not speak again. The
  recording is kept in the page until its text arrives, you discard it or you
  leave the page.
- **By keyboard**, the button is reached with Tab and pressed with Enter or
  Space. A screen reader says when recording starts and stops, and when the
  text has arrived.

### When there is no microphone

The button is hidden while something is missing, and **AI Settings →
Dictation** says what: no Model, no price, or Dictation turned off.

Browsers give a page the microphone only over **HTTPS**, or at `localhost` on
the computer AI Office runs on. At a plain `http://` address the button is
hidden, and the settings say why.

If the browser refuses the microphone, allow it in the browser's settings for
the site, from the icon beside the address. On a phone, check too that the
phone lets the browser use the microphone.

### What is kept

The recording goes to the Model's AI Provider and nowhere else. AI Office
keeps neither it nor its text: not on disk, in a log or in the request
history, even when bodies are kept. The history has the Model, how long the
audio was and what it cost. Each one counts as a call of the Floor's Manager
towards its Token Caps, Spend Caps and Dictation's own limit.

### For your own tools

`POST /v1/audio/transcriptions` on the AI Gateway takes OpenAI's request, so
a tool made for OpenAI can use it. A Gateway Key may use it only once you
tick **May turn speech into text** for it in **API Key Management**, which
asks for your password.

- The file is WAV, MP3, FLAC or Ogg, at most 10 minutes and 25 MB. What is
  not sound is refused.
- It answers in `json` or `text`, and does not stream.
- A tool's requests do not count towards Dictation's limit, but do count
  towards its Token Caps and your Spend Caps. A Model billed by the minute
  that reports no tokens counts towards Spend Caps only.

## Hooks a webhook runs

## Skill Proposals
