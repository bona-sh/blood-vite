//! TypeScript and JSX to JavaScript: `transformSync` of `rolldown/utils`, which Vite's
//! `transformWithOxc` calls. The work is done by the same function, `enhanced_transform`.
//!
//! `TsconfigCache` and the order in which it is used follow rolldown v1.5.1
//! (crates/rolldown_binding/src/transform.rs and transform_cache.rs, MIT, VoidZero Inc.).

use std::{
  path::{Path, PathBuf},
  sync::{
    Arc, LazyLock,
    atomic::{AtomicU64, Ordering},
  },
};

use dashmap::{DashMap, Entry};
use oxc::span::SourceType;
use oxc_resolver::{
  ResolveOptions, Resolver, TsConfig, TsconfigDiscovery, TsconfigOptions, TsconfigReferences,
};
use rayon::prelude::*;
use rolldown_common::{
  BundlerTransformOptions, Either, EnhancedTransformOptions, TsconfigOption, enhanced_transform,
};
use rolldown_error::BuildDiagnostic;
use rolldown_sourcemap::{JSONSourceMap, SourceMap};

use crate::{
  bytes, diagnostics, guard, module,
  options::{self, Tsconfig},
  reply::{Reply, Status, part},
  text,
};

/// What to do with one module. The numbers are part of the ABI.
pub mod flag {
  /// Without it the source is taken as it is, and only read.
  pub const TRANSFORM: u32 = 1;
  /// Report the imports and exports of the result.
  pub const READ: u32 = 2;
  pub const SOURCEMAP: u32 = 4;
  /// Leave React Refresh out, whatever the options say.
  pub const NO_REFRESH: u32 = 8;
  pub const LANG_SHIFT: u32 = 8;
  pub const LANG_MASK: u32 = 0xf;
}

/// 0 goes by the extension of the name, as when Vite passes no `lang`.
pub fn source_type(name: &str, lang: u32) -> Result<SourceType, String> {
  Ok(match lang {
    0 => SourceType::from_path(name).unwrap_or_default(),
    1 => SourceType::unambiguous(),
    2 => SourceType::unambiguous().with_jsx(true),
    3 => SourceType::unambiguous().with_typescript(true),
    4 => SourceType::unambiguous().with_typescript(true).with_jsx(true),
    _ => return Err(format!("unknown lang {lang}")),
  })
}

struct TsconfigCache {
  resolver: Resolver,
  // One object per file, as rolldown keeps it.
  seen: DashMap<PathBuf, Arc<TsConfig>>,
}

impl TsconfigCache {
  fn new(file: Option<PathBuf>, yarn_pnp: bool) -> Self {
    let tsconfig = file.map_or(TsconfigDiscovery::AutoStrict, |config_file| {
      TsconfigDiscovery::Manual(TsconfigOptions {
        config_file,
        references: TsconfigReferences::Auto,
      })
    });
    Self {
      resolver: Resolver::new(ResolveOptions {
        tsconfig: Some(tsconfig),
        yarn_pnp,
        ..Default::default()
      }),
      seen: DashMap::new(),
    }
  }

  fn find(&self, file: &Path) -> Result<Option<Arc<TsConfig>>, oxc_resolver::ResolveError> {
    let Some(found) = self.resolver.find_tsconfig(file)? else { return Ok(None) };
    Ok(Some(match self.seen.entry(found.path.clone()) {
      Entry::Occupied(entry) => Arc::clone(entry.get()),
      Entry::Vacant(entry) => Arc::clone(entry.insert(found).value()),
    }))
  }
}

enum Config {
  Fixed(TsconfigOption),
  Find(TsconfigCache),
}

pub struct Transformer {
  options: BundlerTransformOptions,
  define: Option<Vec<(String, String)>>,
  inject: Option<Vec<(String, Either<String, Vec<String>>)>>,
  tsconfig: Config,
  cwd: PathBuf,
  yarn_pnp: bool,
}

static TRANSFORMERS: LazyLock<DashMap<u64, Arc<Transformer>>> = LazyLock::new(DashMap::new);
static NEXT: AtomicU64 = AtomicU64::new(1);

