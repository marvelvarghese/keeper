//! macOS 14 and later: ScreenCaptureKit's picture of one window, with a
//! filter that holds that window alone. It uses the Screen Recording
//! permission the call's audio already asked for, and never asks itself.

use screencapturekit::prelude::*;
use screencapturekit::screenshot_manager::{CGImageExt, SCScreenshotManager};

use crate::picture::{Frame, MAX_SIDE};
use crate::sampler::Screen;
use crate::window::WindowInfo;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
}

pub struct Windows;

fn on_screen() -> Result<Vec<SCWindow>, String> {
    // SAFETY: a CoreGraphics call with no arguments and no preconditions; it never prompts.
    if !unsafe { CGPreflightScreenCaptureAccess() } {
        return Err("Screen Recording permission is not granted".into());
    }
    let content = SCShareableContent::create()
        .with_on_screen_windows_only(true)
        .with_exclude_desktop_windows(true)
        .get()
        .map_err(|e| format!("ScreenCaptureKit: {e:?}"))?;
    Ok(content.windows())
}

impl Screen for Windows {
    fn windows(&mut self) -> Result<Vec<WindowInfo>, String> {
        Ok(on_screen()?
            .into_iter()
            .filter(|w| w.window_layer() == 0)
            .filter_map(|w| {
                let app = w.owning_application()?;
                let frame = w.frame();
                Some(WindowInfo {
                    id: u64::from(w.window_id()),
                    pid: u32::try_from(app.process_id()).ok()?,
                    app: app.application_name(),
                    title: w.title().unwrap_or_default(),
                    width: frame.size.width.max(0.0) as u32,
                    height: frame.size.height.max(0.0) as u32,
                })
            })
            .collect())
    }

    fn picture(&mut self, window: &WindowInfo) -> Result<Option<Frame>, String> {
        let Some(found) = on_screen()?.into_iter().find(|w| u64::from(w.window_id()) == window.id) else { return Ok(None) };
        let filter = SCContentFilter::create().with_window(&found).build().map_err(|e| format!("filter: {e:?}"))?;
        // Its own pixels, two for a point on most screens, and no more than is kept.
        let points = f64::from(window.width.max(window.height)).max(1.0);
        let scale = f64::from(filter.point_pixel_scale()).max(1.0).min(f64::from(MAX_SIDE) / points);
        let side = |v: u32| ((f64::from(v) * scale).round() as u32).max(1);
        let config = SCStreamConfiguration::new()
            .with_width(side(window.width))
            .with_height(side(window.height))
            .with_shows_cursor(false);
        let image = SCScreenshotManager::capture_image(&filter, &config).map_err(|e| format!("picture: {e:?}"))?;
        let (width, height) = (image.width() as u32, image.height() as u32);
        let rgba = image.rgba_data().map_err(|e| format!("pixels: {e:?}"))?;
        Ok(Frame::new(width, height, rgba))
    }
}
