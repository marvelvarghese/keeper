//! The other half is tests/blocks/src/native-document.test.ts: read its head first.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use keeper_doc::{Block, DocError, Edit, PageDoc, Span, SCHEMA_VERSION};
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

    for (name, id, touched, edit) in block_edits() {
        let doc = open("every");
        let made = edit(&doc, id).unwrap_or_else(|e| panic!("{name}: {e}"));
        let after = doc.blocks();
        let focus = after.iter().find(|b| b.id == made.block).unwrap_or_else(|| panic!("{name}: the caret is in no block"));
        assert!(made.at <= focus.length, "{name}: the caret is past the end");
        let other = open("every");
        other.apply(made.update.clone()).unwrap();
        assert_eq!(other.blocks(), after, "{name}");
        // Undone, the page is as it was; done again, as it became.
        let back = doc.undo().unwrap();
        assert_eq!(shape(&doc), shape(&open("every")), "{name}: undone");
        other.apply(back).unwrap();
        assert_eq!(other.blocks(), doc.blocks(), "{name}: undone, sent");
        doc.redo().unwrap();
        assert_eq!(shape_of(&doc.blocks()), shape_of(&after), "{name}: done again");

        let list: Vec<Value> = after.iter().map(|b| json!([b.id, b.kind, b.depth])).collect();
        edits.push(json!({ "name": name, "document": "every", "block": id, "touched": touched, "after": list, "focus": [made.block, made.at], "update": B64.encode(made.update) }));
    }

    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/edits.json");
    if std::env::var_os("UPDATE_FIXTURES").is_some() {
        let made = serde_json::to_string_pretty(&json!({ "edits": edits })).unwrap();
        std::fs::write(path, format!("{made}\n")).unwrap();
    }
    // The same edits, and each change to the same effect. Not the same bytes: Yjs
    // writes several styles that begin at one letter in no fixed order.
    let kept: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let kept = kept["edits"].as_array().unwrap();
    let told = |edit: &Value| {
        let mut edit = edit.clone();
        edit.as_object_mut().unwrap().remove("update");
        edit
    };
    let old = "fixtures/edits.json is not what this version makes: see the head of native-document.test.ts";
    assert_eq!(kept.iter().map(told).collect::<Vec<_>>(), edits.iter().map(told).collect::<Vec<_>>(), "{old}");
    for (kept, made) in kept.iter().zip(&edits) {
        let effect = |edit: &Value| {
            let doc = open(edit["document"].as_str().unwrap());
            doc.apply(B64.decode(edit["update"].as_str().unwrap()).unwrap()).unwrap();
            doc.blocks()
        };
        assert_eq!(effect(kept), effect(made), "{}: {old}", made["name"]);
    }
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

type Made = Result<Edit, DocError>;
type BlockEdit = (&'static str, &'static str, &'static [&'static str], fn(&PageDoc, &str) -> Made);

/// `(name, block, the blocks whose words may be elsewhere afterwards, the edit)`.
fn block_edits() -> Vec<BlockEdit> {
    fn split(doc: &PageDoc, id: &str, at: u32) -> Made {
        doc.split(id.into(), at, "new".into())
    }
    fn into(doc: &PageDoc, id: &str, kind: &str, level: u32) -> Made {
        doc.turn_into(id.into(), kind.into(), level)
    }
    fn styled(doc: &PageDoc, id: &str, at: u32, length: u32, style: &str, value: &str, on: bool) -> Made {
        doc.style(id.into(), at, length, style.into(), value.into(), on).map(|update| Edit { update, block: id.into(), at })
    }
    vec![
        ("return at the end of a title", "title", &["title", "new"], |d, id| split(d, id, 25)),
        ("return in the middle, among styles", "styled", &["styled", "new"], |d, id| split(d, id, 9)),
        ("return between a mention and a date", "atoms", &["atoms", "new"], |d, id| split(d, id, 7)),
        ("return before the first letter", "h2", &["h2", "new"], |d, id| split(d, id, 0)),
        ("return in a list", "todo", &["todo", "new"], |d, id| split(d, id, 4)),
        ("return on a line with others inside", "bullet", &["bullet", "new"], |d, id| split(d, id, 3)),
        ("return in a column", "in-column", &["in-column", "new"], |d, id| split(d, id, 4)),
        ("backspace makes a heading text", "h2", &["h2"], |d, id| d.join_back(id.into())),
        ("backspace joins the line above", "scripts", &["atoms", "scripts"], |d, id| d.join_back(id.into())),
        ("backspace joins the line it is inside of", "bullet-in", &["bullet", "bullet-in", "bullet-in-in"], |d, id| d.join_back(id.into())),
        ("a paragraph into a heading", "styled", &["styled"], |d, id| into(d, id, "heading", 3)),
        ("a heading into another", "title", &["title"], |d, id| into(d, id, "heading", 2)),
        ("a line with others inside into a to-do", "bullet", &["bullet"], |d, id| into(d, id, "checkListItem", 0)),
        ("a quote into a callout", "quote", &["quote"], |d, id| into(d, id, "callout", 0)),
        ("a new block below a picture", "image", &["new"], |d, id| d.insert_after(id.into(), "paragraph".into(), 0, "new".into())),
        ("a block taken out", "divider", &["divider"], |d, id| d.remove(id.into())),
        ("a block taken out with what is inside", "toggle", &["toggle", "toggle-in"], |d, id| d.remove(id.into())),
        ("bold over several styles", "styled", &["styled"], |d, id| styled(d, id, 0, 20, "bold", "", true)),
        ("bold taken off", "styled", &["styled"], |d, id| styled(d, id, 7, 4, "bold", "", false)),
        ("a link", "last", &["last"], |d, id| styled(d, id, 4, 3, "link", "https://example.com", true)),
        ("a colour over a mention", "atoms", &["atoms"], |d, id| styled(d, id, 2, 6, "textColor", "red", true)),
    ]
}

