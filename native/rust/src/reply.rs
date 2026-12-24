//! What a call returns: a status, some texts and some arrays of `u32`.

use rustc_hash::FxHashMap;

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum Status {
  Ok = 0,
  /// The tool refused the input. `DIAGNOSTICS` says why.
  Refused = 1,
  /// The call itself was wrong: bad options, an unknown id, text that is not UTF-8.
  BadCall = 2,
  Panic = 3,
  /// Resolving found nothing.
  NotFound = 4,
}

/// The texts of a reply. The numbers are part of the ABI.
pub mod part {
  pub const CODE: usize = 0;
  pub const MAP: usize = 1;
  /// JSON, see `diagnostics.rs`. Errors and warnings.
  pub const DIAGNOSTICS: usize = 2;
  /// Files that were read, each ending in a 0 byte: the tsconfig files of a transform.
  pub const FILES: usize = 3;
  /// The text that the offsets in the arrays point into.
  pub const STRINGS: usize = 4;
  /// JSON: the syntax tree, the chunks of a bundle, the CSS module exports, or the options error.
  pub const JSON: usize = 5;
  pub const COUNT: usize = 6;
}

/// The arrays of a reply. The numbers are part of the ABI.
pub mod words {
  pub const IMPORTS: usize = 0;
  pub const NAMES: usize = 1;
  pub const EXPORTS: usize = 2;
  /// Single values: see the call.
  pub const FACTS: usize = 3;
  pub const COUNT: usize = 4;
}

pub struct Reply {
  pub status: Status,
  pub texts: [Vec<u8>; part::COUNT],
  pub words: [Vec<u32>; words::COUNT],
}

impl Reply {
  pub fn new(status: Status) -> Self {
    Self { status, texts: Default::default(), words: Default::default() }
  }

  /// A failure without a place in a source: `message` alone.
  pub fn failed(status: Status, message: &str) -> Self {
    let mut reply = Self::new(status);
    let one = FxHashMap::from_iter([("severity", "error"), ("code", "NATIVE"), ("message", message)]);
    reply.texts[part::DIAGNOSTICS] = serde_json::to_vec(&[one]).unwrap_or_default();
    reply
  }
}

/// # Safety
/// `reply` must come from a call and not be freed.
unsafe fn view<'a>(reply: u64) -> Option<&'a Reply> {
  unsafe { (reply as *const Reply).as_ref() }
}

/// # Safety
/// See [`view`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_reply_status(reply: u64) -> u32 {
  unsafe { view(reply) }.map_or(Status::BadCall as u32, |r| r.status as u32)
}

/// The length in bytes of a text, 0 for one the reply does not have.
///
/// # Safety
/// See [`view`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_reply_text_len(reply: u64, part: u32) -> u64 {
  unsafe { view(reply) }.and_then(|r| r.texts.get(part as usize)).map_or(0, |t| t.len() as u64)
}

/// Copies a text to `out` and returns how much was copied, at most `cap`.
///
/// # Safety
/// See [`view`]. `out` must have room for `cap` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_reply_text(reply: u64, part: u32, out: *mut u8, cap: usize) -> u64 {
  unsafe { view(reply) }
    .and_then(|r| r.texts.get(part as usize))
    .map_or(0, |t| unsafe { copy(t, out, cap) })
}

/// The number of `u32` in an array, 0 for one the reply does not have.
///
/// # Safety
/// See [`view`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_reply_words_len(reply: u64, part: u32) -> u64 {
  unsafe { view(reply) }.and_then(|r| r.words.get(part as usize)).map_or(0, |t| t.len() as u64)
}

/// Copies an array to `out` and returns how many `u32` were copied, at most `cap`.
///
/// # Safety
/// See [`view`]. `out` must have room for `cap` `u32`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_reply_words(reply: u64, part: u32, out: *mut u32, cap: usize) -> u64 {
  unsafe { view(reply) }
    .and_then(|r| r.words.get(part as usize))
    .map_or(0, |t| unsafe { copy(t, out, cap) })
}

unsafe fn copy<T: Copy>(from: &[T], out: *mut T, cap: usize) -> u64 {
  let n = from.len().min(cap);
  if n > 0 {
    unsafe { std::ptr::copy_nonoverlapping(from.as_ptr(), out, n) };
  }
  n as u64
}

/// Frees a reply. 0 is allowed.
///
/// # Safety
/// `reply` must come from a call and not be freed already.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_reply_free(reply: u64) {
  if reply != 0 {
    drop(unsafe { Box::from_raw(reply as *mut Reply) });
  }
}
