//! Windows: the clipboard, a Ctrl+V, and UI Automation to know a password
//! field. An app that runs as administrator takes no keys from this one.

use windows::core::{w, HSTRING};
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL};
use windows::Win32::Graphics::Gdi::{DeleteEnhMetaFile, GetEnhMetaFileBits, SetEnhMetaFileBits, HENHMETAFILE};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardSequenceNumber, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, UIA_ComboBoxControlTypeId, UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_IsPasswordPropertyId};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT, VK_V,
};
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use crate::{Desk, Saved, Target, Why};

const CF_UNICODETEXT: u32 = 13;

const CF_ENHMETAFILE: u32 = 14;

/// Formats that are not a block of memory. Windows makes the pictures among
/// them again from CF_DIB and CF_ENHMETAFILE, which are kept.
fn is_handle(format: u32) -> bool {
    matches!(format, 2 | 3 | 9 | 0x80..=0x8E | 0x200..=0x3FF)
}

/// The clipboard, open; closed when dropped.
struct Open;

impl Open {
    fn new() -> Result<Self, Why> {
        // Another app may have it for a moment.
        for _ in 0..20 {
            // SAFETY: closed by `drop`.
            if unsafe { OpenClipboard(None) }.is_ok() {
                return Ok(Open);
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        Err(Why::Clipboard)
    }

    fn read(&self, format: u32) -> Option<Vec<u8>> {
        if format == CF_ENHMETAFILE {
            // SAFETY: the clipboard is open, so the picture stays; the second call is given as much room as the first asked for.
            unsafe {
                let picture = HENHMETAFILE(GetClipboardData(format).ok()?.0);
                let mut data = vec![0; GetEnhMetaFileBits(picture, None) as usize];
                let got = GetEnhMetaFileBits(picture, Some(&mut data)) as usize;
                return (got > 0 && got == data.len()).then_some(data);
            }
        }
        // SAFETY: the clipboard is open, so the memory stays; it is read within its own size.
        unsafe {
            let memory = HGLOBAL(GetClipboardData(format).ok()?.0);
            let size = GlobalSize(memory);
            let at = GlobalLock(memory);
            if at.is_null() {
                return None;
            }
            let data = std::slice::from_raw_parts(at.cast::<u8>(), size).to_vec();
            let _ = GlobalUnlock(memory);
            Some(data)
        }
    }

    fn write(&self, format: u32, data: &[u8]) -> Result<(), Why> {
        if format == CF_ENHMETAFILE {
            // SAFETY: the picture is the clipboard's once it took it, and else deleted.
            unsafe {
                let picture = SetEnhMetaFileBits(data);
                if picture.is_invalid() {
                    return Err(Why::Clipboard);
                }
                return SetClipboardData(format, Some(HANDLE(picture.0))).map(|_| ()).map_err(|_| {
                    let _ = DeleteEnhMetaFile(Some(picture));
                    Why::Clipboard
                });
            }
        }
        // SAFETY: the memory is as large as what is copied to it. It is the clipboard's once it took it, and else freed.
        unsafe {
            let memory = GlobalAlloc(GMEM_MOVEABLE, data.len().max(1)).map_err(|_| Why::Clipboard)?;
            let at = GlobalLock(memory);
            if at.is_null() {
                let _ = GlobalFree(Some(memory));
                return Err(Why::Clipboard);
            }
            std::ptr::copy_nonoverlapping(data.as_ptr(), at.cast::<u8>(), data.len());
            let _ = GlobalUnlock(memory);
            if SetClipboardData(format, Some(HANDLE(memory.0))).is_err() {
                let _ = GlobalFree(Some(memory));
                return Err(Why::Clipboard);
            }
        }
        Ok(())
    }

    fn empty(&self) -> Result<(), Why> {
        // SAFETY: the clipboard is open.
        unsafe { EmptyClipboard() }.map_err(|_| Why::Clipboard)
    }
}

impl Drop for Open {
    fn drop(&mut self) {
        // SAFETY: opened by `new`.
        let _ = unsafe { CloseClipboard() };
    }
}

fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    let flags = if up { KEYEVENTF_KEYUP } else { Default::default() };
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: flags, ..Default::default() } } }
}

