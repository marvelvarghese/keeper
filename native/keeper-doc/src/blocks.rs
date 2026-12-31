//! Edits that make, join, turn and take away blocks. What is copied from one
//! place to another (Yjs moves nothing) is copied whole: each attribute and
//! each style as it is in the document, known here or not.

use super::*;

/// Kinds that Return goes on with: the next line of a list.
const LISTS: [&str; 4] = ["bulletListItem", "checkListItem", "numberedListItem", "toggleListItem"];

/// Where a block is: the group it is in, which one of it, its container and its content.
pub struct Place {
    pub id: String,
    pub group: XmlElementRef,
    pub index: u32,
    pub container: XmlElementRef,
    pub content: XmlElementRef,
}

pub fn place<T: ReadTxn>(txn: &T, root: &XmlFragmentRef, id: &str) -> Option<Place> {
    fn look<T: ReadTxn>(txn: &T, group: &XmlElementRef, id: &str) -> Option<Place> {
        for (index, child) in group.children(txn).enumerate() {
            let XmlOut::Element(el) = child else { continue };
            if el.tag().as_ref() == "blockContainer" && attribute(txn, &el, "id").as_deref() == Some(id) {
                let content = content_of(txn, &el)?;
                return Some(Place { id: id.to_string(), group: group.clone(), index: index as u32, container: el, content });
            }
            if let Some(found) = look(txn, &el, id) {
                return Some(found);
            }
        }
        None
    }
    root.children(txn).find_map(|child| match child {
        XmlOut::Element(el) => look(txn, &el, id),
        _ => None,
    })
}

/// The group with the blocks inside this one, if there are any.
fn inside<T: ReadTxn>(txn: &T, container: &XmlElementRef) -> Option<XmlElementRef> {
    container.children(txn).find_map(|child| match child {
        XmlOut::Element(el) if el.tag().as_ref() == "blockGroup" && el.len(txn) > 0 => Some(el),
        _ => None,
    })
}

fn is_text(el: &XmlElementRef) -> bool {
    TEXT_KINDS.contains(&el.tag().as_ref())
}

fn length<T: ReadTxn>(txn: &T, content: &XmlElementRef) -> u32 {
    spans(txn, content).iter().map(|s| if s.atom.is_some() { 1 } else { units(&s.text) }).sum()
}

/// A new kind's own properties, with the values the website's editor gives them.
fn defaults(kind: &str, level: u32) -> Option<Vec<(&'static str, Any)>> {
    let text = |s: &str| Any::String(s.into());
    let mut all = vec![("backgroundColor", text("default")), ("textColor", text("default"))];
    match kind {
        "paragraph" | "bulletListItem" | "numberedListItem" | "toggleListItem" => {}
        "heading" if (1..=6).contains(&level) => all.extend([("level", Any::Number(Number::Int(level.into()))), ("isToggleable", Any::Bool(false))]),
        "checkListItem" => all.push(("checked", Any::Bool(false))),
        "quote" => return Some(all),
        "callout" => return Some(vec![("backgroundColor", text("gray")), ("textColor", text("default")), ("emoji", text("💡"))]),
        "codeBlock" => return Some(vec![("language", text("javascript"))]),
        _ => return None,
    }
    all.push(("textAlignment", text("left")));
    Some(all)
}

/// Puts a new, empty block of text into `group`, and returns its content.
pub fn insert(txn: &mut TransactionMut, group: &XmlElementRef, index: u32, id: &str, kind: &str, level: u32) -> Result<XmlElementRef, DocError> {
    let props = defaults(kind, level).ok_or(DocError::NotEditable)?;
    let container = group.insert(txn, index, XmlElementPrelim::empty("blockContainer"));
    container.insert_attribute(txn, "id", Any::String(id.into()));
    let content = container.insert(txn, 0, XmlElementPrelim::empty(kind));
    for (name, value) in props {
        content.insert_attribute(txn, name, value);
    }
    Ok(content)
}

pub fn split(txn: &mut TransactionMut, place: Place, at: u32, new_id: &str) -> Result<(String, u32), DocError> {
    // In code, Return is a new line of it.
    if !is_text(&place.content) || place.content.tag().as_ref() == "codeBlock" {
        return Err(DocError::NotEditable);
    }
    let end = length(txn, &place.content);
    if at > end {
        return Err(DocError::OutOfRange);
    }
    let kind = place.content.tag().to_string();
    let list = LISTS.contains(&kind.as_str());
    if list && end == 0 {
        turn_into(txn, &place, "paragraph", 0)?;
        return Ok((place.id, 0));
    }
    // Before the first letter: an empty line above, and this block goes on as it is.
    if at == 0 && end > 0 {
        let above = if list { kind.as_str() } else { "paragraph" };
        insert(txn, &place.group, place.index, new_id, above, 0)?;
        return Ok((place.id, 0));
    }
    let next = if list || kind == "paragraph" { kind.as_str() } else { "paragraph" };
    // The rest of a heading or a quote in its middle stays one.
    let next = if at < end { kind.as_str() } else { next };
    let level = level_of(txn, &place.content);
    let content = match inside(txn, &place.container) {
        Some(group) => insert(txn, &group, 0, new_id, next, level)?,
        None => insert(txn, &place.group, place.index + 1, new_id, next, level)?,
    };
    if at < end {
        copy_line(txn, &place.content, at, end, &content)?;
        replace_in(txn, &place.content, at, end - at, "")?;
    }
    Ok((new_id.to_string(), 0))
}

