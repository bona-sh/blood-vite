//! Native Sass / SCSS compilation via `grass_compiler`, with dependency tracking for HMR
//! and stack/recursion guards (OJ trap #53).

use std::{
  cell::Cell,
  collections::{HashMap, HashSet},
  hint::black_box,
  io,
  path::{Path, PathBuf},
  sync::{Arc, Mutex},
};

use grass_compiler::{
  Builtin, ErrorKind, Fs, InputSyntax, Logger, Options as GrassOptions, OutputStyle,
  Result as SassResult, Visitor,
  codemap::SpanLoc,
  sass_value::{ArgumentResult, Value},
};
use serde::Deserialize;

use crate::{
  diagnostics::{self, Loc, Problem},
  guard, options,
  reply::{Reply, Status, part},
  text,
};

/// Dedicated worker thread stack size so recursive Sass parsing/evaluation never depends on the
/// caller's stack size.
const WORKER_STACK_BYTES: usize = 8 * 1024 * 1024;

/// Maximum stack growth allowed inside recursive `@mixin` / `@function` evaluation (leaves >6 MB
/// headroom on the 8 MB worker stack so stack overflow is prevented cleanly).
const MAX_RECURSION_STACK_BYTES: usize = 2 * 1024 * 1024;

/// Hard upper bound on total guarded callable invocations in a single compile.
const MAX_GUARD_CALLS: usize = 100_000;

