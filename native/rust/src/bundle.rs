//! Bundling with rolldown, as Vite's optimizer does to pre-bundle dependencies. What Vite decides
//! in a JavaScript plugin is decided in Blood: it gets the same hooks, as a function to call.

use std::borrow::Cow;

use rolldown::{BundlerBuilder, BundlerOptions};
use rolldown_common::{ImportKind, ModuleType, Output, ResolvedExternal};
use rolldown_error::BuildDiagnostic;
use rolldown_plugin::{
  HookLoadArgs, HookLoadOutput, HookLoadReturn, HookResolveIdArgs,
  HookResolveIdOutput, HookResolveIdReturn, HookTransformArgs, HookTransformOutput,
  HookTransformOutputMap, HookTransformReturn, HookUsage, Plugin, PluginContext, Pluginable,
  SharedLoadPluginContext, SharedTransformPluginContext,
};
use rolldown_sourcemap::{JSONSourceMap, SourceMap};
use serde::Serialize;

use crate::{
  diagnostics, guard, options,
  reply::{Reply, Status, part},
  text,
};

/// A function of the caller. It gets `user`, what it is asked (see `hook`), two texts, flags, and
/// an answer to fill with `bv_answer`. It returns 0 for no answer, 1 for an answer, 2 for an
/// error, whose message is the text of the answer.
///
/// It is called from threads the caller did not make, from several at once.
pub type Hook =
  unsafe extern "C" fn(u64, u32, *const u8, usize, *const u8, usize, u32, u64) -> u32;

pub mod hook {
  use super::Hook;

  // What is asked. The numbers are part of the ABI.
  /// `package.json` `imports`: an id, and the importer. Flags: 1 `require`, 2 scanning.
  pub const SUBPATH: u32 = 0;
  /// `resolveId`: an id, and the importer. Flags as in `bv_resolve`.
  pub const RESOLVE: u32 = 1;
  /// `load`: an id, and nothing.
  pub const LOAD: u32 = 2;
  /// `transform`: an id, and the code.
  pub const TRANSFORM: u32 = 3;

  // The texts of an answer.
  /// The id or the code, or the message of an error.
  pub const TEXT: usize = 0;
  /// JSON. Of a transform: without it, the code is said to have no map.
  pub const MAP: usize = 1;
  /// `js`, `jsx`, `ts`, `tsx`, `json`, `css`... Of a load or a transform.
  pub const MODULE_TYPE: usize = 2;
  /// The path of a package.json. Of a resolve.
  pub const PACKAGE_JSON: usize = 3;
  /// Of a resolve: `external`, `absolute` or `relative` for an import that stays.
  pub const EXTERNAL: usize = 4;
  pub const TEXTS: usize = 5;

  #[derive(Default)]
  pub struct Answer([Option<String>; TEXTS]);

  impl Answer {
    pub fn take(&mut self, text: usize) -> String {
      self.0[text].take().unwrap_or_default()
    }

    pub fn some(&mut self, text: usize) -> Option<String> {
      self.0[text].take()
    }
  }

  pub fn call(
    hook: Hook,
    user: u64,
    asked: u32,
    a: &str,
    b: &str,
    flags: u32,
  ) -> Result<Option<Answer>, String> {
    let mut answer = Answer::default();
    let to = &raw mut answer as u64;
    // SAFETY: the caller promised a function of this type that works from any thread, and the
    // answer lives until it returns.
    match unsafe { hook(user, asked, a.as_ptr(), a.len(), b.as_ptr(), b.len(), flags, to) } {
      0 => Ok(None),
      1 => Ok(Some(answer)),
      _ => Err(answer.take(TEXT)),
    }
  }

  /// Sets a text of an answer. Returns whether it could: not for an unknown number, or for text
  /// that is not UTF-8.
  ///
  /// # Safety
  /// `answer` must be the one the running hook was given. See also the rules in `lib.rs`.
  #[unsafe(no_mangle)]
  pub unsafe extern "C" fn bv_answer(answer: u64, text: u32, ptr: *const u8, len: usize) -> bool {
    let (Some(answer), Ok(value)) =
      (unsafe { (answer as *mut Answer).as_mut() }, unsafe { crate::text(ptr, len) })
    else {
      return false;
    };
    let Some(slot) = answer.0.get_mut(text as usize) else { return false };
    *slot = Some(value.to_string());
    true
  }
}

#[derive(Debug)]
struct Hooks {
  hook: Hook,
  user: u64,
}

