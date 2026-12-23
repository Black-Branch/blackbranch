# The reference transcriber

A small program that gives your site live subtitles while you stream, and puts a transcript on the
past stream after it, using a speech-to-text model of your choice. It runs on any computer that
hears your stream's sound (usually the one you stream from).

It listens to one sound input, finds speech by loudness, sends each stretch of speech to your speech
server, and sends the words to your site. It talks to the site only through the published contract
(the wiki's **Subtitles** page): it never needs more than the captions token.

## What you need

- **Node 20 or newer.** Windows: `winget install OpenJS.NodeJS.LTS`. macOS: `brew install node`.
  Linux: your distribution's `nodejs` package, or nodejs.org.
- **ffmpeg**, which reads the sound input. Windows: `winget install Gyan.FFmpeg`. macOS:
  `brew install ffmpeg`. Linux: your distribution's `ffmpeg` package.
- **A speech server** that answers the OpenAI-style `POST /v1/audio/transcriptions`: whisper.cpp's
  server, a faster-whisper server, LocalAI, or a hosted service.
- **Live subtitles switched on** on your site, and its captions token (the wiki's **Subtitles** page).

Download `transcriber.mjs` and `transcriber.example.json` into one folder. Nothing else is installed.

## Settings

Copy `transcriber.example.json` to `transcriber.json` beside the program and fill it in:

| Setting | What it is |
|---|---|
| `site.api` | Your site's api address, for example `https://api.example.com` |
| `site.token` | The captions token (`CAPTIONS_INGEST_TOKEN` on your server) |
| `input.device` | The sound input's name, as `--list-inputs` shows it |
| `input.file` | Instead of `device`: a sound file, played at real speed (for trying it out) |
| `input.threshold` | Optional. How loud counts as speech (RMS, full scale 1.0); 0.015 if not set |
| `speech.url` | The speech server's address, without `/v1/…` |
| `speech.model` | The model's name, as that server calls it |
| `speech.key` | Optional. Sent as `Authorization: Bearer <key>` only when set |
| `speech.language` | The language spoken, `en` if not set |

Changing the model means changing `speech.url`, `speech.model` and `speech.key`, nothing else. The
key and the token are never printed.

To find your sound input's name:

```
node transcriber.mjs --list-inputs
```

On Windows the name is the one in quotes after `"audio"` lines; on macOS the number or name of an
audio device; on Linux a PulseAudio or PipeWire source name (`default` is your default input).

Then start it, and leave it running while you stream:

```
node transcriber.mjs
```

(`--settings <file>` reads another settings file.)

## What it does

- Every 15 seconds it asks your site whether you are live. While you are, each stretch of speech
  (it ends at a pause, or after about 15 seconds) goes to the speech server and its words go to the
  site as a finished line; between lines it sends a keep-alive at least every 5 seconds. Nothing is
  sent, and nothing goes to the speech server, while you are not live.
- When the site stops saying live, it switches the subtitles off and posts the whole stream's
  transcript once, for the past stream's subtitles (a failed post is tried again a few times).
- Every finished line is also written to `transcripts/<stream id>.jsonl` beside the settings file,
  so a stream that resumes under the same id, or a restart of this program while live, carries on and
  the transcript at the end is still the whole stream's. Files older than 14 days are removed.
- Word times come from the speech server where it gives them; otherwise every word of a stretch gets
  the stretch's start and end.
- A speech server that fails or answers an error loses that one stretch (one log line); the program
  goes on.

Not included: echo handling, several sound sources, speaker labels, the sound print.

## Why it is built this way

- **Node, one file, no packages.** Node is what the rest of Black Branch is written in, so the
  program's tests run with the project's own; `fetch`, `FormData` and `Blob` are built in, so there
  is nothing to install from npm and nothing to update. On Windows Node is one installer. The
  alternative not taken: a single Go binary would need nothing installed, but it needs a build and a
  signing pipeline for three systems.
- **ffmpeg for sound.** It opens every system's sound inputs the same way and hands over 16 kHz mono
  samples, which is what speech models take.
- **The speech server is yours.** Any server that answers the OpenAI-style transcription request
  works, local or hosted, and it is the only thing that changes when you change model.
