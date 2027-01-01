//! A new page's first bytes, for a page that is made without a connection
//! (keeper-offline KN-1, keeper-phones KZ-18). The server seeds the same page
//! with the same bytes when it hears of it, so Yjs keeps one root and not two.

/// The seed of `pg_0123456789ab4def8123456789abcdef`, as `tests/blocks/src/seed.test.ts`
/// pins it. Every page's is this one with twelve letters of its own id in it.
const PINNED: &[u8] = b"\x01\x07\x00\x00\x07\x01\x08document\x03\x0ablockGroup\x07\x00\x00\x00\x03\x0eblockContainer\
\x07\x00\x00\x01\x03\x09paragraph\x28\x00\x00\x02\x0fbackgroundColor\x01w\x07default\
\x28\x00\x00\x02\x09textColor\x01w\x07default\x28\x00\x00\x02\x0dtextAlignment\x01w\x04left\
\x28\x00\x00\x01\x02id\x01w\x11seed-0123456789ab\x00";
/// Where those twelve letters end, from the end.
const TAIL: usize = 1;

/// The document of a new page `pg_<32 hex>`: one empty line, whose id is `seed-` and the page's first twelve letters.
#[uniffi::export]
pub fn seed(page: String) -> Option<Vec<u8>> {
    let id = page.strip_prefix("pg_")?;
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return None;
    }
    let mut bytes = PINNED.to_vec();
    let end = bytes.len() - TAIL;
    bytes[end - 12..end].copy_from_slice(&id.as_bytes()[..12]);
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PageDoc;
    use base64::{engine::general_purpose::STANDARD, Engine};

    /// The pin itself, read from the website's own test: it can never be another here.
    fn pinned() -> Vec<u8> {
        let test = include_str!("../../../tests/blocks/src/seed.test.ts");
        let at = test.find("PINNED_SEED_B64").unwrap();
        STANDARD.decode(test[at..].split('"').nth(1).unwrap()).unwrap()
    }

    #[test]
    fn it_is_the_websites_own() {
        assert_eq!(seed("pg_0123456789ab4def8123456789abcdef".into()).unwrap(), pinned());
    }

    #[test]
    fn a_page_made_here_and_there_has_one_first_line() {
        let page = "pg_fedcba9876544321a123456789abcdef";
        let here = PageDoc::open(seed(page.into()).unwrap(), crate::SCHEMA_VERSION).unwrap();
        here.replace("seed-fedcba987654".into(), 0, 0, "Written on a train".into()).unwrap();
        // What the server made of the same page, when it heard of it.
        here.apply(seed(page.into()).unwrap()).unwrap();
        let blocks = here.blocks();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].spans[0].text, "Written on a train");
    }

    #[test]
    fn only_a_page_has_one() {
        for page in ["", "pg_", "pg_0123456789AB4def8123456789abcdef", "usr_0123456789ab4def8123456789abcdef"] {
            assert_eq!(seed(page.into()), None);
        }
    }
}
