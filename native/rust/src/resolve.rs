//! Resolving, by the plugin Vite 8 resolves with: `viteResolvePlugin` of `rolldown/experimental`,
//! which is this same crate. It wraps oxc_resolver with Vite's rules.
//!
//! What Vite does around it stays in Blood: aliases, the optimizer (Vite's `finalize*`
//! callbacks), and `package.json` `imports`, for which it can call back.

use std::{
  path::Path,
  sync::{
    Arc, LazyLock, Mutex,
    atomic::{AtomicU64, Ordering},
  },
};

use arcstr::ArcStr;
use dashmap::DashMap;
use rolldown_common::{
  ImportAttributes, ImportKind, ModuleIdx, ResolvedExternal, WatcherChangeKind,
  side_effects::HookSideEffects, split_module_id,
};
use rolldown_plugin::{
  CustomField, HookLoadArgs, HookResolveIdArgs, LoadPluginContext, Plugin, PluginContext,
};
use rolldown_plugin_vite_resolve::{
  ResolveIdOptionsScan, ResolveOptionsExternal, ResolveOptionsNoExternal, ViteResolveOptions,
  ViteResolvePlugin, ViteResolveResolveOptions,
};
use rolldown_utils::{js_regex::HybridRegex, pattern_filter::StringOrRegex};
use serde::Deserialize;

use crate::{
  bundle::{Hook, hook},
  diagnostics::{self, Problem},
  guard,
  options::{self, OneOf},
  reply::{Reply, Status, part, words},
  text,
};

