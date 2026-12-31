//! The other half is tests/blocks/src/native-document.test.ts: read its head first.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use keeper_doc::{Block, DocError, PageDoc, SCHEMA_VERSION};
use serde_json::{json, Value};

const DOCUMENTS: &str = include_str!("../fixtures/documents.json");

fn documents() -> Value {
    serde_json::from_str(DOCUMENTS).unwrap()
}

fn open(name: &str) -> std::sync::Arc<PageDoc> {
    let all = documents();
    let state = all["documents"].as_array().unwrap().iter().find(|d| d["name"] == name).unwrap()["state"].as_str().unwrap().to_string();
    PageDoc::open_as(B64.decode(state).unwrap(), SCHEMA_VERSION, Some(11)).unwrap()
}

fn block(doc: &PageDoc, id: &str) -> Block {
    doc.blocks().into_iter().find(|b| b.id == id).unwrap_or_else(|| panic!("no block {id}"))
}

fn words(doc: &PageDoc, id: &str) -> String {
    block(doc, id).spans.iter().map(|s| if s.atom.is_some() { "\u{FFFC}".to_string() } else { s.text.clone() }).collect()
}

/// `(name, document, block, (at, remove, text))`, the text's places in UTF-16 units.
type Replacement = (&'static str, &'static str, &'static str, (u32, u32, &'static str));

fn replacements() -> Vec<Replacement> {
    vec![
        ("at the end of a title", "every", "title", (25, 0, ", at last")),
        ("at the start", "every", "title", (0, 0, "Our ")),
        ("in the middle", "every", "h2", (5, 0, "really ")),
        ("inside bold", "every", "styled", (9, 0, "ooo")),
        ("a bold word for another", "every", "styled", (7, 4, "strong")),
        ("across styles", "every", "styled", (5, 20, "; ")),
        ("inside a link", "every", "styled", (36, 1, "one")),
        ("everything taken out", "every", "quote", (0, 22, "")),
        ("into an empty block", "every", "empty", (0, 0, "Hello")),
        ("before a mention", "every", "atoms", (4, 0, "dear ")),
        ("right after a mention", "every", "atoms", (5, 0, ",")),
        ("over a mention", "every", "atoms", (2, 6, "")),
        ("a mention for a word", "every", "atoms", (4, 1, "Ben")),
        ("Malayalam", "every", "scripts", (8, 0, " എല്ലാവർക്കും")),
        ("an emoji of several characters taken out", "every", "scripts", (25, 8, "")),
        ("in a block two deep", "every", "bullet-in-in", (6, 0, " of")),
        ("in a column", "every", "in-column", (0, 4, "Right")),
        ("in code, with a new line", "every", "code", (12, 0, "\nlet c;")),
        ("in a callout", "every", "callout", (16, 0, "!")),
        ("beside a block nobody knows yet", "future", "after", (8, 0, " all")),
    ]
}

#[test]
fn makes_the_changes_the_website_checks() {
    let mut edits = Vec::new();
    for (name, document, id, (at, remove, text)) in replacements() {
        let doc = open(document);
        let before: Vec<u16> = words(&doc, id).encode_utf16().collect();
        let update = doc.replace(id.into(), at, remove, text.into()).unwrap_or_else(|e| panic!("{name}: {e}"));
        let mut want = before[..at as usize].to_vec();
        want.extend(text.encode_utf16());
        want.extend(&before[(at + remove) as usize..]);
        assert_eq!(words(&doc, id), String::from_utf16(&want).unwrap(), "{name}");

        // The change alone, taken in by another copy of the page, gives the same page.
        let other = open(document);
        other.apply(update.clone()).unwrap();
        assert_eq!(other.blocks(), doc.blocks(), "{name}");
        assert!(update.len() < 400, "{name}: {} bytes for one edit", update.len());
        edits.push(json!({ "name": name, "document": document, "block": id, "replace": { "at": at, "remove": remove, "text": text }, "update": B64.encode(update) }));
    }
    for (name, id, checked) in [("a to-do ticked", "todo", true), ("a tick taken off", "done", false)] {
        let doc = open("every");
        let update = doc.set_checked(id.into(), checked).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&block(&doc, id).props).unwrap()["checked"], checked);
        edits.push(json!({ "name": name, "document": "every", "block": id, "checked": checked, "update": B64.encode(update) }));
    }

    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/edits.json");
    let made = format!("{}\n", serde_json::to_string_pretty(&json!({ "edits": edits })).unwrap());
    if std::env::var_os("UPDATE_FIXTURES").is_some() {
        std::fs::write(path, &made).unwrap();
    }
    assert!(std::fs::read_to_string(path).unwrap() == made, "fixtures/edits.json is not what this version makes: see the head of native-document.test.ts");
}