/// The page without the ids Yjs gives: what a person sees.
fn shape(doc: &PageDoc) -> Vec<(String, String, u32, String)> {
    shape_of(&doc.blocks())
}
fn shape_of(blocks: &[Block]) -> Vec<(String, String, u32, String)> {
    blocks.iter().map(|b| (b.id.clone(), b.kind.clone(), b.depth, format!("{}{:?}", b.props, joined(&b.spans)))).collect()
}
/// Spans with neighbours of one look as one: how a text is cut into pieces is not seen.
fn joined(spans: &[Span]) -> Vec<Span> {
    let mut out: Vec<Span> = Vec::new();
    for span in spans.iter().filter(|s| s.atom.is_some() || !s.text.is_empty()) {
        match out.last_mut() {
            Some(last) if last.atom.is_none() && span.atom.is_none() && last.marks == span.marks => last.text.push_str(&span.text),
            _ => out.push(span.clone()),
        }
    }
    out
}

#[test]
fn return_and_backspace_as_a_person_types() {
    let doc = open("every");
    // A list goes on, and an empty line of it ends it.
    assert_eq!(doc.split("bullet-in-in".into(), 11, "a".into()).unwrap().block, "a");
    assert_eq!(block(&doc, "a").kind, "paragraph");
    let made = doc.split("done".into(), 14, "b".into()).unwrap();
    assert_eq!((made.block.as_str(), block(&doc, "b").kind.as_str()), ("b", "checkListItem"));
    assert_eq!(serde_json::from_str::<Value>(&block(&doc, "b").props).unwrap()["checked"], false);
    assert_eq!(doc.split("b".into(), 0, "c".into()).unwrap().block, "b");
    assert_eq!(block(&doc, "b").kind, "paragraph");
    assert!(doc.blocks().iter().all(|b| b.id != "c"));
    // Backspace in that empty line goes back to the one above, at its end.
    let made = doc.join_back("b".into()).unwrap();
    assert_eq!((made.block.as_str(), made.at), ("done", 14));
    assert!(doc.blocks().iter().all(|b| b.id != "b"));
}

#[test]
fn does_not_do_what_would_lose_something() {
    let doc = open("every");
    let before = doc.state();
    // Below a table there is no text to join; the page's first line has none above; a mention is no code.
    assert!(matches!(doc.join_back("last".into()), Err(DocError::NotEditable)));
    assert!(matches!(doc.turn_into("atoms".into(), "codeBlock".into(), 0), Err(DocError::NotEditable)));
    assert!(matches!(doc.turn_into("title".into(), "hologram".into(), 0), Err(DocError::NotEditable)));
    assert!(matches!(doc.split("image".into(), 0, "x".into()), Err(DocError::NotEditable)));
    assert!(matches!(doc.split("code".into(), 3, "x".into()), Err(DocError::NotEditable)));
    assert!(matches!(doc.split("title".into(), 99, "x".into()), Err(DocError::OutOfRange)));
    assert!(matches!(doc.style("title".into(), 0, 3, "sparkle".into(), "".into(), true), Err(DocError::NotEditable)));
    assert!(matches!(doc.remove("in-column".into()), Err(DocError::NotEditable)));
    assert_eq!(doc.state(), before);
    assert_eq!(doc.undo(), None);
}

#[test]
fn undoes_only_what_was_done_here() {
    let doc = open("every");
    doc.replace("title".into(), 25, 0, "!".into()).unwrap();
    let other = PageDoc::open(open("every").state(), SCHEMA_VERSION).unwrap();
    doc.apply(other.replace("last".into(), 7, 0, ", they said".into()).unwrap()).unwrap();
    doc.undo().unwrap();
    assert_eq!(words(&doc, "title"), "Onboarding, third version");
    assert_eq!(words(&doc, "last"), "The end, they said");
    assert!(!doc.can_undo() && doc.can_redo());
}

#[test]
fn sends_what_was_not_sent_yet() {
    let doc = open("every");
    let sent = doc.state_vector();
    doc.replace("last".into(), 0, 0, "And ".into()).unwrap();
    doc.split("last".into(), 7, "new".into()).unwrap();
    let server = open("every");
    server.apply(doc.changes_since(sent).unwrap()).unwrap();
    assert_eq!(server.blocks(), doc.blocks());
}