/// The options of `viteResolvePlugin`, with its names. A regular expression is
/// `{ "source": "", "flags": "" }`.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct Options {
  resolve_options: ResolveOptions,
  tsconfig: Option<String>,
  environment_consumer: String,
  environment_name: String,
  convert_external_require: bool,
  builtins: Vec<OneOf<String, Regex>>,
  external: Option<OneOf<bool, Vec<String>>>,
  no_external: Option<OneOf<bool, Vec<OneOf<String, Regex>>>>,
  dedupe: Vec<String>,
  disable_cache: bool,
  legacy_inconsistent_cjs_interop: bool,
  yarn_pnp: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct ResolveOptions {
  is_build: bool,
  is_bundled: bool,
  is_production: bool,
  as_src: bool,
  prefer_relative: bool,
  is_require: Option<bool>,
  root: String,
  scan: bool,
  main_fields: Vec<String>,
  conditions: Vec<String>,
  external_conditions: Vec<String>,
  extensions: Vec<String>,
  try_index: bool,
  try_prefix: Option<String>,
  preserve_symlinks: bool,
  tsconfig_paths: bool,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Regex {
  source: String,
  #[serde(default)]
  flags: String,
}

fn patterns(from: Vec<OneOf<String, Regex>>) -> Result<Vec<StringOrRegex>, String> {
  let one = |p| match p {
    OneOf::A(s) => Ok(StringOrRegex::String(s)),
    OneOf::B(Regex { source, flags }) => HybridRegex::with_flags(&source, &flags)
      .map(StringOrRegex::Regex)
      .map_err(|e| format!("options: /{source}/{flags}: {e}")),
  };
  from.into_iter().map(one).collect()
}

struct Resolver {
  plugin: ViteResolvePlugin,
  context: PluginContext,
}

thread_local! {
  /// What the plugin warned about in the call that runs on this thread.
  static WARNINGS: Mutex<Vec<String>> = const { Mutex::new(Vec::new()) };
}

static RESOLVERS: LazyLock<DashMap<u64, Arc<Resolver>>> = LazyLock::new(DashMap::new);
static NEXT: AtomicU64 = AtomicU64::new(1);

impl Resolver {
  fn new(json: &str, imports: Option<Hook>, user: u64) -> Result<Self, String> {
    let o: Options = options::parse(json)?;
    let r = o.resolve_options;
    if !Path::new(&r.root).is_absolute() {
      return Err("options: resolveOptions.root must be an absolute path".to_string());
    }
    let plugin = ViteResolvePlugin::new(ViteResolveOptions {
      resolve_options: ViteResolveResolveOptions {
        is_build: r.is_build,
        is_bundled: r.is_bundled,
        is_production: r.is_production,
        as_src: r.as_src,
        prefer_relative: r.prefer_relative,
        is_require: r.is_require,
        root: r.root,
        scan: r.scan,
        main_fields: r.main_fields,
        conditions: r.conditions,
        external_conditions: r.external_conditions,
        extensions: r.extensions,
        try_index: r.try_index,
        try_prefix: r.try_prefix,
        preserve_symlinks: r.preserve_symlinks,
        tsconfig_paths: r.tsconfig_paths,
      },
      tsconfig: o.tsconfig,
      environment_consumer: o.environment_consumer,
      environment_name: o.environment_name,
      convert_external_require: o.convert_external_require,
      builtins: patterns(o.builtins)?,
      external: match o.external {
        Some(OneOf::A(true)) => ResolveOptionsExternal::True,
        Some(OneOf::B(ids)) => ResolveOptionsExternal::Vec(ids),
        None | Some(OneOf::A(false)) => ResolveOptionsExternal::Vec(Vec::new()),
      },
      no_external: match o.no_external {
        Some(OneOf::A(true)) => ResolveOptionsNoExternal::new_true(),
        Some(OneOf::B(list)) => ResolveOptionsNoExternal::new_vec(patterns(list)?),
        None | Some(OneOf::A(false)) => ResolveOptionsNoExternal::new_vec(Vec::new()),
      },
      dedupe: o.dedupe,
      disable_cache: o.disable_cache,
      legacy_inconsistent_cjs_interop: o.legacy_inconsistent_cjs_interop,
      finalize_bare_specifier: None,
      finalize_other_specifiers: None,
      resolve_subpath_imports: Arc::new(move |id, importer, is_require, scan| {
        let answer = imports.map_or(Ok(None), |imports| {
          let flags = u32::from(is_require) | u32::from(scan) << 1;
          hook::call(imports, user, hook::SUBPATH, id, importer.unwrap_or_default(), flags)
        });
        let answer = answer.map(|a| a.map(|mut a| a.take(hook::TEXT)));
        Box::pin(std::future::ready(answer.map_err(anyhow::Error::msg)))
      }),
      on_warn: Some(Arc::new(|message| {
        WARNINGS.with(|w| w.lock().map(|mut w| w.push(message)).ok());
        Box::pin(std::future::ready(Ok(())))
      })),
      on_debug: None,
      yarn_pnp: o.yarn_pnp,
    });
    Ok(Self { plugin, context: PluginContext::new_napi_context() })
  }

  fn resolve(&self, id: &str, importer: Option<&str>, flags: u32) -> Result<Reply, String> {
    let kind = match flags & flag::KIND {
      0 => ImportKind::Import,
      1 => ImportKind::DynamicImport,
      2 => ImportKind::Require,
      3 => ImportKind::AtImport,
      4 => ImportKind::UrlImport,
      5 => ImportKind::NewUrl,
      6 => ImportKind::HotAccept,
      other => return Err(format!("unknown kind of import {other}")),
    };
    let mut custom = CustomField::new();
    if flags & flag::SCAN != 0 {
      custom.insert(ResolveIdOptionsScan, true);
    }
    let parts = importer.map(split_module_id);
    let attributes = ImportAttributes::default();
    WARNINGS.with(|w| w.lock().map(|mut w| w.clear()).ok());
    // Nothing in the plugin waits: without the callbacks of Vite's optimizer it is plain code.
    let found = futures::executor::block_on(self.plugin.resolve_id(&self.context, &HookResolveIdArgs {
      specifier: id,
      importer,
      is_entry: flags & flag::ENTRY != 0,
      kind,
      custom: Arc::new(custom),
      attributes: &attributes,
      importer_raw_id: parts.as_ref().map(|p| p.raw_id),
      importer_attributes: parts.as_ref().map_or(&attributes, |p| &p.attributes),
      importer_source_phase: parts.as_ref().is_some_and(|p| p.source_phase),
    }));
    let mut problems: Vec<Problem> = WARNINGS
      .with(|w| w.lock().map(|mut w| std::mem::take(&mut *w)).unwrap_or_default())
      .into_iter()
      .map(|message| Problem::new("warning", "RESOLVE_WARNING", message, None))
      .collect();
    let mut reply = match found {
      Err(error) => {
        problems.insert(0, Problem::new("error", "RESOLVE_ERROR", format!("{error:#}"), None));
        Reply::new(Status::Refused)
      }
      Ok(None) => Reply::new(Status::NotFound),
      Ok(Some(found)) => {
        let mut reply = Reply::new(Status::Ok);
        reply.words[words::FACTS] = vec![
          match found.external {
            None | Some(ResolvedExternal::Bool(false)) => 0,
            Some(ResolvedExternal::Bool(true)) => 1,
            Some(ResolvedExternal::Absolute) => 2,
            Some(ResolvedExternal::Relative) => 3,
          },
          match found.side_effects {
            None => 0,
            Some(HookSideEffects::True) => 1,
            Some(HookSideEffects::False) => 2,
            Some(HookSideEffects::NoTreeshake) => 3,
          },
        ];
        reply.texts[part::CODE] = found.id.as_bytes().to_vec();
        reply.texts[part::FILES] = found.package_json_path.unwrap_or_default().into_bytes();
        reply
      }
    };
    reply.texts[part::DIAGNOSTICS] = diagnostics::to_json(&problems);
    Ok(reply)
  }

  fn load(&self, id: &str) -> Result<Reply, String> {
    let context = LoadPluginContext::new(self.context.clone(), ModuleIdx::new(0));
    let parts = split_module_id(id);
    let args = HookLoadArgs {
      id,
      raw_id: parts.raw_id,
      attributes: &parts.attributes,
      source_phase: parts.source_phase,
      module_idx: ModuleIdx::new(0),
    };
    let found = futures::executor::block_on(self.plugin.load(Arc::new(context), &args));
    Ok(match found.map_err(|e| format!("{e:#}"))? {
      None => Reply::new(Status::NotFound),
      Some(found) => {
        let mut reply = Reply::new(Status::Ok);
        reply.texts[part::CODE] = ArcStr::as_bytes(&found.code).to_vec();
        reply
      }
    })
  }
}

/// How something is imported. The numbers are part of the ABI.
mod flag {
  /// 0 `import`, 1 `import()`, 2 `require()`, 3 `@import`, 4 `url()`, 5 `new URL()`,
  /// 6 `hot.accept()`.
  pub const KIND: u32 = 0xf;
  pub const ENTRY: u32 = 16;
  /// While looking for dependencies.
  pub const SCAN: u32 = 32;
}

fn resolver(id: u64) -> Result<Arc<Resolver>, String> {
  RESOLVERS
    .get(&id)
    .map(|r| Arc::clone(r.value()))
    .ok_or_else(|| format!("no resolver has the id {id}"))
}

/// Makes a resolver from options in JSON and writes its id to `id`. `imports` is called for an id
/// that starts with `#` (see `hook`), with `user`. Without it, or when it has no answer,
/// oxc_resolver reads the `imports` of the package.json itself.
///
/// # Safety
/// See the rules in `lib.rs`. `id` must point to a `u64`, and `imports` to a function that can be
/// called from any thread for as long as the resolver exists.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_resolver_new(
  json: *const u8,
  len: usize,
  imports: Option<Hook>,
  user: u64,
  id: *mut u64,
) -> u64 {
  guard(|| {
    let made = Resolver::new(unsafe { text(json, len) }?, imports, user)?;
    let next = NEXT.fetch_add(1, Ordering::Relaxed);
    RESOLVERS.insert(next, Arc::new(made));
    unsafe { *id = next };
    Ok(Reply::new(Status::Ok))
  })
}

