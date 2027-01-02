//! A Keeper page's document for the native apps (keeper-phones KZ-5).
//!
//! A page is one Yjs document that the website, the server and agents write.
//! What this keeps to: **never rebuild the document from what is on the
//! screen.** A page is read into plain blocks to draw; a change goes back as
//! the smallest change of the one text or the one property that was edited. So
//! a block this version does not know, or a mark or a property it cannot draw,
//! is still there afterwards: nothing here ever touches it.

use std::sync::{Arc, Mutex};

use yrs::block::ClientID;
use yrs::types::{text::YChange, Attrs, ToJson};
use yrs::undo::UndoManager;
use yrs::updates::{decoder::Decode, encoder::Encode};
use yrs::{
    Any, Doc, Number, OffsetKind, Options, Out, ReadTxn, StateVector, Text, Transact, TransactionMut, Update, Xml,
    XmlElementPrelim, XmlElementRef, XmlFragment, XmlFragmentRef, XmlOut, XmlTextPrelim, XmlTextRef,
};

mod blocks;
pub mod seed;
pub mod voice;

uniffi::setup_scaffolding!();

/// Marks what was done here, for undo: what others change is not undone.
const ME: &str = "me";

/// The Yjs fragment that holds a page (`PAGE_DOC_FRAGMENT`).
const FRAGMENT: &str = "document";

/// The version of `packages/blocks/src/schema.ts` this was written against. A
/// save carries it, and the server refuses one from an app that is older than
/// the document (409 `schema_too_new`).
pub const SCHEMA_VERSION: u32 = 10;

/// Blocks whose text is edited here.
const TEXT_KINDS: [&str; 9] = [
    "bulletListItem", "callout", "checkListItem", "codeBlock", "heading", "numberedListItem", "paragraph", "quote", "toggleListItem",
];
/// The other blocks of `KEEPER_BLOCK_TYPES`: drawn, or named, but not typed in.
const OTHER_KINDS: [&str; 16] = [
    "audio", "bookmark", "button", "column", "columnList", "database", "divider", "embed", "equation", "file", "image", "piece",
    "syncedBlock", "table", "tableOfContents", "video",
];

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum DocError {
    #[error("These bytes are not a page's document")]
    Unreadable,
    #[error("There is no block with that id")]
    NoSuchBlock,
    #[error("This block is not edited here")]
    NotEditable,
    #[error("That is outside the block's text, or in the middle of a character")]
    OutOfRange,
    #[error("The page was written by a newer version of the app")]
    TooNew,
}

/// A style on a run of text. `value` is a link's address or a colour's name, and empty for one that is only on.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Mark {
    pub name: String,
    pub value: String,
}

/// A run of text in one style, or one thing in the line that is not text (a mention, a page's link, a date).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Span {
    pub text: String,
    pub marks: Vec<Mark>,
    /// The kind of thing, when it is not text. It counts as one character.
    pub atom: Option<String>,
    /// The thing's properties, as JSON. Empty for text.
    pub props: String,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Block {
    pub id: String,
    pub kind: String,
    /// The block this one is inside of.
    pub parent: Option<String>,
    pub depth: u32,
    /// False for a kind newer than this app: draw a gray tile with its name.
    pub known: bool,
    /// Can its text be changed with `replace`?
    pub editable: bool,
    /// Its properties, as JSON.
    pub props: String,
    pub spans: Vec<Span>,
    /// In UTF-16 units, as both phones count, with each atom as one.
    pub length: u32,
}

/// One open page.
#[derive(uniffi::Object)]
pub struct PageDoc {
    inner: Mutex<Inner>,
    /// The highest version that ever wrote the page.
    written_by: u32,
}

struct Inner {
    doc: Doc,
    undo: UndoManager<()>,
}

/// What an edit did: the change to send, and where the caret goes.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Edit {
    pub update: Vec<u8>,
    pub block: String,
    pub at: u32,
}

#[uniffi::export]
impl PageDoc {
    /// Opens the state the server sent (`GET …/pages/{id}/doc`), with the schema version beside it.
    #[uniffi::constructor]
    pub fn open(state: Vec<u8>, schema_version: u32) -> Result<Arc<Self>, DocError> {
        Self::open_as(state, schema_version, None)
    }