/// Maximum syntactic nesting depth (`(`, `[`, `{`) before parsing.
const MAX_NESTING_DEPTH: usize = 512;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct Options {
  /// Extra directories searched for `@use` / `@forward` / `@import`.
  load_paths: Vec<String>,
  /// `"scss"` or `"sass"` (indented). Inferred from the file extension when omitted.
  syntax: Option<String>,
  /// `"expanded"` (default) or `"compressed"`.
  style: Option<String>,
  /// Suppress `@warn` diagnostics when `true`.
  quiet: bool,
  /// Optional path aliases (`find` -> `to`) from `resolve.alias`.
  aliases: Vec<Alias>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Alias {
  find: String,
  to: String,
}

#[derive(Clone, Copy)]
struct GuardState {
  stack_base: usize,
  calls: usize,
}

thread_local! {
  static SASS_GUARD: Cell<Option<GuardState>> = const { Cell::new(None) };
}

fn bv_recursion_guard(args: ArgumentResult, _visitor: &mut Visitor) -> SassResult<Value> {
  let mut stack_marker = 0u8;
  let sp = black_box(&mut stack_marker as *mut u8) as usize;
  let exceeded = SASS_GUARD.with(|cell| {
    let Some(mut state) = cell.get() else { return false };
    state.calls = state.calls.saturating_add(1);
    let used = state.stack_base.abs_diff(sp);
    cell.set(Some(state));
    used > MAX_RECURSION_STACK_BYTES || state.calls > MAX_GUARD_CALLS
  });
  if exceeded {
    return Err(("Maximum call stack size exceeded.", args.span()).into());
  }
  Ok(Value::Null)
}

#[derive(Debug)]
struct TrackingFs {
  entry_path: PathBuf,
  entry_canonical: Option<PathBuf>,
  entry_bytes: Vec<u8>,
  aliases: Vec<Alias>,
  load_paths: Vec<PathBuf>,
  deps: Mutex<Vec<PathBuf>>,
  seen_deps: Mutex<HashSet<PathBuf>>,
  /// 1-based line numbers inserted into `.sass` files by recursion guard instrumentation,
  /// used to map error line numbers back to the original source.
  inserted_lines: Mutex<HashMap<PathBuf, Vec<usize>>>,
}

impl TrackingFs {
  fn new(
    entry_path: PathBuf,
    entry_bytes: Vec<u8>,
    entry_inserted: Vec<usize>,
    aliases: Vec<Alias>,
    load_paths: Vec<PathBuf>,
  ) -> Self {
    let entry_canonical = std::fs::canonicalize(&entry_path).ok();
    let mut inserted = HashMap::new();
    if !entry_inserted.is_empty() {
      inserted.insert(entry_path.clone(), entry_inserted.clone());
      if let Some(ref canon) = entry_canonical {
        inserted.insert(canon.clone(), entry_inserted);
      }
    }
    Self {
      entry_path,
      entry_canonical,
      entry_bytes,
      aliases,
      load_paths,
      deps: Mutex::new(Vec::new()),
      seen_deps: Mutex::new(HashSet::new()),
      inserted_lines: Mutex::new(inserted),
    }
  }

  fn is_entry(&self, path: &Path) -> bool {
    path == self.entry_path || self.entry_canonical.as_deref() == Some(path)
  }

  /// Resolves `resolve.alias` prefixes or explicit-extension `load_paths` when `grass_compiler`
  /// joined a bare/aliased specifier onto the importer's directory.
  fn remap(&self, path: &Path) -> Option<PathBuf> {
    if path.exists() {
      return None;
    }
    let s = path.to_str()?;
    // 1. Check configured aliases at a `/` path boundary (e.g. `<dir>/@styles/_vars.scss`).
    for alias in &self.aliases {
      if alias.find.is_empty() {
        continue;
      }
      let needle = format!("/{}", alias.find);
      if let Some(pos) = s.rfind(&needle) {
        let after = pos + needle.len();
        if after == s.len() || s.as_bytes()[after] == b'/' {
          let rest = &s[after..];
          let candidate = PathBuf::from(format!("{}{}", alias.to, rest));
          if candidate.exists() {
            return Some(candidate);
          }
        }
      }
    }
    // 2. Work around grass_compiler's TODO where explicit `.scss`/`.sass`/`.css` extensions
    //    skip `load_paths`: if `path` is under the entry's dir (or any seen dep's dir) and does
    //    not exist there, check the relative tail under `load_paths`.
    if !self.load_paths.is_empty() {
      let mut roots: Vec<PathBuf> = Vec::new();
      if let Some(parent) = self.entry_path.parent() {
        roots.push(parent.to_path_buf());
      }
      if let Some(parent) = self.entry_canonical.as_deref().and_then(Path::parent) {
        roots.push(parent.to_path_buf());
      }
      if let Ok(deps) = self.deps.lock() {
        for dep in deps.iter() {
          if let Some(parent) = dep.parent() {
            roots.push(parent.to_path_buf());
          }
        }
      }
      for base in roots {
        if let Ok(rel) = path.strip_prefix(&base) {
          for lp in &self.load_paths {
            let candidate = lp.join(rel);
            if candidate.exists() {
              return Some(candidate);
            }
          }
        }
      }
    }
    None
  }

  fn record_dep(&self, path: &Path) {
    if self.is_entry(path) {
      return;
    }
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if self.is_entry(&canonical) {
      return;
    }
    if let Ok(mut seen) = self.seen_deps.lock()
      && seen.insert(canonical.clone())
      && let Ok(mut deps) = self.deps.lock()
    {
      deps.push(canonical);
    }
  }

  fn take_deps(&self) -> Vec<PathBuf> {
    self.deps.lock().map(|g| g.clone()).unwrap_or_default()
  }

  fn adjust_line(&self, file: &str, line: usize) -> usize {
    let Ok(map) = self.inserted_lines.lock() else { return line };
    let path = Path::new(file);
    let inserted = map
      .get(path)
      .or_else(|| std::fs::canonicalize(path).ok().and_then(|c| map.get(&c)));
    let Some(lines) = inserted else { return line };
    let added_before = lines.iter().filter(|&&ins| ins < line).count();
    line.saturating_sub(added_before).max(1)
  }
}

impl Fs for TrackingFs {
  fn is_dir(&self, path: &Path) -> bool {
    if path.is_dir() {
      return true;
    }
    self.remap(path).is_some_and(|p| p.is_dir())
  }

  fn is_file(&self, path: &Path) -> bool {
    if self.is_entry(path) || path.is_file() {
      return true;
    }
    self.remap(path).is_some_and(|p| p.is_file())
  }

  fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
    if self.is_entry(path) {
      return Ok(self.entry_canonical.clone().unwrap_or_else(|| self.entry_path.clone()));
    }
    let target = self.remap(path).unwrap_or_else(|| path.to_path_buf());
    std::fs::canonicalize(&target).or(Ok(target))
  }

  fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
    if self.is_entry(path) {
      return Ok(self.entry_bytes.clone());
    }
    let target = self.remap(path).unwrap_or_else(|| path.to_path_buf());
    let raw = std::fs::read(&target)?;
    self.record_dep(&target);
    let Ok(src) = std::str::from_utf8(&raw) else { return Ok(raw) };
    let is_sass = target
      .extension()
      .and_then(|e| e.to_str())
      .is_some_and(|e| e.eq_ignore_ascii_case("sass"));
    if let Err(msg) = check_nesting_depth(src, is_sass) {
      return Err(io::Error::new(io::ErrorKind::InvalidData, msg));
    }
    let (instrumented, inserted) = instrument_callables(src, is_sass);
    if !inserted.is_empty()
      && let Ok(mut map) = self.inserted_lines.lock()
    {
      map.insert(target.clone(), inserted.clone());
      if let Ok(canon) = std::fs::canonicalize(&target) {
        map.insert(canon, inserted);
      }
    }
    Ok(instrumented.into_bytes())
  }
}