impl Transformer {
  fn new(json: &str) -> Result<Self, String> {
    let mut options: options::Transform = options::parse(json)?;
    let yarn_pnp = options.yarn_pnp;
    let cwd = match options.cwd.take() {
      Some(cwd) => cwd,
      None => std::env::current_dir().map_err(|e| format!("no current folder: {e}"))?,
    };
    Ok(Self {
      tsconfig: match options.tsconfig() {
        Tsconfig::Auto => Config::Find(TsconfigCache::new(None, yarn_pnp)),
        Tsconfig::File(file) => Config::Find(TsconfigCache::new(Some(file), yarn_pnp)),
        Tsconfig::Off => Config::Fixed(TsconfigOption::Disabled),
        Tsconfig::Raw(config) => Config::Fixed(TsconfigOption::Config(config)),
      },
      define: options.define(),
      inject: options.inject(),
      options: options.into_rolldown(),
      cwd,
      yarn_pnp,
    })
  }

  /// The source, or what it is transformed to, in `reply`.
  fn module(&self, name: &str, source: &str, flags: u32, input_map: &str) -> Result<Reply, String> {
    let lang = flags >> flag::LANG_SHIFT & flag::LANG_MASK;
    let source_type = source_type(name, lang)?;
    if flags & flag::TRANSFORM == 0 {
      return Ok(module::read(name, source, source_type, &self.cwd));
    }

    let mut options = self.options.clone();
    if flags & flag::NO_REFRESH != 0
      && let Some(Either::Right(jsx)) = &mut options.jsx
    {
      jsx.refresh = None;
    }
    let tsconfig = match &self.tsconfig {
      Config::Fixed(option) => option.clone(),
      Config::Find(cache) => match cache.find(Path::new(name)) {
        Ok(Some(config)) => TsconfigOption::Config(config),
        Ok(None) => TsconfigOption::Disabled,
        Err(error) => {
          let mut reply = Reply::new(Status::Refused);
          reply.texts[part::DIAGNOSTICS] = diagnostics::rolldown_to_json(
            [&BuildDiagnostic::tsconfig_error(error)],
            &self.cwd,
          );
          return Ok(reply);
        }
      },
    };
    let input_map = if input_map.is_empty() {
      None
    } else {
      let json: JSONSourceMap =
        serde_json::from_str(input_map).map_err(|e| format!("input map: {e}"))?;
      Some(SourceMap::from_json(json).map_err(|e| format!("input map: {e}"))?)
    };
    let result = enhanced_transform(
      name,
      source,
      EnhancedTransformOptions::from_transform_options(
        options,
        Some(self.cwd.to_string_lossy().into_owned()),
        Some(source_type),
        Some(tsconfig),
        flags & flag::SOURCEMAP != 0,
        input_map,
        self.define.clone(),
        self.inject.clone(),
      ),
      self.yarn_pnp,
    );

    let problems =
      diagnostics::rolldown_to_json(result.errors.iter().chain(&result.warnings), &self.cwd);
    let mut reply = if !result.errors.is_empty() {
      Reply::new(Status::Refused)
    } else if flags & flag::READ != 0 {
      // The offsets have to fit the text the browser gets, so it is parsed as JavaScript.
      module::read(name, &result.code, SourceType::unambiguous(), &self.cwd)
    } else {
      Reply::new(Status::Ok)
    };
    if !problems.is_empty() {
      reply.texts[part::DIAGNOSTICS] = problems;
    }
    for file in &result.tsconfig_file_paths {
      reply.texts[part::FILES].extend_from_slice(file.to_string_lossy().as_bytes());
      reply.texts[part::FILES].push(0);
    }
    if let Some(map) = result.map {
      reply.texts[part::MAP] = map.to_json_string().into_bytes();
    }
    reply.texts[part::CODE] = result.code.into_bytes();
    Ok(reply)
  }
}

fn transformer(id: u64) -> Result<Arc<Transformer>, String> {
  TRANSFORMERS
    .get(&id)
    .map(|t| Arc::clone(t.value()))
    .ok_or_else(|| format!("no transformer has the id {id}"))
}