    /// The page from top to bottom, each block before the ones inside it.
    pub fn blocks(&self) -> Vec<Block> {
        let inner = self.inner.lock().unwrap();
        let txn = inner.doc.transact();
        let mut out = Vec::new();
        if let Some(root) = txn.get_xml_fragment(FRAGMENT) {
            for child in root.children(&txn) {
                if let XmlOut::Element(el) = child {
                    walk(&txn, &el, None, 0, &mut out);
                }
            }
        }
        out
    }

    /// May this app change the page at all? Not one written by a newer version: reading goes on.
    pub fn writable(&self) -> bool {
        self.written_by <= SCHEMA_VERSION
    }

    /// Puts `text` in place of `remove` UTF-16 units at `at`. Text typed inside
    /// a style takes that style. Returns the change, to send to the server.
    pub fn replace(&self, block: String, at: u32, remove: u32, text: String) -> Result<Vec<u8>, DocError> {
        self.change(&block, |txn, content| {
            if !TEXT_KINDS.contains(&content.tag().as_ref()) {
                return Err(DocError::NotEditable);
            }
            replace_in(txn, content, at, remove, &text)
        })
    }

    /// Ticks a to-do, or takes the tick off.
    pub fn set_checked(&self, block: String, checked: bool) -> Result<Vec<u8>, DocError> {
        self.change(&block, |txn, content| {
            if content.tag().as_ref() != "checkListItem" {
                return Err(DocError::NotEditable);
            }
            content.insert_attribute(txn, "checked", Any::Bool(checked));
            Ok(())
        })
    }

    /// Takes in a change of someone else's.
    pub fn apply(&self, update: Vec<u8>) -> Result<(), DocError> {
        let inner = self.inner.lock().unwrap();
        let update = Update::decode_v1(&update).map_err(|_| DocError::Unreadable)?;
        let mut txn = inner.doc.transact_mut();
        txn.apply_update(update).map_err(|_| DocError::Unreadable)
    }

    /// The whole document, to keep on the phone.
    pub fn state(&self) -> Vec<u8> {
        self.inner.lock().unwrap().doc.transact().encode_state_as_update_v1(&StateVector::default())
    }

    /// What this copy of the page has, for the server to answer with only what it lacks.
    pub fn state_vector(&self) -> Vec<u8> {
        self.inner.lock().unwrap().doc.transact().state_vector().encode_v1()
    }

    /// Everything that a copy with `state_vector` lacks: what was not sent yet.
    pub fn changes_since(&self, state_vector: Vec<u8>) -> Result<Vec<u8>, DocError> {
        let since = StateVector::decode_v1(&state_vector).map_err(|_| DocError::Unreadable)?;
        Ok(self.inner.lock().unwrap().doc.transact().encode_state_as_update_v1(&since))
    }

    /// Return at `at`: what is after it goes into a new block, `new_id`, below.
    /// The blocks inside this one stay inside it, so with any the new one is the first of them.
    /// On a list's empty line it ends the list instead, and makes no block.
    pub fn split(&self, block: String, at: u32, new_id: String) -> Result<Edit, DocError> {
        self.edit(&block, |txn, place| blocks::split(txn, place, at, &new_id))
    }

    /// Backspace at the start: a heading, a list's line and the like turn to
    /// plain text first; plain text joins the block above it.
    pub fn join_back(&self, block: String) -> Result<Edit, DocError> {
        self.edit(&block, blocks::join_back)
    }

    /// Makes it another kind of text: `level` is a heading's.
    pub fn turn_into(&self, block: String, kind: String, level: u32) -> Result<Edit, DocError> {
        self.edit(&block, |txn, place| {
            blocks::turn_into(txn, &place, &kind, level)?;
            Ok((place.id, 0))
        })
    }

    /// A new, empty block of text below `block` and what is inside it.
    pub fn insert_after(&self, block: String, kind: String, level: u32, new_id: String) -> Result<Edit, DocError> {
        self.edit(&block, |txn, place| {
            blocks::insert(txn, &place.group, place.index + 1, &new_id, &kind, level)?;
            Ok((new_id.clone(), 0))
        })
    }

    /// Takes a block out, with what is inside it. Its place in the page goes to the one above.
    pub fn remove(&self, block: String) -> Result<Edit, DocError> {
        self.edit(&block, blocks::remove)
    }