struct CollectingLogger {
  quiet: bool,
  warnings: Arc<Mutex<Vec<Problem>>>,
}

impl std::fmt::Debug for CollectingLogger {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    f.debug_struct("CollectingLogger").field("quiet", &self.quiet).finish()
  }
}

impl Logger for CollectingLogger {
  fn debug(&self, _location: SpanLoc, _message: &str) {}

  fn warn(&self, location: SpanLoc, message: &str) {
    if self.quiet {
      return;
    }
    let loc = Loc {
      file: Some(location.file.name().to_string()),
      line: location.begin.line + 1,
      column: location.begin.column + 1,
    };
    if let Ok(mut list) = self.warnings.lock() {
      list.push(Problem::new("warning", "SASS", message.to_string(), Some(loc)));
    }
  }
}

/// Rejects pathological syntactic nesting (e.g. 10,000 nested parentheses or braces) in O(N) time
/// before `grass_compiler`'s recursive parser touches the input.
fn check_nesting_depth(source: &str, is_sass: bool) -> Result<(), &'static str> {
  let bytes = source.as_bytes();
  let n = bytes.len();
  let mut i = 0usize;
  let mut depth = 0usize;
  while i < n {
    let b = bytes[i];
    if b == b'/' && i + 1 < n {
      if bytes[i + 1] == b'*' {
        i += 2;
        while i + 1 < n && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
          i += 1;
        }
        i = (i + 2).min(n);
        continue;
      }
      if bytes[i + 1] == b'/' {
        i += 2;
        while i < n && bytes[i] != b'\n' {
          i += 1;
        }
        continue;
      }
    }
    if b == b'"' || b == b'\'' {
      let q = b;
      i += 1;
      while i < n {
        if bytes[i] == b'\\' {
          i = (i + 2).min(n);
          continue;
        }
        if bytes[i] == q {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    match b {
      b'(' | b'[' | b'{' => {
        depth += 1;
        if depth > MAX_NESTING_DEPTH {
          return Err("Maximum nesting depth exceeded.");
        }
      }
      b')' | b']' | b'}' => {
        depth = depth.saturating_sub(1);
      }
      _ => {}
    }
    i += 1;
  }

  if is_sass {
    let mut indents: Vec<usize> = Vec::new();
    for line in source.lines() {
      let trimmed = line.trim_start_matches([' ', '\t']);
      if trimmed.is_empty() || trimmed.starts_with("//") {
        continue;
      }
      let indent = line.len() - trimmed.len();
      while indents.last().is_some_and(|&top| top >= indent) {
        indents.pop();
      }
      indents.push(indent);
      if indents.len() > MAX_NESTING_DEPTH {
        return Err("Maximum nesting depth exceeded.");
      }
    }
  }
  Ok(())
}

fn is_ident_byte(b: u8) -> bool {
  b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b >= 128
}

/// Inserts a zero-output `$__bv_rg__: __bv_guard();` call at the start of every `@mixin` and
/// `@function` body so infinite recursion fails cleanly with a Sass error instead of overflowing
/// the process stack.
fn instrument_callables(source: &str, is_sass: bool) -> (String, Vec<usize>) {
  if is_sass {
    instrument_sass(source)
  } else {
    (instrument_scss(source), Vec::new())
  }
}

fn instrument_scss(source: &str) -> String {
  let lower_has = source.as_bytes().windows(6).any(|w| {
    w.eq_ignore_ascii_case(b"@mixin") || w.eq_ignore_ascii_case(b"@funct")
  });
  if !lower_has {
    return source.to_string();
  }
  let bytes = source.as_bytes();
  let n = bytes.len();
  let mut out = String::with_capacity(n + 64);
  let mut i = 0usize;
  while i < n {
    let b = bytes[i];
    if b == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
      let start = i;
      i += 2;
      while i + 1 < n && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
        i += 1;
      }
      i = (i + 2).min(n);
      out.push_str(&source[start..i]);
      continue;
    }
    if b == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
      let start = i;
      i += 2;
      while i < n && bytes[i] != b'\n' {
        i += 1;
      }
      out.push_str(&source[start..i]);
      continue;
    }
    if b == b'"' || b == b'\'' {
      let start = i;
      let q = b;
      i += 1;
      while i < n {
        if bytes[i] == b'\\' {
          i = (i + 2).min(n);
          continue;
        }
        if bytes[i] == q {
          i += 1;
          break;
        }
        i += 1;
      }
      out.push_str(&source[start..i]);
      continue;
    }
    if b == b'@' {
      let kw_len = if i + 6 <= n
        && bytes[i..i + 6].eq_ignore_ascii_case(b"@mixin")
        && (i + 6 == n || !is_ident_byte(bytes[i + 6]))
      {
        Some(6)
      } else if i + 9 <= n
        && bytes[i..i + 9].eq_ignore_ascii_case(b"@function")
        && (i + 9 == n || !is_ident_byte(bytes[i + 9]))
      {
        Some(9)
      } else {
        None
      };
      if let Some(len) = kw_len {
        let start = i;
        i += len;
        let mut paren = 0usize;
        let mut found_brace = false;
        while i < n {
          let c = bytes[i];
          if c == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < n && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
              i += 1;
            }
            i = (i + 2).min(n);
            continue;
          }
          if c == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            i += 2;
            while i < n && bytes[i] != b'\n' {
              i += 1;
            }
            continue;
          }
          if c == b'"' || c == b'\'' {
            let q = c;
            i += 1;
            while i < n {
              if bytes[i] == b'\\' {
                i = (i + 2).min(n);
                continue;
              }
              if bytes[i] == q {
                i += 1;
                break;
              }
              i += 1;
            }
            continue;
          }
          if c == b'(' {
            paren += 1;
          } else if c == b')' {
            paren = paren.saturating_sub(1);
          } else if paren == 0 && c == b'{' {
            i += 1;
            found_brace = true;
            break;
          } else if paren == 0 && c == b';' {
            break;
          }
          i += 1;
        }
        out.push_str(&source[start..i]);
        if found_brace {
          out.push_str(" $bvrecursionguard: bvrecursionguard(); ");
        }
        continue;
      }
    }
    let ch = source[i..].chars().next().unwrap();
    out.push(ch);
    i += ch.len_utf8();
  }
  out
}