/// Makes a transformer from options in JSON (see `options.rs`) and writes its id to `id`. The
/// reply says what is wrong with the options.
///
/// # Safety
/// See the rules in `lib.rs`. `id` must point to a `u64`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_transformer_new(json: *const u8, len: usize, id: *mut u64) -> u64 {
  guard(|| {
    let made = Transformer::new(unsafe { text(json, len) }?)?;
    let next = NEXT.fetch_add(1, Ordering::Relaxed);
    TRANSFORMERS.insert(next, Arc::new(made));
    unsafe { *id = next };
    Ok(Reply::new(Status::Ok))
  })
}

/// Forgets the tsconfig files that were read. To be called when one of them changed.
#[unsafe(no_mangle)]
pub extern "C" fn bv_transformer_clear(id: u64) {
  if let Ok(transformer) = transformer(id)
    && let Config::Find(cache) = &transformer.tsconfig
  {
    cache.resolver.clear_cache();
    cache.seen.clear();
  }
}

/// Frees a transformer. Calls that are running with it finish normally.
#[unsafe(no_mangle)]
pub extern "C" fn bv_transformer_free(id: u64) {
  TRANSFORMERS.remove(&id);
}

/// Transforms and/or reads one module: see `flag`. `input_map` is the JSON of the map that made
/// `source`, or empty.
///
/// # Safety
/// See the rules in `lib.rs`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_module(
  id: u64,
  name: *const u8,
  name_len: usize,
  source: *const u8,
  source_len: usize,
  input_map: *const u8,
  input_map_len: usize,
  flags: u32,
) -> u64 {
  guard(|| {
    let (name, source, input_map) = unsafe {
      (text(name, name_len)?, text(source, source_len)?, text(input_map, input_map_len)?)
    };
    transformer(id)?.module(name, source, flags, input_map)
  })
}

/// Threads for [`bv_modules`], with the stack Vite's own transforms get: Node's main thread has
/// 8 MB, rayon's own threads would have 2.
static POOL: LazyLock<rayon::ThreadPool> = LazyLock::new(|| {
  rayon::ThreadPoolBuilder::new()
    .thread_name(|i| format!("bv-module-{i}"))
    .stack_size(8 << 20)
    .build()
    .expect("threads for transforms")
});

/// [`bv_module`] for many modules at once, on all cores. `data` holds all names and sources.
/// `spans` has 5 numbers per module: where its name starts in `data` and its length, the same for
/// its source, and its flags. `replies` gets one reply per module, each to be freed. Returns how
/// many it wrote: the number of modules, or 0 when `spans` and `replies` do not fit each other.
///
/// # Safety
/// See the rules in `lib.rs`. `replies` must have room for `cap` numbers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_modules(
  id: u64,
  data: *const u8,
  data_len: usize,
  spans: *const u64,
  spans_len: usize,
  replies: *mut u64,
  cap: usize,
) -> u64 {
  if spans_len % 5 != 0 || spans_len / 5 != cap || cap == 0 {
    return 0;
  }
  let data = unsafe { bytes(data, data_len) };
  let spans = unsafe { std::slice::from_raw_parts(spans, spans_len) };
  let replies = unsafe { std::slice::from_raw_parts_mut(replies, cap) };
  let one = |span: &[u64]| {
    guard(|| {
      let part = |from: u64, len: u64| {
        let from = usize::try_from(from).ok()?;
        data.get(from..from.checked_add(usize::try_from(len).ok()?)?)
      };
      let (Some(name), Some(source)) = (part(span[0], span[1]), part(span[2], span[3])) else {
        return Err("a span is outside the data".to_string());
      };
      let utf8 = |b| std::str::from_utf8(b).map_err(|e| format!("not UTF-8: {e}"));
      transformer(id)?.module(utf8(name)?, utf8(source)?, span[4] as u32, "")
    })
  };
  POOL.install(|| {
    replies.par_iter_mut().zip(spans.par_chunks_exact(5)).for_each(|(reply, span)| *reply = one(span));
  });
  cap as u64
}
