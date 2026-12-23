//! Parts of the screen as PNG, which every browser reads by itself.

use ironrdp_pdu::geometry::{InclusiveRectangle, Rectangle as _};
use ironrdp_session::image::DecodedImage;

/// Areas that changed since somebody looked last. More than a few become one.
#[derive(Default)]
pub struct Changed(Vec<InclusiveRectangle>);

const MOST: usize = 12;

impl Changed {
    pub fn add(&mut self, mut area: InclusiveRectangle) {
        // One area may join two that had nothing to do with each other before.
        while let Some(at) = self.0.iter().position(|one| near(one, &area)) {
            area = self.0.swap_remove(at).union(&area);
        }
        self.0.push(area);
        if self.0.len() > MOST {
            let all = InclusiveRectangle::union_all(&self.0);
            self.0 = vec![all];
        }
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn take(&mut self) -> Vec<InclusiveRectangle> {
        core::mem::take(&mut self.0)
    }
}
/// Whether they overlap or touch. Two pictures side by side cost more than one.
fn near(a: &InclusiveRectangle, b: &InclusiveRectangle) -> bool {
    a.left <= b.right.saturating_add(8)
        && b.left <= a.right.saturating_add(8)
        && a.top <= b.bottom.saturating_add(8)
        && b.top <= a.bottom.saturating_add(8)
}

/// Where it stands, four numbers of two bytes, and then the picture.
pub fn of(image: &DecodedImage, area: &InclusiveRectangle) -> Option<Vec<u8>> {
    let right = area.right.min(image.width().checked_sub(1)?);
    let bottom = area.bottom.min(image.height().checked_sub(1)?);
    if area.left > right || area.top > bottom {
        return None;
    }
    let (width, height) = (right - area.left + 1, bottom - area.top + 1);
    let mut colors = Vec::with_capacity(usize::from(width) * usize::from(height) * 3);
    let from = usize::from(area.left) * 4;
    for line in image.data().chunks_exact(image.stride()).skip(usize::from(area.top)).take(usize::from(height)) {
        for dot in line[from..from + usize::from(width) * 4].chunks_exact(4) {
            colors.extend_from_slice(&dot[..3]);
        }
    }
    let mut out = Vec::new();
    for number in [area.left, area.top, width, height] {
        out.extend_from_slice(&number.to_be_bytes());
    }
    let mut encoder = png::Encoder::new(&mut out, width.into(), height.into());
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().ok()?;
    writer.write_image_data(&colors).ok()?;
    writer.finish().ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(left: u16, top: u16, right: u16, bottom: u16) -> InclusiveRectangle {
        InclusiveRectangle { left, top, right, bottom }
    }

    #[test]
    fn areas_that_touch_become_one() {
        let mut changed = Changed::default();
        changed.add(area(0, 0, 10, 10));
        changed.add(area(100, 0, 110, 10));
        assert_eq!(changed.0.len(), 2);
        changed.add(area(5, 5, 105, 6));
        assert_eq!(changed.take(), [area(0, 0, 110, 10)]);
        assert!(changed.is_empty());
    }

    #[test]
    fn many_areas_become_one() {
        let mut changed = Changed::default();
        for at in 0..40 {
            changed.add(area(at * 50, 0, at * 50 + 1, 1));
        }
        assert!(changed.0.len() <= MOST);
        assert_eq!(changed.0.iter().map(|one| one.right).max(), Some(1951));
    }

    #[test]
    fn a_picture_holds_the_right_dots() {
        let image = DecodedImage::new(ironrdp_graphics::image_processing::PixelFormat::RgbA32, 20, 10);
        let found = of(&image, &area(18, 8, 300, 300)).unwrap();
        assert_eq!(&found[..8], [0, 18, 0, 8, 0, 2, 0, 2]);
        let mut reader = png::Decoder::new(std::io::Cursor::new(&found[8..])).read_info().unwrap();
        let mut dots = vec![1; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut dots).unwrap();
        assert_eq!(dots, [0; 12]);
        assert!(of(&image, &area(20, 0, 21, 1)).is_none());
    }
}
