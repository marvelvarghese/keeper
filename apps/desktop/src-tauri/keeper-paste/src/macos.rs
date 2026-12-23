//! macOS: NSPasteboard and a ⌘V from CoreGraphics, which needs Accessibility.

use std::ffi::c_void;
use std::ptr::NonNull;

use objc2::rc::autoreleasepool;
use objc2::runtime::ProtocolObject;
use objc2_app_kit::{NSPasteboard, NSPasteboardContentsOptions, NSPasteboardItem, NSPasteboardTypeString, NSPasteboardWriting, NSWorkspace};
use objc2_core_foundation::{CFBoolean, CFDictionary, CFString};
use objc2_core_graphics::{CGEvent, CGEventFlags, CGEventSource, CGEventSourceStateID, CGEventTapLocation};
use objc2_foundation::{NSArray, NSData, NSString};

use crate::{Desk, Saved, Target, Why};

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: NonNull<CFString>;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
}
#[link(name = "Carbon", kind = "framework")]
extern "C" {
    /// On while any password field has the keyboard.
    fn IsSecureEventInputEnabled() -> u8;
}

/// The key V is on, on most layouts.
const KEY_V: u16 = 9;
/// Clipboard managers leave what carries these alone (nspasteboard.org).
const NOT_TO_KEEP: [&str; 2] = ["org.nspasteboard.TransientType", "org.nspasteboard.ConcealedType"];

pub struct Mac;

impl Desk for Mac {
    fn permitted(&mut self, ask: bool) -> bool {
        // SAFETY: the key is a constant of the framework, and the dictionary outlives the call.
        unsafe {
            let options = CFDictionary::from_slices(&[kAXTrustedCheckOptionPrompt.as_ref()], &[CFBoolean::new(ask)]);
            AXIsProcessTrustedWithOptions((&raw const *options).cast()) != 0
        }
    }

    fn target(&mut self) -> Option<Target> {
        autoreleasepool(|_| {
            let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
            u64::try_from(app.processIdentifier()).ok().map(Target)
        })
    }

    fn secret(&mut self) -> bool {
        // SAFETY: no arguments and no preconditions.
        unsafe { IsSecureEventInputEnabled() != 0 }
    }

    fn keys_held(&mut self) -> bool {
        let held = CGEventSource::flags_state(CGEventSourceStateID::CombinedSessionState);
        held.intersects(CGEventFlags::MaskShift | CGEventFlags::MaskControl | CGEventFlags::MaskAlternate | CGEventFlags::MaskCommand)
    }

    fn save(&mut self) -> Result<Saved, Why> {
        autoreleasepool(|_| {
            let board = NSPasteboard::generalPasteboard();
            // None is an error (macOS may refuse to let it be read), not an empty one.
            let items = board.pasteboardItems().ok_or(Why::Clipboard)?;
            let mut saved = Saved::new();
            for item in items {
                let mut formats = Vec::new();
                for kind in item.types() {
                    let name = kind.to_string();
                    match item.dataForType(&kind) {
                        Some(data) => formats.push((name, data.to_vec())),
                        // Files another app still has to make could not be put back.
                        None if name.contains("promised-file") => return Err(Why::Clipboard),
                        None => {}
                    }
                }
                if formats.is_empty() {
                    return Err(Why::Clipboard);
                }
                saved.push(formats);
            }
            Ok(saved)
        })
    }

    fn put(&mut self, text: &str) -> Result<(), Why> {
        autoreleasepool(|_| {
            let board = NSPasteboard::generalPasteboard();
            // Not to the member's other devices (Universal Clipboard).
            board.prepareForNewContentsWithOptions(NSPasteboardContentsOptions::CurrentHostOnly);
            // SAFETY: a constant of the framework.
            let string = unsafe { NSPasteboardTypeString };
            if !board.setString_forType(&NSString::from_str(text), string) {
                return Err(Why::Clipboard);
            }
            for mark in NOT_TO_KEEP {
                board.setData_forType(Some(&NSData::new()), &NSString::from_str(mark));
            }
            Ok(())
        })
    }

    fn stamp(&mut self) -> u64 {
        NSPasteboard::generalPasteboard().changeCount() as u64
    }

    fn restore(&mut self, saved: &Saved) -> Result<(), Why> {
        autoreleasepool(|_| {
            let board = NSPasteboard::generalPasteboard();
            board.clearContents();
            if saved.is_empty() {
                return Ok(());
            }
            let items: Vec<_> = saved
                .iter()
                .map(|formats| {
                    let item = NSPasteboardItem::new();
                    for (kind, data) in formats {
                        item.setData_forType(&NSData::with_bytes(data), &NSString::from_str(kind));
                    }
                    ProtocolObject::<dyn NSPasteboardWriting>::from_retained(item)
                })
                .collect();
            board.writeObjects(&NSArray::from_retained_slice(&items)).then_some(()).ok_or(Why::Clipboard)
        })
    }

    fn paste(&mut self) -> Result<(), Why> {
        let source = CGEventSource::new(CGEventSourceStateID::Private);
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(source.as_deref(), KEY_V, down).ok_or(Why::Failed)?;
            CGEvent::set_flags(Some(&event), CGEventFlags::MaskCommand);
            CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
        }
        Ok(())
    }
}