impl Hooks {
  fn ask(&self, asked: u32, a: &str, b: &str, flags: u32) -> anyhow::Result<Option<hook::Answer>> {
    hook::call(self.hook, self.user, asked, a, b, flags).map_err(anyhow::Error::msg)
  }
}

fn map(json: Option<String>) -> anyhow::Result<Option<SourceMap>> {
  let Some(json) = json.filter(|j| !j.is_empty()) else { return Ok(None) };
  let json: JSONSourceMap = serde_json::from_str(&json)?;
  Ok(Some(SourceMap::from_json(json)?))
}

fn module_type(name: Option<String>) -> anyhow::Result<Option<ModuleType>> {
  name.filter(|n| !n.is_empty()).map(|n| Ok(ModuleType::from_known_str(&n)?)).transpose()
}

impl Plugin for Hooks {
  fn name(&self) -> Cow<'static, str> {
    Cow::Borrowed("blood")
  }

  fn register_hook_usage(&self) -> HookUsage {
    HookUsage::ResolveId | HookUsage::Load | HookUsage::Transform
  }

  async fn resolve_id(
    &self,
    _: &PluginContext,
    args: &HookResolveIdArgs<'_>,
  ) -> HookResolveIdReturn {
    let kind = match args.kind {
      ImportKind::Import => 0,
      ImportKind::DynamicImport => 1,
      ImportKind::Require => 2,
      ImportKind::AtImport => 3,
      ImportKind::UrlImport => 4,
      ImportKind::NewUrl => 5,
      ImportKind::HotAccept => 6,
    };
    let flags = kind | u32::from(args.is_entry) << 4;
    let importer = args.importer.unwrap_or_default();
    let Some(mut answer) = self.ask(hook::RESOLVE, args.specifier, importer, flags)? else {
      return Ok(None);
    };
    let external = match answer.take(hook::EXTERNAL).as_str() {
      "" => None,
      "external" => Some(ResolvedExternal::Bool(true)),
      "absolute" => Some(ResolvedExternal::Absolute),
      "relative" => Some(ResolvedExternal::Relative),
      other => return Err(anyhow::anyhow!("unknown kind of external {other:?}")),
    };
    Ok(Some(HookResolveIdOutput {
      id: answer.take(hook::TEXT).into(),
      external,
      package_json_path: answer.some(hook::PACKAGE_JSON),
      ..Default::default()
    }))
  }

  async fn load(&self, _: SharedLoadPluginContext, args: &HookLoadArgs<'_>) -> HookLoadReturn {
    let Some(mut answer) = self.ask(hook::LOAD, args.id, "", 0)? else { return Ok(None) };
    Ok(Some(HookLoadOutput {
      code: answer.take(hook::TEXT).into(),
      map: map(answer.some(hook::MAP))?,
      module_type: module_type(answer.some(hook::MODULE_TYPE))?,
      ..Default::default()
    }))
  }

  async fn transform(
    &self,
    _: SharedTransformPluginContext,
    args: &HookTransformArgs<'_>,
  ) -> HookTransformReturn {
    let Some(mut answer) = self.ask(hook::TRANSFORM, args.id, args.code, 0)? else {
      return Ok(None);
    };
    Ok(Some(HookTransformOutput {
      code: answer.some(hook::TEXT),
      map: map(answer.some(hook::MAP))?
        .map_or(HookTransformOutputMap::Null, |m| HookTransformOutputMap::Sourcemap(Box::new(m))),
      module_type: module_type(answer.some(hook::MODULE_TYPE))?,
      ..Default::default()
    }))
  }
}

/// A file of a bundle, with rolldown's names. `code` and `map` only when nothing is written.
#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
enum File<'a> {
  #[serde(rename_all = "camelCase")]
  Chunk {
    file_name: &'a str,
    name: &'a str,
    is_entry: bool,
    is_dynamic_entry: bool,
    facade_module_id: Option<&'a str>,
    module_ids: Vec<&'a str>,
    exports: Vec<&'a str>,
    imports: Vec<&'a str>,
    dynamic_imports: Vec<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    map: Option<String>,
  },
  #[serde(rename_all = "camelCase")]
  Asset {
    file_name: &'a str,
    names: &'a [String],
    original_file_names: &'a [String],
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<Cow<'a, str>>,
  },
}