    /// Puts a style on `length` units at `at`, or takes it off. For `textColor`
    /// and `backgroundColor` the value is the colour's name, for `link` the address.
    pub fn style(&self, block: String, at: u32, length: u32, style: String, value: String, on: bool) -> Result<Vec<u8>, DocError> {
        self.change(&block, |txn, content| blocks::style(txn, content, at, length, &style, &value, on))
    }

    /// Takes back the last thing done here, and gives the change to send; nothing when there is none.
    pub fn undo(&self) -> Option<Vec<u8>> {
        self.step(|undo| undo.can_undo() && undo.undo_blocking())
    }

    pub fn redo(&self) -> Option<Vec<u8>> {
        self.step(|undo| undo.can_redo() && undo.redo_blocking())
    }

    pub fn can_undo(&self) -> bool {
        self.inner.lock().unwrap().undo.can_undo()
    }

    pub fn can_redo(&self) -> bool {
        self.inner.lock().unwrap().undo.can_redo()
    }

    /// What is typed from now on is undone apart from what came before.
    pub fn pause_undo(&self) {
        self.inner.lock().unwrap().undo.reset();
    }
}

impl PageDoc {
    /// `client`: who writes, only for a test that must give the same bytes each time.
    pub fn open_as(state: Vec<u8>, schema_version: u32, client: Option<u64>) -> Result<Arc<Self>, DocError> {
        let mut options = Options { offset_kind: OffsetKind::Utf16, ..Options::default() };
        if let Some(id) = client {
            options.client_id = ClientID::new(id);
        }
        let doc = Doc::with_options(options);
        let update = Update::decode_v1(&state).map_err(|_| DocError::Unreadable)?;
        doc.transact_mut().apply_update(update).map_err(|_| DocError::Unreadable)?;
        let mut undo = UndoManager::new();
        undo.expand_scope(&doc, &doc.get_or_insert_xml_fragment(FRAGMENT));
        undo.include_origin(ME);
        Ok(Arc::new(Self { inner: Mutex::new(Inner { doc, undo }), written_by: schema_version }))
    }

    /// Runs one change of one block's content and returns only that change.
    fn change(&self, block: &str, change: impl FnOnce(&mut TransactionMut, &XmlElementRef) -> Result<(), DocError>) -> Result<Vec<u8>, DocError> {
        if !self.writable() {
            return Err(DocError::TooNew);
        }
        let inner = self.inner.lock().unwrap();
        let mut txn = inner.doc.transact_mut_with(ME);
        let content = txn.get_xml_fragment(FRAGMENT).and_then(|root| find(&txn, &root, block)).ok_or(DocError::NoSuchBlock)?;
        change(&mut txn, &content)?;
        Ok(txn.encode_update_v1())
    }

    /// Runs one change of the blocks around `block`.
    fn edit(&self, block: &str, change: impl FnOnce(&mut TransactionMut, blocks::Place) -> Result<(String, u32), DocError>) -> Result<Edit, DocError> {
        if !self.writable() {
            return Err(DocError::TooNew);
        }
        let inner = self.inner.lock().unwrap();
        let mut txn = inner.doc.transact_mut_with(ME);
        let place = txn.get_xml_fragment(FRAGMENT).and_then(|root| blocks::place(&txn, &root, block)).ok_or(DocError::NoSuchBlock)?;
        let (block, at) = change(&mut txn, place)?;
        Ok(Edit { update: txn.encode_update_v1(), block, at })
    }

    fn step(&self, take: impl FnOnce(&mut UndoManager<()>) -> bool) -> Option<Vec<u8>> {
        let mut inner = self.inner.lock().unwrap();
        let before = inner.doc.transact().state_vector();
        take(&mut inner.undo).then(|| inner.doc.transact().encode_state_as_update_v1(&before))
    }
}

/// The content of the block with that id: what is inside its container.
fn find<T: ReadTxn>(txn: &T, root: &XmlFragmentRef, id: &str) -> Option<XmlElementRef> {
    fn look<T: ReadTxn>(txn: &T, el: &XmlElementRef, id: &str) -> Option<XmlElementRef> {
        if attribute(txn, el, "id").as_deref() == Some(id) {
            return if el.tag().as_ref() == "blockContainer" { content_of(txn, el) } else { Some(el.clone()) };
        }
        el.children(txn).find_map(|child| match child {
            XmlOut::Element(inner) => look(txn, &inner, id),
            _ => None,
        })
    }
    root.children(txn).find_map(|child| match child {
        XmlOut::Element(el) => look(txn, &el, id),
        _ => None,
    })
}