fn level_of<T: ReadTxn>(txn: &T, content: &XmlElementRef) -> u32 {
    match content.get_attribute(txn, "level") {
        Some(Out::Any(Any::Number(n))) => n.as_i64().unwrap_or(1).clamp(1, 6) as u32,
        _ => 1,
    }
}

pub fn join_back(txn: &mut TransactionMut, place: Place) -> Result<(String, u32), DocError> {
    if !is_text(&place.content) {
        return Err(DocError::NotEditable);
    }
    if place.content.tag().as_ref() != "paragraph" {
        turn_into(txn, &place, "paragraph", 0)?;
        return Ok((place.id, 0));
    }
    // The line above on the screen: the last one inside the block before this, or the one this is inside of.
    let above = if place.index > 0 {
        let Some(XmlOut::Element(before)) = place.group.get(txn, place.index - 1) else { return Err(DocError::NotEditable) };
        last_line(txn, before)
    } else {
        match place.group.parent() {
            Some(XmlOut::Element(outer)) if outer.tag().as_ref() == "blockContainer" => outer,
            _ => return Err(DocError::NotEditable),
        }
    };
    if above.tag().as_ref() != "blockContainer" {
        return Err(DocError::NotEditable);
    }
    let onto = content_of(txn, &above).filter(is_text).ok_or(DocError::NotEditable)?;
    let id = attribute(txn, &above, "id").ok_or(DocError::NotEditable)?;
    let end = length(txn, &place.content);
    // Code holds plain words only.
    if onto.tag().as_ref() == "codeBlock" && end > 0 {
        return Err(DocError::NotEditable);
    }
    let at = length(txn, &onto);
    copy_line(txn, &place.content, 0, end, &onto)?;
    // What was inside it comes up into its place.
    if let Some(group) = inside(txn, &place.container) {
        let children: Vec<XmlOut> = group.children(txn).collect();
        for (n, child) in children.iter().enumerate() {
            copy(txn, child, &place.group, place.index + 1 + n as u32);
        }
    }
    place.group.remove_range(txn, place.index, 1);
    Ok((id, at))
}

fn last_line<T: ReadTxn>(txn: &T, mut container: XmlElementRef) -> XmlElementRef {
    while let Some(group) = inside(txn, &container) {
        match group.children(txn).last() {
            Some(XmlOut::Element(el)) => container = el,
            _ => break,
        }
    }
    container
}

pub fn turn_into(txn: &mut TransactionMut, place: &Place, kind: &str, level: u32) -> Result<(), DocError> {
    if !is_text(&place.content) {
        return Err(DocError::NotEditable);
    }
    let props = defaults(kind, level).ok_or(DocError::NotEditable)?;
    let code = kind == "codeBlock";
    if code && spans(txn, &place.content).iter().any(|s| s.atom.is_some()) {
        return Err(DocError::NotEditable);
    }
    let kept: Vec<(String, Any)> = place.content.attributes(txn).map(|(name, value)| (name.to_string(), value.to_json(txn))).collect();
    let same = place.content.tag().as_ref() == kind;
    let end = length(txn, &place.content);
    let was = place.content.clone();
    let content = place.container.insert(txn, 0, XmlElementPrelim::empty(kind));
    for (name, value) in props {
        // Its colours and its side stay, but not a callout's gray or one's own level.
        let shared = matches!(name, "textColor" | "backgroundColor" | "textAlignment") && kind != "callout" && was.tag().as_ref() != "callout";
        let value = kept.iter().find(|(n, _)| n == name && (shared || (same && name != "level"))).map_or(value, |(_, v)| v.clone());
        content.insert_attribute(txn, name, value);
    }
    if code {
        let words: String = spans(txn, &was).into_iter().map(|s| s.text).collect();
        if !words.is_empty() {
            content.insert(txn, 0, XmlTextPrelim::new(words));
        }
    } else {
        copy_line(txn, &was, 0, end, &content)?;
    }
    place.container.remove_range(txn, 1, 1);
    Ok(())
}

