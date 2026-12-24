//! lightningcss, for a project with `css.transformer: 'lightningcss'`: the options and results of
//! `transform` and `transformStyleAttribute` of its npm package.

use std::sync::{Arc, RwLock};

use lightningcss::{
  css_modules::{self, Pattern},
  dependencies::DependencyOptions,
  error::{Error, ErrorLocation, ParserError},
  printer::PrinterOptions,
  stylesheet::{MinifyOptions, ParserFlags, ParserOptions, StyleAttribute, StyleSheet},
  targets::{Browsers, Features, Targets},
};
use parcel_sourcemap::SourceMap;
use serde::Deserialize;

use crate::{
  diagnostics::{self, Loc, Problem},
  guard,
  options::{self, OneOf},
  reply::{Reply, Status, part},
  text,
};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct Options {
  /// For the hashes of CSS modules and the paths in the map.
  project_root: Option<String>,
  minify: bool,
  source_map: bool,
  css_modules: Option<OneOf<bool, Modules>>,
  analyze_dependencies: Option<OneOf<bool, Dependencies>>,
  error_recovery: bool,
  /// Browser versions as `major << 16 | minor << 8 | patch`.
  targets: Option<BrowserVersions>,
  include: u32,
  exclude: u32,
  drafts: Drafts,
  non_standard: NonStandard,
  /// The text is the value of a `style` attribute.
  style_attribute: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct Modules {
  pattern: Option<String>,
  dashed_idents: Option<bool>,
  animation: Option<bool>,
  container: Option<bool>,
  grid: Option<bool>,
  custom_idents: Option<bool>,
  pure: Option<bool>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct Dependencies {
  preserve_imports: bool,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields, default)]
struct BrowserVersions {
  android: Option<u32>,
  chrome: Option<u32>,
  edge: Option<u32>,
  firefox: Option<u32>,
  ie: Option<u32>,
  ios_saf: Option<u32>,
  opera: Option<u32>,
  safari: Option<u32>,
  samsung: Option<u32>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct Drafts {
  custom_media: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
struct NonStandard {
  deep_selector_combinator: bool,
}

fn problem<T: std::fmt::Display>(severity: &'static str, error: &Error<T>) -> Problem {
  let place = error.loc.as_ref();
  let loc = place.map(|ErrorLocation { filename, line, column }| Loc {
    file: Some(filename.clone()),
    line: *line as usize + 1,
    column: *column as usize,
  });
  Problem::new(severity, "CSS", error.kind.to_string(), loc)
}

fn refused<T: std::fmt::Display>(error: &Error<T>) -> Reply {
  let mut reply = Reply::new(Status::Refused);
  reply.texts[part::DIAGNOSTICS] = diagnostics::to_json(&[problem("error", error)]);
  reply
}

fn transform(name: &str, source: &str, options: Options) -> Result<Reply, String> {
  let targets = Targets {
    browsers: options.targets.map(|t| Browsers {
      android: t.android,
      chrome: t.chrome,
      edge: t.edge,
      firefox: t.firefox,
      ie: t.ie,
      ios_saf: t.ios_saf,
      opera: t.opera,
      safari: t.safari,
      samsung: t.samsung,
    }),
    include: Features::from_bits_truncate(options.include),
    exclude: Features::from_bits_truncate(options.exclude),
  };
  let analyze = match options.analyze_dependencies {
    None | Some(OneOf::A(false)) => None,
    Some(OneOf::A(true)) => Some(DependencyOptions { remove_imports: true }),
    Some(OneOf::B(d)) => Some(DependencyOptions { remove_imports: !d.preserve_imports }),
  };
  let mut source_map = options.source_map.then(|| {
    let mut map = SourceMap::new(options.project_root.as_deref().unwrap_or("/"));
    map.add_source(name);
    map
  });
  let mut flags = ParserFlags::empty();
  flags.set(ParserFlags::CUSTOM_MEDIA, options.drafts.custom_media);
  flags.set(
    ParserFlags::DEEP_SELECTOR_COMBINATOR,
    options.non_standard.deep_selector_combinator,
  );
  let modules = match options.css_modules {
    None | Some(OneOf::A(false)) => None,
    Some(OneOf::A(true)) => Some(css_modules::Config::default()),
    Some(OneOf::B(m)) => {
      let default = css_modules::Config::default();
      let pattern = m.pattern.as_deref().map(|p| {
        // The pattern borrows its text for as long as the process runs, so a pattern is kept
        // once: a project has one or two.
        Pattern::parse(keep(p)).map_err(|e| format!("options: cssModules.pattern: {e}"))
      });
      Some(css_modules::Config {
        pattern: pattern.transpose()?.unwrap_or(default.pattern),
        dashed_idents: m.dashed_idents.unwrap_or(default.dashed_idents),
        animation: m.animation.unwrap_or(default.animation),
        container: m.container.unwrap_or(default.container),
        grid: m.grid.unwrap_or(default.grid),
        custom_idents: m.custom_idents.unwrap_or(default.custom_idents),
        pure: m.pure.unwrap_or(default.pure),
      })
    }
  };
  let warnings: Arc<RwLock<Vec<Error<ParserError>>>> = Arc::default();
  let parser = ParserOptions {
    filename: name.to_string(),
    css_modules: modules,
    source_index: 0,
    error_recovery: options.error_recovery,
    warnings: Some(Arc::clone(&warnings)),
    flags,
  };
  let printer = PrinterOptions {
    minify: options.minify,
    source_map: source_map.as_mut(),
    project_root: options.project_root.as_deref(),
    targets,
    analyze_dependencies: analyze,
    pseudo_classes: None,
  };
  let minify = MinifyOptions { targets, ..Default::default() };

  let css = if options.style_attribute {
    let mut attribute = match StyleAttribute::parse(source, parser) {
      Ok(attribute) => attribute,
      Err(error) => return Ok(refused(&error)),
    };
    attribute.minify(minify);
    match attribute.to_css(printer) {
      Ok(css) => css,
      Err(error) => return Ok(refused(&error)),
    }
  } else {
    let mut sheet = match StyleSheet::parse(source, parser) {
      Ok(sheet) => sheet,
      Err(error) => return Ok(refused(&error)),
    };
    if let Err(error) = sheet.minify(minify) {
      return Ok(refused(&error));
    }
    match sheet.to_css(printer) {
      Ok(css) => css,
      Err(error) => return Ok(refused(&error)),
    }
  };

  let mut reply = Reply::new(Status::Ok);
  let warnings = warnings.read().map_err(|e| e.to_string())?;
  let warnings: Vec<_> = warnings.iter().map(|w| problem("warning", w)).collect();
  reply.texts[part::DIAGNOSTICS] = diagnostics::to_json(&warnings);
  if css.exports.is_some() || css.dependencies.is_some() {
    let found = serde_json::json!({ "exports": css.exports, "dependencies": css.dependencies });
    reply.texts[part::JSON] = serde_json::to_vec(&found).map_err(|e| e.to_string())?;
  }
  reply.texts[part::CODE] = css.code.into_bytes();
  if let Some(mut map) = source_map {
    map.set_source_content(0, source).map_err(|e| e.to_string())?;
    reply.texts[part::MAP] = map.to_json(None).map_err(|e| e.to_string())?.into_bytes();
  }
  Ok(reply)
}

fn keep(pattern: &str) -> &'static str {
  static KEPT: RwLock<Vec<&'static str>> = RwLock::new(Vec::new());
  let mut kept = KEPT.write().unwrap_or_else(std::sync::PoisonError::into_inner);
  if let Some(known) = kept.iter().find(|k| **k == pattern) {
    return known;
  }
  let new: &'static str = Box::leak(pattern.to_string().into_boxed_str());
  kept.push(new);
  new
}

/// Transforms one stylesheet. JSON in the reply has the `exports` of a CSS module and the
/// `dependencies` that were asked for.
///
/// # Safety
/// See the rules in `lib.rs`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_css(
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
    transform(name, source, options::parse(json)?)
  })
}