fn content_of<T: ReadTxn>(txn: &T, container: &XmlElementRef) -> Option<XmlElementRef> {
    container.children(txn).find_map(|child| match child {
        XmlOut::Element(el) if el.tag().as_ref() != "blockGroup" => Some(el),
        _ => None,
    })
}

fn attribute<T: ReadTxn>(txn: &T, el: &XmlElementRef, name: &str) -> Option<String> {
    match el.get_attribute(txn, name) {
        Some(Out::Any(Any::String(s))) => Some(s.to_string()),
        _ => None,
    }
}

/// An element's attributes as a JSON object, its keys in order.
fn props<T: ReadTxn>(txn: &T, el: &XmlElementRef) -> String {
    let map: std::collections::BTreeMap<String, serde_json::Value> = el
        .attributes(txn)
        .filter(|(name, _)| *name != "id")
        .map(|(name, value)| (name.to_string(), json(&value.to_json(txn))))
        .collect();
    serde_json::to_string(&map).unwrap_or_default()
}

fn json(any: &Any) -> serde_json::Value {
    use serde_json::Value;
    match any {
        Any::Null | Any::Undefined => Value::Null,
        Any::Bool(b) => Value::Bool(*b),
        // JavaScript has one kind of number: 2 and 2.0 are the same.
        Any::Number(Number::Int(n)) => Value::from(*n),
        Any::Number(Number::Float(n)) if n.fract() == 0.0 && n.abs() < 9.0e15 => Value::from(*n as i64),
        Any::Number(Number::Float(n)) => serde_json::Number::from_f64(*n).map_or(Value::Null, Value::Number),
        Any::String(s) => Value::String(s.to_string()),
        Any::Buffer(_) => Value::Null,
        Any::Array(items) => Value::Array(items.iter().map(json).collect()),
        Any::Map(map) => Value::Object(map.iter().map(|(k, v)| (k.clone(), json(v))).collect()),
    }
}

fn walk<T: ReadTxn>(txn: &T, el: &XmlElementRef, parent: Option<&str>, depth: u32, out: &mut Vec<Block>) {
    let tag = el.tag().to_string();
    let inside = |id: Option<&str>, depth: u32, out: &mut Vec<Block>| {
        for child in el.children(txn) {
            if let XmlOut::Element(inner) = child {
                walk(txn, &inner, id, depth, out);
            }
        }
    };
    match tag.as_str() {
        "blockGroup" => inside(parent, depth, out),
        "blockContainer" => {
            let id = attribute(txn, el, "id").unwrap_or_default();
            if let Some(content) = content_of(txn, el) {
                out.push(block(txn, &content, id.clone(), parent, depth));
            }
            for child in el.children(txn) {
                match child {
                    XmlOut::Element(inner) if inner.tag().as_ref() == "blockGroup" => walk(txn, &inner, Some(&id), depth + 1, out),
                    _ => {}
                }
            }
        }
        // Columns, and any layout a later version brings: it holds blocks of its own.
        _ => {
            let id = attribute(txn, el, "id").unwrap_or_default();
            out.push(block(txn, el, id.clone(), parent, depth));
            inside(Some(&id), depth + 1, out);
        }
    }
}

fn block<T: ReadTxn>(txn: &T, content: &XmlElementRef, id: String, parent: Option<&str>, depth: u32) -> Block {
    let kind = content.tag().to_string();
    let editable = TEXT_KINDS.contains(&kind.as_str());
    let spans = if editable { spans(txn, content) } else { Vec::new() };
    let length = spans.iter().map(|s| if s.atom.is_some() { 1 } else { units(&s.text) }).sum();
    Block {
        known: editable || OTHER_KINDS.contains(&kind.as_str()),
        parent: parent.map(str::to_string),
        props: props(txn, content),
        id,
        kind,
        depth,
        editable,
        spans,
        length,
    }
}