/// Resolves `id` as imported from the file `importer` (empty for none). In the reply CODE is the
/// resolved id and FILES the package.json of its package. FACTS are: external (0 no, 1 yes,
/// 2 absolute, 3 relative) and side effects (0 not said, 1 yes, 2 no, 3 do not tree-shake).
///
/// # Safety
/// See the rules in `lib.rs`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_resolve(
  resolver_id: u64,
  id: *const u8,
  id_len: usize,
  importer: *const u8,
  importer_len: usize,
  flags: u32,
) -> u64 {
  guard(|| {
    let (id, importer) = unsafe { (text(id, id_len)?, text(importer, importer_len)?) };
    resolver(resolver_id)?.resolve(id, (!importer.is_empty()).then_some(importer), flags)
  })
}

/// The code of a module the resolver made up: a Node built-in in the browser, or a missing
/// optional peer dependency. `NotFound` for any other id.
///
/// # Safety
/// See the rules in `lib.rs`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_resolver_load(resolver_id: u64, id: *const u8, id_len: usize) -> u64 {
  guard(|| resolver(resolver_id)?.load(unsafe { text(id, id_len) }?))
}

/// Forgets what was read from disk. To be called when files were added, removed, or a
/// package.json or tsconfig changed.
#[unsafe(no_mangle)]
pub extern "C" fn bv_resolver_clear(resolver_id: u64) {
  if let Ok(resolver) = resolver(resolver_id) {
    let changed = resolver.plugin.watch_change(&resolver.context, "", WatcherChangeKind::Update);
    let _ = futures::executor::block_on(changed);
  }
}

/// Frees a resolver. Calls that are running with it finish normally.
#[unsafe(no_mangle)]
pub extern "C" fn bv_resolver_free(resolver_id: u64) {
  RESOLVERS.remove(&resolver_id);
}