/// `None` when it cannot be told.
fn is_password() -> Option<bool> {
    // SAFETY: COM is let go of as often as it was taken; the objects are gone before.
    unsafe {
        let taken = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let asked = (|| {
            let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
            let focused = automation.GetFocusedElement().ok()?;
            // Asked without its default, which is "no" also for what never said.
            let said = focused.GetCurrentPropertyValueEx(UIA_IsPasswordPropertyId, true).ok()?;
            if let Ok(password) = bool::try_from(&said) {
                return Some(password);
            }
            // A text field that says nothing of it is taken for a plain one; a window or a pane may hide anything.
            let kind = focused.CurrentControlType().ok()?;
            [UIA_EditControlTypeId, UIA_DocumentControlTypeId, UIA_ComboBoxControlTypeId].contains(&kind).then_some(false)
        })();
        if taken {
            CoUninitialize();
        }
        asked
    }
}

pub struct Windows;

impl Desk for Windows {
    fn permitted(&mut self, _ask: bool) -> bool {
        true
    }

    fn target(&mut self) -> Option<Target> {
        // SAFETY: no arguments and no preconditions.
        let window = unsafe { GetForegroundWindow() };
        (!window.is_invalid()).then_some(Target(window.0 as usize as u64))
    }

    fn secret(&mut self) -> bool {
        is_password().unwrap_or(true)
    }

    fn keys_held(&mut self) -> bool {
        // SAFETY: as above.
        [VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN].iter().any(|vk| unsafe { GetAsyncKeyState(i32::from(vk.0)) } < 0)
    }

    fn save(&mut self) -> Result<Saved, Why> {
        // SAFETY: a constant string.
        let contents = unsafe { RegisterClipboardFormatW(w!("FileContents")) };
        let open = Open::new()?;
        let (mut formats, mut others, mut format) = (Vec::new(), 0, 0);
        loop {
            // SAFETY: the clipboard is open.
            format = unsafe { EnumClipboardFormats(format) };
            if format == 0 {
                break;
            }
            match (!is_handle(format)).then(|| open.read(format)).flatten() {
                Some(data) => formats.push((format.to_string(), data)),
                // Files another app still has to give (from a mail, a remote desktop) could not be put back.
                None if format == contents => return Err(Why::Clipboard),
                None => others += 1,
            }
        }
        match (formats.is_empty(), others) {
            (true, 0) => Ok(Vec::new()),
            // Only what cannot be put back.
            (true, _) => Err(Why::Clipboard),
            _ => Ok(vec![formats]),
        }
    }

    fn put(&mut self, text: &str) -> Result<(), Why> {
        let open = Open::new()?;
        open.empty()?;
        let wide: Vec<u8> = HSTRING::from(text).iter().copied().chain([0]).flat_map(u16::to_le_bytes).collect();
        open.write(CF_UNICODETEXT, &wide)?;
        // Neither the clipboard's history (Win+V), other devices nor clipboard managers keep it.
        for name in [w!("ExcludeClipboardContentFromMonitorProcessing"), w!("CanIncludeInClipboardHistory"), w!("CanUploadToCloudClipboard")] {
            // SAFETY: a constant string.
            let format = unsafe { RegisterClipboardFormatW(name) };
            if format != 0 {
                let _ = open.write(format, &0u32.to_le_bytes());
            }
        }
        Ok(())
    }

    fn stamp(&mut self) -> u64 {
        // SAFETY: no arguments and no preconditions.
        u64::from(unsafe { GetClipboardSequenceNumber() })
    }

    fn restore(&mut self, saved: &Saved) -> Result<(), Why> {
        let open = Open::new()?;
        open.empty()?;
        let mut all = Ok(());
        for (format, data) in saved.iter().flatten() {
            if let Ok(format) = format.parse() {
                all = open.write(format, data).and(all);
            }
        }
        all
    }

    fn paste(&mut self) -> Result<(), Why> {
        let keys = [key(VK_CONTROL, false), key(VK_V, false), key(VK_V, true), key(VK_CONTROL, true)];
        // SAFETY: the array and the size of one are right.
        let sent = unsafe { SendInput(&keys, size_of::<INPUT>() as i32) };
        if sent as usize == keys.len() { Ok(()) } else { Err(Why::Failed) }
    }
}