fn file(output: &Output, with_code: bool) -> File<'_> {
  match output {
    Output::Chunk(c) => File::Chunk {
      file_name: &c.filename,
      name: &c.name,
      is_entry: c.is_entry,
      is_dynamic_entry: c.is_dynamic_entry,
      facade_module_id: c.facade_module_id.as_ref().map(|id| id.as_str()),
      module_ids: c.module_ids.iter().map(|id| id.as_str()).collect(),
      exports: c.exports.iter().map(|e| e.as_str()).collect(),
      imports: c.imports.iter().map(|i| i.as_str()).collect(),
      dynamic_imports: c.dynamic_imports.iter().map(|i| i.as_str()).collect(),
      code: with_code.then_some(c.code.as_str()),
      map: c.map.as_ref().filter(|_| with_code).map(|m| m.to_json_string()),
    },
    Output::Asset(a) => File::Asset {
      file_name: &a.filename,
      names: &a.names,
      original_file_names: &a.original_file_names,
      source: with_code.then(|| String::from_utf8_lossy(a.source.as_bytes())),
    },
  }
}

fn bundle(json: &str, write: bool, hooks: Option<Hooks>) -> Result<Reply, String> {
  let mut json: serde_json::Value =
    serde_json::from_str(json).map_err(|e| format!("options: {e}"))?;
  // rolldown reads these names in its own tests, and knows only part of `transform`.
  let transform = json.as_object_mut().and_then(|o| o.remove("transform"));
  let mut bundler: BundlerOptions =
    serde_json::from_value(json).map_err(|e| format!("options: {e}"))?;
  if let Some(transform) = transform {
    let mut transform: options::Transform =
      serde_json::from_value(transform).map_err(|e| format!("options: transform: {e}"))?;
    if transform.tsconfig.is_some() || transform.inject.is_some() || transform.cwd.is_some() {
      return Err("options: tsconfig, inject and cwd do not go in transform".to_string());
    }
    if let Some(define) = transform.define() {
      bundler.define.get_or_insert_default().extend(define);
    }
    bundler.transform = Some(transform.into_rolldown());
  }
  let cwd = match &bundler.cwd {
    Some(cwd) => cwd.clone(),
    None => return Err("options: cwd is missing".to_string()),
  };

  let plugins = hooks.into_iter().map(Pluginable::new_shared).collect();
  // Made for this bundle and stopped after it: a dev server bundles a few times and then not for
  // hours. The threads have the same stack as the ones transforms run on, for the hooks.
  let runtime = tokio::runtime::Builder::new_multi_thread()
    .max_blocking_threads(4)
    .thread_name("bv-bundle")
    .thread_stack_size(8 << 20)
    .enable_all()
    .build()
    .map_err(|e| format!("threads for the bundle: {e}"))?;
  let result = runtime.block_on(async {
    let mut bundler = BundlerBuilder::default().with_options(bundler).with_plugins(plugins).build()?;
    let output = if write { bundler.write().await } else { bundler.generate().await };
    let closed = bundler.close().await;
    output.and_then(|output| closed.map(|()| output))
  });

  Ok(match result {
    Ok(output) => {
      let mut reply = Reply::new(Status::Ok);
      let files: Vec<_> = output.assets.iter().map(|o| file(o, !write)).collect();
      reply.texts[part::JSON] = serde_json::to_vec(&files).map_err(|e| e.to_string())?;
      reply.texts[part::DIAGNOSTICS] = diagnostics::rolldown_to_json(&output.warnings, &cwd);
      reply
    }
    Err(errors) => {
      let mut reply = Reply::new(Status::Refused);
      let errors: Vec<&BuildDiagnostic> = errors.iter().collect();
      reply.texts[part::DIAGNOSTICS] = diagnostics::rolldown_to_json(errors, &cwd);
      reply
    }
  })
}

/// Bundles, and returns when it is done. The options are rolldown's own, in JSON: input and
/// output options together, as its Rust API has them, and `transform` as in `options.rs`. `cwd`
/// must be given. JSON in the reply lists the files. They are written when `write` is not 0, and
/// have their code in the reply when it is.
///
/// # Safety
/// See the rules in `lib.rs`, and `Hook` for `hook`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_bundle(
  json: *const u8,
  len: usize,
  hook: Option<Hook>,
  user: u64,
  write: u32,
) -> u64 {
  guard(|| {
    let json = unsafe { text(json, len) }?;
    bundle(json, write != 0, hook.map(|hook| Hooks { hook, user }))
  })
}