pub fn remove(txn: &mut TransactionMut, place: Place) -> Result<(String, u32), DocError> {
    let above = if place.index > 0 {
        match place.group.get(txn, place.index - 1) {
            Some(XmlOut::Element(before)) => Some(last_line(txn, before)),
            _ => None,
        }
    } else {
        place.group.parent().and_then(|p| p.into_xml_element()).filter(|p| p.tag().as_ref() == "blockContainer")
    };
    // A page, and a column, keeps one block at least.
    if place.group.len(txn) == 1 && above.is_none() {
        return Err(DocError::NotEditable);
    }
    place.group.remove_range(txn, place.index, 1);
    let Some(above) = above else {
        let Some(XmlOut::Element(first)) = place.group.get(txn, 0) else { return Err(DocError::NotEditable) };
        return Ok((attribute(txn, &first, "id").unwrap_or_default(), 0));
    };
    let at = content_of(txn, &above).filter(is_text).map_or(0, |c| length(txn, &c));
    Ok((attribute(txn, &above, "id").unwrap_or_default(), at))
}

pub fn style(txn: &mut TransactionMut, content: &XmlElementRef, at: u32, count: u32, style: &str, value: &str, on: bool) -> Result<(), DocError> {
    if !is_text(content) || content.tag().as_ref() == "codeBlock" {
        return Err(DocError::NotEditable);
    }
    let map = |key: &str| Any::from(std::collections::HashMap::from([(key.to_string(), Any::String(value.into()))]));
    let set = match style {
        "bold" | "italic" | "underline" | "strike" | "code" => Any::from(std::collections::HashMap::<String, Any>::new()),
        "textColor" | "backgroundColor" => map("stringValue"),
        "link" => map("href"),
        _ => return Err(DocError::NotEditable),
    };
    let to = at.checked_add(count).filter(|to| *to <= length(txn, content)).ok_or(DocError::OutOfRange)?;
    let mut start = 0;
    let children: Vec<XmlOut> = content.children(txn).collect();
    for child in children {
        let XmlOut::Text(text) = child else {
            start += 1;
            continue;
        };
        let end = start + units(&plain(txn, &text));
        let (from, until) = (at.max(start), to.min(end));
        if from < until {
            let attrs = Attrs::from([(style.into(), if on { set.clone() } else { Any::Null })]);
            text.format(txn, from - start, until - from, attrs);
        }
        start = end;
    }
    Ok(())
}

/// Copies `from..to` of one line to the end of another, with every style and thing in it.
fn copy_line(txn: &mut TransactionMut, line: &XmlElementRef, from: u32, to: u32, onto: &XmlElementRef) -> Result<(), DocError> {
    let mut start = 0;
    let children: Vec<XmlOut> = line.children(txn).collect();
    for child in children {
        let XmlOut::Text(text) = &child else {
            if start >= from && start < to {
                let end = onto.len(txn);
                copy(txn, &child, onto, end);
            }
            start += 1;
            continue;
        };
        for (words, attrs) in runs(txn, text) {
            let all: Vec<u16> = words.encode_utf16().collect();
            let end = start + all.len() as u32;
            let (a, b) = (from.max(start), to.min(end));
            if a < b {
                let part = String::from_utf16(&all[(a - start) as usize..(b - start) as usize]).map_err(|_| DocError::OutOfRange)?;
                let last = match onto.len(txn).checked_sub(1).and_then(|n| onto.get(txn, n)) {
                    Some(XmlOut::Text(last)) => last,
                    _ => onto.push_back(txn, XmlTextPrelim::new("")),
                };
                let at = last.len(txn);
                last.insert_with_attributes(txn, at, &part, attrs);
            }
            start = end;
        }
    }
    Ok(())
}

fn runs<T: ReadTxn>(txn: &T, text: &XmlTextRef) -> Vec<(String, Attrs)> {
    text.diff(txn, YChange::identity)
        .into_iter()
        .filter_map(|part| match part.insert {
            Out::Any(Any::String(words)) => Some((words.to_string(), part.attributes.map(|a| *a).unwrap_or_default())),
            _ => None,
        })
        .collect()
}

/// A whole copy of a node, whatever it is.
fn copy(txn: &mut TransactionMut, node: &XmlOut, into: &XmlElementRef, index: u32) {
    match node {
        XmlOut::Text(text) => {
            let to = into.insert(txn, index, XmlTextPrelim::new(""));
            for (words, attrs) in runs(txn, text) {
                let at = to.len(txn);
                to.insert_with_attributes(txn, at, &words, attrs);
            }
        }
        XmlOut::Element(el) => {
            let to = into.insert(txn, index, XmlElementPrelim::empty(el.tag().clone()));
            let mut attributes: Vec<(String, Any)> = el.attributes(txn).map(|(name, value)| (name.to_string(), value.to_json(txn))).collect();
            attributes.sort_by(|a, b| a.0.cmp(&b.0));
            for (name, value) in attributes {
                to.insert_attribute(txn, name, value);
            }
            let children: Vec<XmlOut> = el.children(txn).collect();
            for (n, child) in children.iter().enumerate() {
                copy(txn, child, &to, n as u32);
            }
        }
        XmlOut::Fragment(_) => {}
    }
}
