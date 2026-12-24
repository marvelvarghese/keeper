//! Windows 10 1903 and later: Windows.Graphics.Capture of one window. The
//! session stays open while the window is the call's, as Windows draws a border
//! around what is captured and it would blink; it sends a frame when the window
//! changes, and the last one is held.

use windows::core::{Interface, BOOL, PWSTR};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Foundation::{CloseHandle, HMODULE, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE,
    D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible};

use crate::picture::Frame;
use crate::sampler::Screen;
use crate::window::WindowInfo;

fn said(what: &'static str) -> impl Fn(windows::core::Error) -> String {
    move |e| format!("{what}: {e}")
}

/// The path of a process's program.
fn program(pid: u32) -> Option<String> {
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    // SAFETY: the handle is closed on every path, and the buffer is as long as `len` says.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let asked = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        asked.ok()?;
    }
    Some(String::from_utf16_lossy(&path[..len as usize]))
}

unsafe extern "system" fn note(hwnd: HWND, found: LPARAM) -> BOOL {
    // SAFETY: `windows()` passes a Vec that outlives the enumeration, which calls this on its own thread.
    unsafe {
        let found = &mut *(found.0 as *mut Vec<WindowInfo>);
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&raw mut cloaked).cast(), size_of::<u32>() as u32);
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() || cloaked != 0 {
            return true.into();
        }
        let (mut title, mut rect, mut pid) = ([0u16; 512], RECT::default(), 0);
        let len = GetWindowTextW(hwnd, &mut title);
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if len > 0 && GetWindowRect(hwnd, &mut rect).is_ok() {
            if let Some(app) = program(pid) {
                let side = |a: i32, b: i32| u32::try_from(b - a).unwrap_or(0);
                found.push(WindowInfo {
                    id: hwnd.0 as usize as u64,
                    pid,
                    app,
                    title: String::from_utf16_lossy(&title[..len as usize]),
                    width: side(rect.left, rect.right),
                    height: side(rect.top, rect.bottom),
                });
            }
        }
    }
    true.into()
}

struct Session {
    window: u64,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    winrt: IDirect3DDevice,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    size: SizeInt32,
    /// The window as it last was.
    held: Option<(u32, u32, Vec<u8>)>,
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

impl Session {
    fn open(window: u64) -> Result<Self, String> {
        let (mut device, mut context) = (None, None);
        // SAFETY: plain creation calls with valid out pointers.
        let (device, context, winrt, item) = unsafe {
            // Once for the thread; that it was done already is no error.
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
            D3D11CreateDevice(None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut context))
                .map_err(said("device"))?;
            let device: ID3D11Device = device.ok_or("no device")?;
            let dxgi: IDXGIDevice = device.cast().map_err(said("dxgi"))?;
            let winrt: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&dxgi).and_then(|d| d.cast()).map_err(said("winrt device"))?;
            let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().map_err(said("capture"))?;
            let item: GraphicsCaptureItem = interop.CreateForWindow(HWND(window as usize as *mut _)).map_err(said("window"))?;
            (device, context.ok_or("no context")?, winrt, item)
        };
        let size = item.Size().map_err(said("size"))?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&winrt, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size).map_err(said("frames"))?;
        // Frames are taken when they are looked at; the handler only has to be there.
        pool.FrameArrived(&TypedEventHandler::new(|_, _| Ok(()))).map_err(said("frames"))?;
        let session = pool.CreateCaptureSession(&item).map_err(said("session"))?;
        // Neither is there on older versions, which draw the pointer and the border.
        let _ = session.SetIsCursorCaptureEnabled(false);
        session.StartCapture().map_err(said("start"))?;
        Ok(Session { window, device, context, winrt, pool, session, size, held: None })
    }

    /// The newest frame, if one came since the last look.
    fn newest(&self) -> Option<Direct3D11CaptureFrame> {
        let mut newest = None;
        while let Ok(frame) = self.pool.TryGetNextFrame() {
            if let Some(old) = Option::<Direct3D11CaptureFrame>::replace(&mut newest, frame) {
                let _ = old.Close();
            }
        }
        newest
    }

    fn read(&mut self, frame: &Direct3D11CaptureFrame) -> Result<(), String> {
        let size = frame.ContentSize().map_err(said("size"))?;
        let access: IDirect3DDxgiInterfaceAccess = frame.Surface().and_then(|s| s.cast()).map_err(said("surface"))?;
        // SAFETY: the texture is copied to one the processor may read, which is unmapped before it is dropped; rows are read by its own pitch, within its own size.
        unsafe {
            let texture: ID3D11Texture2D = access.GetInterface().map_err(said("texture"))?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            texture.GetDesc(&mut desc);
            // The window may have been made smaller than the frame.
            let (width, height) = (desc.Width.min(size.Width.max(0) as u32), desc.Height.min(size.Height.max(0) as u32));
            desc.Usage = D3D11_USAGE_STAGING;
            desc.BindFlags = 0;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            desc.MiscFlags = 0;
            let mut copy = None;
            self.device.CreateTexture2D(&desc, None, Some(&mut copy)).map_err(said("copy"))?;
            let copy: ID3D11Texture2D = copy.ok_or("no copy")?;
            self.context.CopyResource(&copy, &texture);
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.context.Map(&copy, 0, D3D11_MAP_READ, 0, Some(&mut mapped)).map_err(said("read"))?;
            let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
            for y in 0..height as usize {
                let row = std::slice::from_raw_parts(mapped.pData.cast::<u8>().add(y * mapped.RowPitch as usize), width as usize * 4);
                rgba.extend(row.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0], 255]));
            }
            self.context.Unmap(&copy, 0);
            self.held = Some((width, height, rgba));
        }
        // The next ones at the window's new size.
        if (size.Width, size.Height) != (self.size.Width, self.size.Height) && size.Width > 0 && size.Height > 0 {
            self.pool.Recreate(&self.winrt, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size).map_err(said("size"))?;
            self.size = size;
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct Windows {
    session: Option<Session>,
}

// SAFETY: the sampler moves it to its thread before the first call and uses it
// there alone; it holds nothing until then.
unsafe impl Send for Windows {}

impl Screen for Windows {
    fn windows(&mut self) -> Result<Vec<WindowInfo>, String> {
        let mut found: Vec<WindowInfo> = Vec::new();
        // SAFETY: see `note`.
        unsafe { EnumWindows(Some(note), LPARAM(&raw mut found as isize)) }.map_err(said("windows"))?;
        Ok(found)
    }

    fn picture(&mut self, window: &WindowInfo) -> Result<Option<Frame>, String> {
        if self.session.as_ref().is_none_or(|s| s.window != window.id) {
            self.session = None;
            self.session = Some(Session::open(window.id)?);
        }
        let Some(session) = self.session.as_mut() else { return Ok(None) };
        if let Some(frame) = session.newest() {
            let read = session.read(&frame);
            let _ = frame.Close();
            if let Err(error) = read {
                self.session = None;
                return Err(error);
            }
        }
        Ok(session.held.as_ref().and_then(|(width, height, rgba)| Frame::new(*width, *height, rgba.clone())))
    }

    fn rest(&mut self) {
        self.session = None;
    }
}