#[test]
fn reads_what_the_website_reads() {
    fn look(blocks: &Value, parent: Option<&str>, depth: u32, out: &mut Vec<(String, String, Option<String>, u32, Value)>) {
        for b in blocks.as_array().unwrap() {
            let id = b["id"].as_str().unwrap();
            out.push((id.into(), b["type"].as_str().unwrap().into(), parent.map(Into::into), depth, b["props"].clone()));
            look(&b["children"], Some(id), depth + 1, out);
        }
    }
    let all = documents();
    let mut want = Vec::new();
    look(&all["documents"][0]["blocks"], None, 0, &mut want);
    let got = open("every").blocks();
    assert_eq!(got.len(), want.len());
    for (b, (id, kind, parent, depth, props)) in got.iter().zip(want) {
        assert_eq!((&b.id, &b.kind, &b.parent, b.depth), (&id, &kind, &parent, depth));
        assert!(b.known, "{kind} is of this version");
        let mine: Value = serde_json::from_str(&b.props).unwrap();
        for (name, value) in props.as_object().unwrap() {
            assert_eq!(mine[name], *value, "{id}.{name}");
        }
    }
    let styled = &got.iter().find(|b| b.id == "styled").unwrap().spans;
    assert_eq!(styled[0].marks, []);
    assert_eq!(styled[1].text, "bold");
    let colour = styled[3].marks.iter().find(|m| m.name == "textColor").unwrap();
    assert_eq!(colour.value, "red");
    let link = styled.iter().find(|s| s.text == "a link").unwrap();
    assert!(link.marks.iter().any(|m| m.name == "link" && m.value == "https://example.com/a?b=c"));
}

#[test]
fn shows_a_block_it_does_not_know_and_leaves_it() {
    let doc = open("future");
    let future = block(&doc, "future");
    assert_eq!((future.kind.as_str(), future.known, future.editable), ("hologram", false, false));
    assert!(matches!(doc.replace("future".into(), 0, 0, "x".into()), Err(DocError::NotEditable)));
    assert!(matches!(doc.replace("divider".into(), 0, 0, "x".into()), Err(DocError::NoSuchBlock)));
}

#[test]
fn refuses_what_would_spoil_the_text() {
    let doc = open("every");
    let before = doc.state();
    // In the middle of an emoji, past the end, a to-do's tick on a paragraph.
    assert!(matches!(doc.replace("scripts".into(), 26, 0, "x".into()), Err(DocError::OutOfRange)));
    assert!(matches!(doc.replace("title".into(), 0, 999, "".into()), Err(DocError::OutOfRange)));
    assert!(matches!(doc.replace("title".into(), u32::MAX, 2, "".into()), Err(DocError::OutOfRange)));
    assert!(matches!(doc.set_checked("title".into(), true), Err(DocError::NotEditable)));
    assert_eq!(doc.state(), before);
}

#[test]
fn only_reads_a_page_from_a_newer_app() {
    let state = open("every").state();
    let doc = PageDoc::open(state, SCHEMA_VERSION + 1).unwrap();
    assert!(!doc.writable());
    assert!(doc.blocks().len() > 30);
    assert!(matches!(doc.replace("title".into(), 0, 0, "x".into()), Err(DocError::TooNew)));
    assert!(matches!(PageDoc::open(vec![1, 2, 3, 250], 9), Err(DocError::Unreadable)));
}

#[test]
fn two_people_typing_both_stay() {
    let (a, b) = (open("every"), PageDoc::open(open("every").state(), SCHEMA_VERSION).unwrap());
    let from_a = a.replace("last".into(), 7, 0, " of it".into()).unwrap();
    let from_b = b.replace("last".into(), 0, 3, "This is the".into()).unwrap();
    a.apply(from_b).unwrap();
    b.apply(from_a).unwrap();
    assert_eq!(words(&a, "last"), "This is the end of it");
    assert_eq!(a.blocks(), b.blocks());
}
