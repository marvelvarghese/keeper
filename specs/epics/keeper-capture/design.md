# keeper-capture — design

## 0. What exists

- Web: `getDisplayMedia({ audio, video })` returns the tab's video track, and
  `capture.ts` stops it at once.
- macOS: `keeper-audio/src/capture/macos.rs` runs ScreenCaptureKit for audio
  with a 2×2 picture. The Screen Recording permission is already asked for.
- Windows: audio through WASAPI loopback, no screen capture.
- `keeper-whisper` on the desktop; the global-shortcut plugin; `calls.rs`,
  which knows which app a call is in.

## 1. Snapshots in the browser

With snapshots on, the video track is kept at 1 frame a second and at most
1920 wide. Every 5 seconds a frame is drawn small and grey, hashed, and compared
with the last one kept. A changed picture that is still there 5 seconds later
is uploaded: this skips animations, scrolling and talking heads.

`displaySurface` must be `browser` or `window`. A whole screen may show
anything, so nothing is taken and the panel says why.

```
kg_snapshots (id, org_id, meeting_id, file_id, at_ms, hash, width, height)
```

The picture is a file of the page (KF), WebP, so access, trash, purge and
export are the page's. Deleting a snapshot deletes the file and any block that
shows it asks first.

## 2. In the notes

Enhance gets up to 20 pictures with their times (KV-5's image input), chosen by
how long each was shown. It places one by naming its number; the server turns
that into an image block and ignores numbers it did not give. No text read from
a slide is treated as an instruction.

## 3. On the desktop

One interface in a new crate, `keeper-snap`: `frames(window) -> changed
pictures`, with the same hash and rules.

- macOS: a content filter for the call app's window. The app from `calls.rs`,
  the largest on-screen window of it.
- Windows: `Windows.Graphics.Capture` for the same window. Windows draws its
  own yellow border on older versions; it cannot be hidden there.
- Linux: not offered. The portal asks each time and gives no window identity.

A window showing the gallery rather than slides would keep faces. Pictures that
change constantly fail the "still there 5 seconds later" rule, which removes
most of it. KY-3 measures it on real calls before it ships.

## 4. Voice typing

Hold the shortcut, speak, release. Audio goes to `keeper-whisper` in memory and
is dropped. Text is trimmed of fillers by rule, not by a model, so it works
offline and nothing leaves the device.

- In Keeper the text is inserted through the editor as one undo step.
- In other apps the clipboard is saved, the text pasted, and the clipboard put
  back. macOS needs Accessibility for the paste; Keeper asks only when the
  member turns this on. If the system says secure input is on, nothing is
  pasted.

It does not start while Keeper records the microphone.

## 5. Out of scope

Video, whole-screen capture, reading text from slides as a separate step (the
model sees the picture), Apple Watch, phone calls, phone keyboards.