fn units(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

fn spans<T: ReadTxn>(txn: &T, content: &XmlElementRef) -> Vec<Span> {
    let mut out = Vec::new();
    for child in content.children(txn) {
        match child {
            XmlOut::Text(text) => {
                for part in text.diff(txn, YChange::identity) {
                    let Out::Any(Any::String(words)) = part.insert else { continue };
                    let mut marks: Vec<Mark> = part
                        .attributes
                        .iter()
                        .flat_map(|attrs| attrs.iter())
                        .filter(|(_, value)| !matches!(value, Any::Null))
                        .map(|(name, value)| Mark { name: name.to_string(), value: mark_value(value) })
                        .collect();
                    marks.sort_by(|a, b| a.name.cmp(&b.name));
                    out.push(Span { text: words.to_string(), marks, atom: None, props: String::new() });
                }
            }
            XmlOut::Element(el) => out.push(Span { text: String::new(), marks: Vec::new(), atom: Some(el.tag().to_string()), props: props(txn, &el) }),
            XmlOut::Fragment(_) => {}
        }
    }
    out
}

fn mark_value(value: &Any) -> String {
    let Any::Map(map) = value else { return String::new() };
    match map.get("href").or_else(|| map.get("stringValue")) {
        Some(Any::String(s)) => s.to_string(),
        _ => String::new(),
    }
}

enum Piece {
    Text(XmlTextRef, String),
    Atom,
}

fn replace_in(txn: &mut TransactionMut, content: &XmlElementRef, at: u32, remove: u32, insert: &str) -> Result<(), DocError> {
    // The line's pieces with where each begins, in UTF-16 units.
    let mut pieces: Vec<(u32, u32, Piece)> = Vec::new();
    let mut end = 0;
    for child in content.children(txn) {
        let (length, piece) = match child {
            XmlOut::Text(text) => {
                let words = plain(txn, &text);
                (units(&words), Piece::Text(text, words))
            }
            _ => (1, Piece::Atom),
        };
        pieces.push((end, length, piece));
        end += length;
    }
    let to = at.checked_add(remove).filter(|to| *to <= end).ok_or(DocError::OutOfRange)?;
    for edge in [at, to] {
        for (start, length, piece) in &pieces {
            if let Piece::Text(_, words) = piece {
                if edge > *start && edge < start + length && splits_character(words, edge - start) {
                    return Err(DocError::OutOfRange);
                }
            }
        }
    }

    // Text goes into the text it touches: the one before it first, so that it keeps on in its style.
    if !insert.is_empty() {
        let into = pieces.iter().find_map(|(start, length, piece)| match piece {
            Piece::Text(text, _) if at >= *start && at <= start + length => Some((text.clone(), at - start)),
            _ => None,
        });
        match into {
            // After what is taken out, so that a replaced word keeps its style too.
            Some((text, offset)) => {
                let inside = pieces.iter().find_map(|(start, length, piece)| match piece {
                    Piece::Text(t, _) if *t == text => Some((start + length).min(to).saturating_sub(at)),
                    _ => None,
                });
                let taken = inside.unwrap_or(0);
                text.insert(txn, offset + taken, insert);
                remove_from(txn, content, &pieces, at, to);
                return Ok(());
            }
            None => {
                let index = pieces.iter().take_while(|(start, length, _)| start + length <= at).count() as u32;
                remove_from(txn, content, &pieces, at, to);
                content.insert(txn, index, XmlTextPrelim::new(insert));
                return Ok(());
            }
        }
    }
    remove_from(txn, content, &pieces, at, to);
    Ok(())
}

/// Takes out `at..to`, from the end to the start so that what is left keeps its place.
fn remove_from(txn: &mut TransactionMut, content: &XmlElementRef, pieces: &[(u32, u32, Piece)], at: u32, to: u32) {
    for (index, (start, length, piece)) in pieces.iter().enumerate().rev() {
        let (from, until) = ((*start).max(at), (start + length).min(to));
        if from >= until {
            continue;
        }
        match piece {
            Piece::Text(text, _) => text.remove_range(txn, from - start, until - from),
            Piece::Atom => content.remove_range(txn, index as u32, 1),
        }
    }
}

fn plain<T: ReadTxn>(txn: &T, text: &XmlTextRef) -> String {
    text.diff(txn, YChange::identity)
        .into_iter()
        .filter_map(|part| match part.insert {
            Out::Any(Any::String(words)) => Some(words.to_string()),
            _ => None,
        })
        .collect()
}

fn splits_character(text: &str, at: u32) -> bool {
    let units: Vec<u16> = text.encode_utf16().collect();
    matches!(units.get(at as usize), Some(unit) if (0xDC00..0xE000).contains(unit))
}
