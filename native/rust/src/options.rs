//! The options of a transform as JSON, with the names Vite's `oxc` option and rolldown's
//! `transform` option use. An unknown name is an error, never ignored.

use std::{path::PathBuf, sync::Arc};

use indexmap::IndexMap;
use oxc_resolver::TsConfig;
use rolldown_common::{
  BundlerTransformOptions, CompilerAssumptions, DecoratorOptions, Either,
  IsolatedDeclarationsOptions, JsxOptions, PluginsOptions, ReactRefreshOptions,
  StyledComponentsOptions, TypeScriptOptions,
};
use serde::Deserialize;

#[derive(Deserialize, Clone)]
#[serde(untagged)]
pub enum OneOf<A, B> {
  A(A),
  B(B),
}

impl<A, B> OneOf<A, B> {
  fn either<C, D>(self, a: impl FnOnce(A) -> C, b: impl FnOnce(B) -> D) -> Either<C, D> {
    match self {
      Self::A(v) => Either::Left(a(v)),
      Self::B(v) => Either::Right(b(v)),
    }
  }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Transform {
  pub jsx: Option<OneOf<String, Jsx>>,
  pub target: Option<OneOf<String, Vec<String>>>,
  pub assumptions: Option<Assumptions>,
  pub decorator: Option<Decorator>,
  pub typescript: Option<TypeScript>,
  pub plugins: Option<Plugins>,
  pub define: Option<IndexMap<String, String>>,
  pub inject: Option<IndexMap<String, OneOf<String, Vec<String>>>>,
  /// `false`, the path of a tsconfig file, or `{ compilerOptions }`. Without it, the nearest
  /// tsconfig.json that includes the file.
  pub tsconfig: Option<OneOf<OneOf<bool, String>, RawTsconfig>>,
  /// For relative paths and messages. The process's own when missing.
  pub cwd: Option<PathBuf>,
  pub yarn_pnp: bool,
}

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Jsx {
  runtime: Option<String>,
  development: Option<bool>,
  throw_if_namespace: Option<bool>,
  pure: Option<bool>,
  import_source: Option<String>,
  pragma: Option<String>,
  pragma_frag: Option<String>,
  refresh: Option<OneOf<bool, Refresh>>,
}

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Refresh {
  refresh_reg: Option<String>,
  refresh_sig: Option<String>,
  emit_full_signatures: Option<bool>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Assumptions {
  ignore_function_length: Option<bool>,
  no_document_all: Option<bool>,
  object_rest_no_symbols: Option<bool>,
  pure_getters: Option<bool>,
  set_public_class_fields: Option<bool>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Decorator {
  legacy: Option<bool>,
  emit_decorator_metadata: Option<bool>,
  strict_null_checks: Option<bool>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct TypeScript {
  jsx_pragma: Option<String>,
  jsx_pragma_frag: Option<String>,
  only_remove_type_imports: Option<bool>,
  allow_namespaces: Option<bool>,
  allow_declare_fields: Option<bool>,
  remove_class_fields_without_initializer: Option<bool>,
  declaration: Option<Declaration>,
  rewrite_import_extensions: Option<OneOf<bool, String>>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Declaration {
  strip_internal: Option<bool>,
  sourcemap: Option<bool>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Plugins {
  styled_components: Option<StyledComponents>,
  /// Always on, as in rolldown.
  #[serde(rename = "taggedTemplateEscape")]
  _tagged_template_escape: Option<bool>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct StyledComponents {
  display_name: Option<bool>,
  file_name: Option<bool>,
  ssr: Option<bool>,
  transpile_template_literals: Option<bool>,
  minify: Option<bool>,
  css_prop: Option<bool>,
  pure: Option<bool>,
  namespace: Option<String>,
  meaningless_file_names: Option<Vec<String>>,
  top_level_import_paths: Option<Vec<String>>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct RawTsconfig {
  compiler_options: Option<RawCompilerOptions>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct RawCompilerOptions {
  jsx: Option<String>,
  jsx_factory: Option<String>,
  jsx_fragment_factory: Option<String>,
  jsx_import_source: Option<String>,
  experimental_decorators: Option<bool>,
  emit_decorator_metadata: Option<bool>,
  strict: Option<bool>,
  strict_null_checks: Option<bool>,
  verbatim_module_syntax: Option<bool>,
  use_define_for_class_fields: Option<bool>,
  target: Option<String>,
  preserve_value_imports: Option<bool>,
  imports_not_used_as_values: Option<String>,
}

pub enum Tsconfig {
  Auto,
  Off,
  File(PathBuf),
  Raw(Arc<TsConfig>),
}

impl Transform {
  pub fn tsconfig(&mut self) -> Tsconfig {
    match self.tsconfig.take() {
      None | Some(OneOf::A(OneOf::A(true))) => Tsconfig::Auto,
      Some(OneOf::A(OneOf::A(false))) => Tsconfig::Off,
      Some(OneOf::A(OneOf::B(path))) => Tsconfig::File(path.into()),
      Some(OneOf::B(raw)) => {
        let mut config = TsConfig::default();
        if let Some(from) = raw.compiler_options {
          let to = &mut config.compiler_options;
          to.jsx = from.jsx;
          to.jsx_factory = from.jsx_factory;
          to.jsx_fragment_factory = from.jsx_fragment_factory;
          to.jsx_import_source = from.jsx_import_source;
          to.experimental_decorators = from.experimental_decorators;
          to.emit_decorator_metadata = from.emit_decorator_metadata;
          to.strict = from.strict;
          to.strict_null_checks = from.strict_null_checks;
          to.verbatim_module_syntax = from.verbatim_module_syntax;
          to.use_define_for_class_fields = from.use_define_for_class_fields;
          to.target = from.target;
          to.preserve_value_imports = from.preserve_value_imports;
          to.imports_not_used_as_values = from.imports_not_used_as_values;
        }
        Tsconfig::Raw(Arc::new(config))
      }
    }
  }

  pub fn define(&mut self) -> Option<Vec<(String, String)>> {
    self.define.take().map(|d| d.into_iter().collect())
  }

  pub fn inject(&mut self) -> Option<Vec<(String, Either<String, Vec<String>>)>> {
    let inject = self.inject.take()?;
    Some(inject.into_iter().map(|(k, v)| (k, v.either(|a| a, |b| b))).collect())
  }

  /// What is left, in the form rolldown takes.
  pub fn into_rolldown(self) -> BundlerTransformOptions {
    BundlerTransformOptions {
      jsx: self.jsx.map(|jsx| jsx.either(|s| s, Into::into)),
      target: self.target.map(|t| t.either(|a| a, |b| b)),
      assumptions: self.assumptions.map(|a| CompilerAssumptions {
        ignore_function_length: a.ignore_function_length,
        no_document_all: a.no_document_all,
        object_rest_no_symbols: a.object_rest_no_symbols,
        pure_getters: a.pure_getters,
        set_public_class_fields: a.set_public_class_fields,
      }),
      decorator: self.decorator.map(|d| DecoratorOptions {
        legacy: d.legacy,
        emit_decorator_metadata: d.emit_decorator_metadata,
        strict_null_checks: d.strict_null_checks,
      }),
      typescript: self.typescript.map(|t| TypeScriptOptions {
        jsx_pragma: t.jsx_pragma,
        jsx_pragma_frag: t.jsx_pragma_frag,
        only_remove_type_imports: t.only_remove_type_imports,
        allow_namespaces: t.allow_namespaces,
        allow_declare_fields: t.allow_declare_fields,
        remove_class_fields_without_initializer: t.remove_class_fields_without_initializer,
        declaration: t.declaration.map(|d| IsolatedDeclarationsOptions {
          strip_internal: d.strip_internal,
          sourcemap: d.sourcemap,
        }),
        rewrite_import_extensions: t.rewrite_import_extensions.map(|r| r.either(|a| a, |b| b)),
      }),
      plugins: self.plugins.map(|p| PluginsOptions {
        styled_components: p.styled_components.map(|s| StyledComponentsOptions {
          display_name: s.display_name,
          file_name: s.file_name,
          ssr: s.ssr,
          transpile_template_literals: s.transpile_template_literals,
          minify: s.minify,
          css_prop: s.css_prop,
          pure: s.pure,
          namespace: s.namespace,
          meaningless_file_names: s.meaningless_file_names,
          top_level_import_paths: s.top_level_import_paths,
        }),
      }),
      helpers: None,
    }
  }
}

impl From<Jsx> for JsxOptions {
  fn from(jsx: Jsx) -> Self {
    Self {
      runtime: jsx.runtime,
      development: jsx.development,
      throw_if_namespace: jsx.throw_if_namespace,
      pure: jsx.pure,
      import_source: jsx.import_source,
      pragma: jsx.pragma,
      pragma_frag: jsx.pragma_frag,
      refresh: jsx.refresh.map(|refresh| {
        refresh.either(
          |on| on,
          |r| ReactRefreshOptions {
            refresh_reg: r.refresh_reg,
            refresh_sig: r.refresh_sig,
            emit_full_signatures: r.emit_full_signatures,
          },
        )
      }),
    }
  }
}

/// Parses the JSON of an options argument. No text means all defaults.
pub fn parse<T: serde::de::DeserializeOwned + Default>(json: &str) -> Result<T, String> {
  if json.is_empty() {
    return Ok(T::default());
  }
  serde_json::from_str(json).map_err(|e| format!("options: {e}"))
}
