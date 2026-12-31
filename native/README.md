# What both native apps share

`keeper-doc` is a page's document, in Rust, for the iPhone and the Android app
(`specs/epics/keeper-phones`). It opens the Yjs document that the server sends,
gives the page as plain blocks to draw, and turns one edit into the smallest
change of that document, to send back.

**The rule it is built on:** never rebuild a page from what is on the screen. A
block, a style or a property that this version does not know is still there
after every edit, because nothing here touches it.

| | |
|---|---|
| Yjs | [`yrs`](https://github.com/y-crdt/y-crdt), MIT, by the Yjs project |
| Kotlin and Swift | written by [UniFFI](https://github.com/mozilla/uniffi-rs), MPL-2.0, by Mozilla; made at each build, never committed |

## Tests

Two files in `keeper-doc/fixtures` hold it to the website's editor:
`documents.json`, a page with every block, made by `tests/blocks`, and
`edits.json`, the changes this crate sends, which `tests/blocks` takes in and
reads back with BlockNote.

```bash
cd native/keeper-doc && cargo test
cd apps/android && gradle :document:test
apps/ios/scripts/document.sh --host && cd apps/ios/KeeperDocument && swift test   # a Mac
```

When `packages/blocks/src/schema.ts` changes its version, `documents.json` is
out of date and its test says so. Add the new block to that test, make both
files again (its head says how), and raise `SCHEMA_VERSION` here once this
crate knows what it may and may not edit. Until then the apps only read a page
that the newer version wrote.
