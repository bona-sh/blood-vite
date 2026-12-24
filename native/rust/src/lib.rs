//! The native tools Vite 8.4.5 uses (rolldown, oxc, lightningcss), behind a C ABI for Blood.
//!
//! This layer only converts: what the tools decide stays in the tools, what Vite decides stays in
//! Blood. The rules of the boundary:
//!
//! - Every call can be made from any thread, at the same time as any other.
//! - Text goes in as (pointer, length), is only read during the call, and must be UTF-8.
//! - Most calls return a *reply*, which the caller owns: read it with `bv_reply_*`, then free it
//!   with `bv_reply_free`, once. It is never 0.
//! - Transformers and resolvers are ids into a table, not pointers: a freed or made-up id gives
//!   an error reply.
//! - A panic in here becomes a reply with the status `PANIC`. A stack overflow cannot be caught
//!   and ends the process; the parser is recursive, so call from a thread with 8 MB of stack.

mod bundle;
mod css;
mod diagnostics;
mod module;
mod options;
mod reply;
mod resolve;
mod sass;
mod transform;

use std::{any::Any, cell::RefCell, panic, sync::Once};

use reply::{Reply, Status};

#[global_allocator]
static ALLOC: mimalloc_safe::MiMalloc = mimalloc_safe::MiMalloc;

/// Raised when a signature, a record or the number of a part changes.
pub const ABI_VERSION: u32 = 1;

/// Text that Blood passed as a `[u8]` or `str`. An empty slice may come with a null pointer.
///
/// # Safety
/// `ptr` must point to `len` bytes that do not change during the call.
pub(crate) unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
  if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, len) } }
}

/// As [`bytes`], for text.
///
/// # Safety
/// See [`bytes`].
pub(crate) unsafe fn text<'a>(ptr: *const u8, len: usize) -> Result<&'a str, String> {
  std::str::from_utf8(unsafe { bytes(ptr, len) }).map_err(|e| format!("not UTF-8: {e}"))
}

thread_local! {
  /// What the last panic on this thread said, while a call is running on it.
  static PANIC: RefCell<Option<Option<String>>> = const { RefCell::new(None) };
}

/// Runs the body of a call. Neither a panic nor an error gets past it.
pub(crate) fn guard(body: impl FnOnce() -> Result<Reply, String>) -> u64 {
  static HOOK: Once = Once::new();
  HOOK.call_once(|| {
    let default = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
      let kept = PANIC.try_with(|p| match p.try_borrow_mut() {
        Ok(mut p) if p.is_some() => {
          *p = Some(Some(info.to_string()));
          true
        }
        _ => false,
      });
      // A thread that is not running a call has nobody to report to.
      if kept != Ok(true) {
        default(info);
      }
    }));
  });
  let outer = PANIC.replace(Some(None));
  // The tools do not promise unwind safety, but nothing of a failed call is used again: its
  // arena, builder or bundler dies with it, and the shared caches are behind locks.
  let result = panic::catch_unwind(panic::AssertUnwindSafe(body));
  let said = PANIC.replace(outer).flatten();
  let reply = match result {
    Ok(Ok(reply)) => reply,
    Ok(Err(message)) => Reply::failed(Status::BadCall, &message),
    Err(payload) => {
      Reply::failed(Status::Panic, &said.unwrap_or_else(|| payload_text(payload.as_ref())))
    }
  };
  Box::into_raw(Box::new(reply)) as u64
}

fn payload_text(payload: &(dyn Any + Send)) -> String {
  payload
    .downcast_ref::<&str>()
    .map(|s| (*s).to_string())
    .or_else(|| payload.downcast_ref::<String>().cloned())
    .unwrap_or_else(|| "panic".to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn bv_abi_version() -> u32 {
  ABI_VERSION
}

/// Panics on purpose, to test that a panic stays in here.
#[unsafe(no_mangle)]
pub extern "C" fn bv_test_panic() -> u64 {
  guard(|| panic!("asked for by bv_test_panic"))
}