fn is_sass_callable_header(trimmed: &str) -> bool {
  let b = trimmed.as_bytes();
  if b.len() >= 2 && b[0] == b'=' && is_ident_byte(b[1]) {
    return true;
  }
  if b.len() >= 7
    && b[..6].eq_ignore_ascii_case(b"@mixin")
    && !is_ident_byte(b[6])
  {
    return true;
  }
  if b.len() >= 10
    && b[..9].eq_ignore_ascii_case(b"@function")
    && !is_ident_byte(b[9])
  {
    return true;
  }
  false
}

fn instrument_sass(source: &str) -> (String, Vec<usize>) {
  let lines: Vec<&str> = source.split('\n').collect();
  if !lines.iter().any(|l| is_sass_callable_header(l.trim_start_matches([' ', '\t']))) {
    return (source.to_string(), Vec::new());
  }
  let mut out = String::with_capacity(source.len() + 64);
  let mut inserted_lines = Vec::new();
  let mut out_line = 0usize;
  let mut pending_header_indent: Option<usize> = None;

  for (idx, line) in lines.iter().enumerate() {
    let stripped_cr = line.strip_suffix('\r').unwrap_or(line);
    let trimmed = stripped_cr.trim_start_matches([' ', '\t']);
    let indent = stripped_cr.len() - trimmed.len();

    if let Some(header_indent) = pending_header_indent {
      if !trimmed.is_empty() && !trimmed.starts_with("//") {
        if indent > header_indent {
          let ws = &stripped_cr[..indent];
          out_line += 1;
          inserted_lines.push(out_line);
          out.push_str(ws);
          out.push_str("$bvrecursionguard: bvrecursionguard()\n");
        }
        pending_header_indent = None;
      }
    }

    out_line += 1;
    out.push_str(line);
    if idx + 1 < lines.len() {
      out.push('\n');
    }

    if is_sass_callable_header(trimmed) {
      pending_header_indent = Some(indent);
    }
  }
  (out, inserted_lines)
}

fn parse_syntax(name: &str, syntax: Option<&str>) -> Result<InputSyntax, String> {
  match syntax {
    None => {
      let ext = Path::new(name).extension().and_then(|e| e.to_str());
      if ext.is_some_and(|e| e.eq_ignore_ascii_case("sass")) {
        Ok(InputSyntax::Sass)
      } else {
        Ok(InputSyntax::Scss)
      }
    }
    Some("scss") => Ok(InputSyntax::Scss),
    Some("sass") | Some("indented") => Ok(InputSyntax::Sass),
    Some("css") => Ok(InputSyntax::Css),
    Some(other) => Err(format!("options: unknown syntax '{other}'")),
  }
}

fn parse_style(style: Option<&str>) -> Result<OutputStyle, String> {
  match style {
    None | Some("expanded") => Ok(OutputStyle::Expanded),
    Some("compressed") => Ok(OutputStyle::Compressed),
    Some(other) => Err(format!("options: unknown style '{other}'")),
  }
}

fn compile(name: &str, source: &str, opts: Options) -> Result<Reply, String> {
  let syntax = parse_syntax(name, opts.syntax.as_deref())?;
  let style = parse_style(opts.style.as_deref())?;
  let is_sass = syntax == InputSyntax::Sass;

  if let Err(msg) = check_nesting_depth(source, is_sass) {
    let mut reply = Reply::new(Status::Refused);
    let loc = Loc { file: Some(name.to_string()), line: 1, column: 1 };
    reply.texts[part::DIAGNOSTICS] =
      diagnostics::to_json(&[Problem::new("error", "SASS", msg.to_string(), Some(loc))]);
    return Ok(reply);
  }

  let (instrumented, entry_inserted) = instrument_callables(source, is_sass);
  let load_paths: Vec<PathBuf> = opts.load_paths.iter().map(PathBuf::from).collect();
  let entry_path = PathBuf::from(name);
  let fs = TrackingFs::new(
    entry_path.clone(),
    instrumented.into_bytes(),
    entry_inserted,
    opts.aliases,
    load_paths.clone(),
  );
  let warnings: Arc<Mutex<Vec<Problem>>> = Arc::default();
  let logger = CollectingLogger { quiet: opts.quiet, warnings: Arc::clone(&warnings) };

  let compiled: SassResult<String> = std::thread::scope(|scope| {
    let builder = std::thread::Builder::new().name("bv-sass".to_string()).stack_size(WORKER_STACK_BYTES);
    let handle = builder
      .spawn_scoped(scope, || {
        let mut stack_marker = 0u8;
        let base = black_box(&mut stack_marker as *mut u8) as usize;
        SASS_GUARD.with(|c| c.set(Some(GuardState { stack_base: base, calls: 0 })));
        let grass_opts = GrassOptions::default()
          .fs(&fs)
          .logger(&logger)
          .style(style)
          .quiet(opts.quiet)
          .input_syntax(syntax)
          .load_paths(&load_paths)
          .add_custom_fn("bvrecursionguard", Builtin::new(bv_recursion_guard));
        let res = grass_compiler::from_path(&entry_path, &grass_opts);
        SASS_GUARD.with(|c| c.set(None));
        res
      })
      .map_err(|e| format!("failed to spawn sass worker thread: {e}"))?;
    match handle.join() {
      Ok(res) => Ok::<SassResult<String>, String>(res),
      Err(payload) => std::panic::resume_unwind(payload),
    }
  })?;

  match compiled {
    Ok(css) => {
      let mut reply = Reply::new(Status::Ok);
      reply.texts[part::CODE] = css.into_bytes();
      for dep in fs.take_deps() {
        reply.texts[part::FILES].extend_from_slice(dep.to_string_lossy().as_bytes());
        reply.texts[part::FILES].push(0);
      }
      if let Ok(list) = warnings.lock()
        && !list.is_empty()
      {
        reply.texts[part::DIAGNOSTICS] = diagnostics::to_json(&list);
      }
      Ok(reply)
    }
    Err(err) => {
      let fallback = err.to_string();
      let problem = match err.kind() {
        ErrorKind::ParseError { message, loc, .. } => {
          let file = loc.file.name().to_string();
          let raw_line = loc.begin.line + 1;
          let line = fs.adjust_line(&file, raw_line);
          let column = loc.begin.column + 1;
          Problem::new("error", "SASS", message, Some(Loc { file: Some(file), line, column }))
        }
        ErrorKind::IoError(io_err) => {
          let loc = Loc { file: Some(name.to_string()), line: 1, column: 1 };
          Problem::new("error", "SASS", io_err.to_string(), Some(loc))
        }
        ErrorKind::FromUtf8Error(msg) => {
          let loc = Loc { file: Some(name.to_string()), line: 1, column: 1 };
          Problem::new("error", "SASS", msg, Some(loc))
        }
        _ => {
          let loc = Loc { file: Some(name.to_string()), line: 1, column: 1 };
          Problem::new("error", "SASS", fallback, Some(loc))
        }
      };
      let mut reply = Reply::new(Status::Refused);
      reply.texts[part::DIAGNOSTICS] = diagnostics::to_json(&[problem]);
      Ok(reply)
    }
  }
}

/// Compiles one Sass/SCSS stylesheet to CSS.
///
/// On `Status::Ok`:
/// - `part::CODE` holds the compiled CSS.
/// - `part::FILES` holds NUL-separated dependency file paths resolved via `@use`/`@forward`/`@import`.
/// - `part::DIAGNOSTICS` holds any `@warn` diagnostics as JSON.
///
/// On `Status::Refused`:
/// - `part::DIAGNOSTICS` holds the structured Sass error (`file`, `line`, `column`, `message`).
///
/// # Safety
/// See the rules in `lib.rs`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_sass_compile(
  name: *const u8,
  name_len: usize,
  source: *const u8,
  source_len: usize,
  json: *const u8,
  json_len: usize,
) -> u64 {
  guard(|| {
    let (name, source, json) =
      unsafe { (text(name, name_len)?, text(source, source_len)?, text(json, json_len)?) };
    compile(name, source, options::parse(json)?)
  })
}
