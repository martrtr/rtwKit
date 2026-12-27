//! RTW package assembly and release artifact validation for registry publishing.

use std::{
    collections::HashSet,
    fs,
    path::{Component, Path, PathBuf},
    process::Command,
    str,
};

use anyhow::{Context, Result, bail, ensure};
use rintawa_artifacts::{RtwArchive, RtwLimits, pack_directory};
use sha2::{Digest, Sha256};

use crate::model::{
    PackageManifest, PublishedArtifact, PublishedAsset, PublishedPackage, PublishedSource,
    REGISTRY_SCHEMA, RTWKIT_MANIFEST_SCHEMA, ReleaseMetadata,
};

const PACKAGES_DIRECTORY: &str = "packages";
const MANIFEST_FILE: &str = "rtwkit.toml";
const MAX_LOGO_BYTES: u64 = 512 * 1024;
const MAX_README_BYTES: u64 = 1024 * 1024;

pub struct LoadedPackage {
    pub slug: String,
    pub directory: PathBuf,
    pub manifest: PackageManifest,
}

pub fn load_package(repository: &Path, slug: &str) -> Result<LoadedPackage> {
    validate_slug(slug)?;
    let directory = repository.join(PACKAGES_DIRECTORY).join(slug);
    ensure!(
        directory.is_dir(),
        "package directory '{}' does not exist",
        directory.display()
    );
    let manifest_path = directory.join(MANIFEST_FILE);
    let source = fs::read_to_string(&manifest_path)
        .with_context(|| format!("failed to read {}", manifest_path.display()))?;
    let manifest: PackageManifest = toml::from_str(&source)
        .with_context(|| format!("failed to parse {}", manifest_path.display()))?;
    validate_manifest(&manifest, slug)?;
    Ok(LoadedPackage {
        slug: slug.to_string(),
        directory,
        manifest,
    })
}

pub fn validate_repository(repository: &Path) -> Result<()> {
    let packages_root = repository.join(PACKAGES_DIRECTORY);
    fs::create_dir_all(&packages_root)?;
    let mut ids = HashSet::new();
    for entry in fs::read_dir(packages_root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let slug = entry.file_name().to_string_lossy().into_owned();
        let package = load_package(repository, &slug)?;
        ensure!(
            ids.insert(package.manifest.package.id.clone()),
            "duplicate package id '{}'",
            package.manifest.package.id
        );
    }
    Ok(())
}

pub fn build_package(
    repository: &Path,
    slug: &str,
    output_directory: &Path,
    release_repository: &str,
    release_tag: &str,
    source_commit: &str,
) -> Result<(PathBuf, PathBuf)> {
    let package = load_package(repository, slug)?;
    validate_release_tag(
        slug,
        &package.manifest.package.version.to_string(),
        release_tag,
    )?;
    run_build(&package)?;

    let artifact_root = package
        .directory
        .join(&package.manifest.build.artifact_root);
    ensure!(
        artifact_root.is_dir(),
        "artifact root '{}' does not exist",
        artifact_root.display()
    );
    prepare_presentation(repository, slug, false)?;
    fs::create_dir_all(output_directory)?;

    let artifact_name = format!("{slug}.rtw");
    let artifact_path = output_directory.join(&artifact_name);
    if artifact_path.exists() {
        fs::remove_file(&artifact_path)?;
    }
    pack_directory(&artifact_root, &artifact_path, RtwLimits::default())?;

    let archive = RtwArchive::open(&artifact_path, RtwLimits::default())?;
    let content = archive.manifest().content.to_string();
    drop(archive);

    let bytes = fs::read(&artifact_path)?;
    let sha256 = format!("sha256:{:x}", Sha256::digest(&bytes));
    let size = u64::try_from(bytes.len()).context("artifact size does not fit into u64")?;
    let url = format!(
        "https://github.com/{release_repository}/releases/download/{release_tag}/{artifact_name}"
    );
    let logo = package
        .manifest
        .package
        .logo
        .as_deref()
        .map(|path| {
            publish_logo(
                &package,
                path,
                output_directory,
                release_repository,
                release_tag,
            )
        })
        .transpose()?;
    let readme = package
        .manifest
        .package
        .readme
        .as_deref()
        .map(|path| {
            publish_readme(
                &package,
                path,
                output_directory,
                release_repository,
                release_tag,
            )
        })
        .transpose()?;
    let metadata = ReleaseMetadata {
        schema: REGISTRY_SCHEMA,
        package: PublishedPackage {
            id: package.manifest.package.id.clone(),
            slug: slug.to_string(),
            name: package.manifest.package.name.clone(),
            version: package.manifest.package.version.clone(),
            description: package.manifest.package.description.clone(),
            license: package.manifest.package.license.clone(),
            authors: package.manifest.package.authors.clone(),
            homepage: package.manifest.package.homepage.clone(),
            source_url: package.manifest.package.source_url.clone(),
            logo,
            readme,
        },
        content,
        dependencies: package.manifest.package.dependencies.clone(),
        artifact: PublishedArtifact {
            file: artifact_name,
            url,
            sha256,
            size,
        },
        source: PublishedSource {
            repository: release_repository.to_string(),
            tag: release_tag.to_string(),
            commit: source_commit.to_string(),
        },
    };

    let metadata_name = format!("{slug}.registry.json");
    let metadata_path = output_directory.join(metadata_name);
    fs::write(&metadata_path, serde_json::to_vec_pretty(&metadata)?)?;
    Ok((artifact_path, metadata_path))
}

fn publish_logo(
    package: &LoadedPackage,
    relative: &str,
    output_directory: &Path,
    release_repository: &str,
    release_tag: &str,
) -> Result<PublishedAsset> {
    validate_relative_path(relative)?;
    let source = package.directory.join(relative);
    let metadata = fs::symlink_metadata(&source)
        .with_context(|| format!("failed to inspect logo {}", source.display()))?;
    ensure!(
        metadata.file_type().is_file(),
        "package logo must be a regular file"
    );
    ensure!(
        metadata.len() > 0 && metadata.len() <= MAX_LOGO_BYTES,
        "package logo must be between 1 and {MAX_LOGO_BYTES} bytes"
    );

    let bytes = fs::read(&source)?;
    let (extension, media_type) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        ("png", "image/png")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        ("webp", "image/webp")
    } else {
        bail!("package logo must be PNG or WebP");
    };

    publish_asset_bytes(
        output_directory,
        format!("{}.logo.{extension}", package.slug),
        &bytes,
        media_type,
        release_repository,
        release_tag,
    )
}

fn publish_readme(
    package: &LoadedPackage,
    relative: &str,
    output_directory: &Path,
    release_repository: &str,
    release_tag: &str,
) -> Result<PublishedAsset> {
    validate_relative_path(relative)?;
    let source = package.directory.join(relative);
    let metadata = fs::symlink_metadata(&source)
        .with_context(|| format!("failed to inspect README {}", source.display()))?;
    ensure!(
        metadata.file_type().is_file(),
        "package README must be a regular file"
    );
    ensure!(
        metadata.len() > 0 && metadata.len() <= MAX_README_BYTES,
        "package README must be between 1 and {MAX_README_BYTES} bytes"
    );

    let bytes = fs::read(&source)?;
    str::from_utf8(&bytes).context("package README must be UTF-8")?;
    publish_asset_bytes(
        output_directory,
        format!("{}.README.md", package.slug),
        &bytes,
        "text/markdown; charset=utf-8",
        release_repository,
        release_tag,
    )
}

fn publish_asset_bytes(
    output_directory: &Path,
    file_name: String,
    bytes: &[u8],
    media_type: &str,
    release_repository: &str,
    release_tag: &str,
) -> Result<PublishedAsset> {
    let output = output_directory.join(&file_name);
    fs::write(&output, bytes)?;
    let sha256 = format!("sha256:{:x}", Sha256::digest(bytes));
    let size = u64::try_from(bytes.len()).context("asset size does not fit into u64")?;
    let url = format!(
        "https://github.com/{release_repository}/releases/download/{release_tag}/{file_name}"
    );
    Ok(PublishedAsset {
        file: file_name,
        url,
        sha256,
        size,
        media_type: media_type.to_string(),
    })
}

fn run_build(package: &LoadedPackage) -> Result<()> {
    if package.manifest.build.command.is_empty() {
        return Ok(());
    }
    let (program, arguments) = package
        .manifest
        .build
        .command
        .split_first()
        .context("build command cannot be empty")?;
    let status = Command::new(program)
        .args(arguments)
        .current_dir(&package.directory)
        .status()
        .with_context(|| format!("failed to start build command for '{}'", package.slug))?;
    ensure!(
        status.success(),
        "build command for '{}' failed with {status}",
        package.slug
    );
    Ok(())
}

fn validate_manifest(manifest: &PackageManifest, slug: &str) -> Result<()> {
    ensure!(
        manifest.schema == RTWKIT_MANIFEST_SCHEMA,
        "unsupported rtwkit.toml schema {}",
        manifest.schema
    );
    validate_package_id(&manifest.package.id)?;
    let mut dependencies = HashSet::new();
    for dependency in &manifest.package.dependencies {
        validate_package_id(&dependency.id)?;
        ensure!(
            dependency.id != manifest.package.id,
            "package cannot depend on itself"
        );
        ensure!(
            dependencies.insert(dependency.id.clone()),
            "duplicate dependency '{}'",
            dependency.id
        );
    }
    ensure!(
        !manifest.package.name.trim().is_empty(),
        "package name cannot be empty"
    );
    ensure!(
        !manifest.package.description.trim().is_empty(),
        "package description cannot be empty"
    );
    ensure!(
        !manifest.package.license.trim().is_empty(),
        "package license cannot be empty"
    );
    ensure!(
        manifest.package.authors.len() <= 32
            && manifest
                .package
                .authors
                .iter()
                .all(|author| !author.trim().is_empty() && author.len() <= 128),
        "package authors must contain at most 32 non-empty values up to 128 bytes"
    );
    if let Some(url) = manifest.package.homepage.as_deref() {
        validate_https_metadata_url(url, "homepage")?;
    }
    if let Some(url) = manifest.package.source_url.as_deref() {
        validate_https_metadata_url(url, "source-url")?;
    }
    if let Some(path) = manifest.package.logo.as_deref() {
        validate_relative_path(path)?;
    }
    if let Some(path) = manifest.package.readme.as_deref() {
        validate_relative_path(path)?;
    }
    validate_relative_path(&manifest.build.artifact_root)?;
    if let Some(program) = manifest.build.command.first() {
        ensure!(
            !program.trim().is_empty(),
            "build command program cannot be empty"
        );
    }
    validate_slug(slug)
}

fn validate_slug(slug: &str) -> Result<()> {
    ensure!(!slug.is_empty(), "package slug cannot be empty");
    ensure!(slug.len() <= 64, "package slug cannot exceed 64 bytes");
    ensure!(
        slug.bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'),
        "package slug must use [a-z0-9-]"
    );
    ensure!(
        !slug.starts_with('-') && !slug.ends_with('-'),
        "package slug cannot start or end with '-'"
    );
    Ok(())
}

fn validate_package_id(id: &str) -> Result<()> {
    let segments: Vec<_> = id.split('.').collect();
    ensure!(
        segments.len() >= 2,
        "package id must be namespaced with at least one '.'"
    );
    for segment in segments {
        ensure!(
            !segment.is_empty(),
            "package id contains an empty namespace segment"
        );
        ensure!(
            segment.bytes().all(|byte| byte.is_ascii_lowercase()
                || byte.is_ascii_digit()
                || byte == b'-'
                || byte == b'_'),
            "package id must use [a-z0-9_-] segments"
        );
    }
    Ok(())
}

fn validate_https_metadata_url(value: &str, label: &str) -> Result<()> {
    ensure!(
        value.starts_with("https://") && value.len() <= 2048,
        "{label} must be a bounded HTTPS URL"
    );
    let authority = &value["https://".len()..];
    ensure!(
        !authority.is_empty()
            && !authority.starts_with('/')
            && authority
                .split('/')
                .next()
                .is_some_and(|host| !host.is_empty() && !host.contains('@')),
        "{label} is invalid"
    );
    Ok(())
}

fn validate_relative_path(value: &str) -> Result<()> {
    let path = Path::new(value);
    ensure!(!value.is_empty(), "artifact-root cannot be empty");
    ensure!(!path.is_absolute(), "artifact-root must be relative");
    for component in path.components() {
        match component {
            Component::Normal(_) => {}
            _ => bail!("artifact-root must not contain traversal or platform prefixes"),
        }
    }
    Ok(())
}

pub fn validate_release_tag(slug: &str, version: &str, tag: &str) -> Result<()> {
    let expected = format!("pkg-{slug}-v{version}");
    ensure!(
        tag == expected,
        "release tag '{tag}' does not match expected '{expected}'"
    );
    Ok(())
}

// Stock v1 UI points are also public describe endpoints. Generate the
// wire declarations from the same source as the static index. Never expose
// arbitrary offers (e.g. message tools) as transport responders.
fn publish_descriptions(root: &Path) -> Result<()> {
    for item in fs::read_dir(root)? {
        let path = item?.path();
        let Some(entry) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(".offers.toml"))
        else {
            continue;
        };
        let descriptor = root.join(entry);
        ensure!(
            path.symlink_metadata()?.is_file() && descriptor.symlink_metadata()?.is_file(),
            "view metadata must be regular files"
        );
        let index: toml::Table = toml::from_str(&fs::read_to_string(path)?)?;
        let mut view: toml::Table = toml::from_str(&fs::read_to_string(&descriptor)?)?;
        let mut changed = false;
        let offers = index
            .get("offers")
            .and_then(|v| v.as_array())
            .context("expected offers")?;
        for row in offers {
            let point = row
                .get("point")
                .and_then(|v| v.as_str())
                .context("expected point")?;
            if !matches!(
                point,
                "rintawa/ui/navigation/v1"
                    | "rintawa/ui/settings/sections/v1"
                    | "rintawa/ui/setup/steps/v1"
                    | "rintawa/ui/system/sections/v1"
                    | "rintawa/chat/scenes/v1"
                    | "rintawa/character/detail-views/v1"
            ) {
                continue;
            }
            // A v1 transport point can describe one item per component.
            // Multi-item points belong exclusively to the indexed catalog.
            if offers
                .iter()
                .filter(|other| other.get("point") == row.get("point"))
                .count()
                > 1
            {
                continue;
            }
            let rows = view
                .entry("contributions")
                .or_insert_with(|| toml::Value::Array(vec![]))
                .as_array_mut()
                .context("expected contributions")?;
            if let Some(existing) = rows.iter().find(|c| c.get("point") == row.get("point")) {
                ensure!(
                    existing == row,
                    "conflicting public descriptions for {point}"
                );
            } else {
                rows.push(row.clone());
                changed = true;
            }
        }
        if changed {
            fs::write(descriptor, toml::to_string(&view)?)?;
        }
    }
    Ok(())
}

/// Adds optional package presentation to the same directory packed by releases.
pub fn prepare_presentation(repository: &Path, slug: &str, web: bool) -> Result<()> {
    let package = load_package(repository, slug)?;
    let metadata = &package.manifest.package;
    let root = package
        .directory
        .join(&package.manifest.build.artifact_root);
    ensure!(
        root.is_dir(),
        "package must be built before preparing presentation"
    );
    if web {
        publish_descriptions(&root)?;
    }
    let mut presentation = serde_json::Map::new();
    presentation.insert("metadata".into(), serde_json::json!({
        "description": metadata.description, "license": metadata.license,
        "authors": metadata.authors, "homepage": metadata.homepage, "source": metadata.source_url,
    }));
    if let Some(source) = metadata.logo.as_deref() {
        validate_relative_path(source)?;
        let source = package.directory.join(source);
        ensure!(
            fs::symlink_metadata(&source)?.file_type().is_file(),
            "package icon must be a regular file"
        );
        let bytes = fs::read(source)?;
        ensure!(
            bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                || (bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP"),
            "package icon must be PNG or WebP"
        );
        ensure!(
            !bytes.is_empty() && bytes.len() <= 256 * 1024,
            "invalid package icon size"
        );
        fs::write(root.join("logo.png"), bytes)?;
        presentation.insert(
            "icon".into(),
            serde_json::json!({"path":"logo.png","rendering":"pixelated"}),
        );
    }
    if let Some(source) = metadata.readme.as_deref() {
        validate_relative_path(source)?;
        let source = package.directory.join(source);
        let file = fs::symlink_metadata(&source)?;
        ensure!(
            file.file_type().is_file(),
            "package README must be a regular file"
        );
        ensure!(
            file.len() > 0 && file.len() <= MAX_README_BYTES,
            "package README must be between 1 and {MAX_README_BYTES} bytes"
        );
        let text = fs::read_to_string(source)?;
        fs::write(root.join("README.md"), text)?;
        presentation.insert("readme".into(), serde_json::json!({"path":"README.md"}));
    }
    fs::write(
        root.join("package-presentation.json"),
        serde_json::to_vec(&presentation)?,
    )?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use semver::Version;
    use tempfile::TempDir;

    use super::*;
    use crate::model::ReleaseMetadata;

    #[test]
    fn public_descriptions_are_idempotent_and_only_publish_single_v1_items() -> Result<()> {
        let root = TempDir::new()?;
        let main = root.path().join("view.toml");
        fs::write(
            &main,
            "[[contributions]]\npoint='rintawa/ui/permissions/v1'\npayload='{}'",
        )?;
        fs::write(
            root.path().join("view.toml.offers.toml"),
            r#"
[[offers]]
point='rintawa/ui/navigation/v1'
payload='one'
[[offers]]
point='example/other/v1'
payload='private-to-catalog'
[[offers]]
point='rintawa/ui/settings/sections/v1'
payload='A'
[[offers]]
point='rintawa/ui/settings/sections/v1'
payload='B'
"#,
        )?;
        publish_descriptions(root.path())?;
        let first = fs::read_to_string(&main)?;
        publish_descriptions(root.path())?;
        assert_eq!(first, fs::read_to_string(main)?);
        let view: toml::Table = toml::from_str(&first)?;
        let rows = view["contributions"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["point"].as_str(), Some("rintawa/ui/permissions/v1"));
        assert_eq!(rows[1]["payload"].as_str(), Some("one"));
        Ok(())
    }

    #[test]
    fn presentation_is_identical_in_build_and_release() -> Result<()> {
        let root = TempDir::new()?;
        let package = root.path().join("packages/example");
        let artifact_root = package.join("build/rtw");
        fs::create_dir_all(&artifact_root)?;
        fs::write(
            package.join("rtwkit.toml"),
            r#"schema = 2
[package]
id = "example.presentation"
name = "Presentation"
version = "0.1.0"
description = "Presentation example"
license = "GPL-3.0-only"
logo = "source.png"
readme = "README-source.md"
[build]
artifact-root = "build/rtw"
"#,
        )?;
        let logo = include_bytes!("../../../packages/chat/logo.png");
        fs::write(package.join("source.png"), logo)?;
        fs::write(package.join("README-source.md"), "# Presentation")?;
        fs::write(
            artifact_root.join("rtw.toml"),
            r#"format = 1
content = "example.document@1"
entry = "custom.txt"
"#,
        )?;
        fs::write(artifact_root.join("custom.txt"), "arbitrary content")?;
        prepare_presentation(root.path(), "example", false)?;
        let ordinary = fs::read(artifact_root.join("package-presentation.json"))?;
        let (path, _) = build_package(
            root.path(),
            "example",
            &root.path().join("dist"),
            "example/repo",
            "pkg-example-v0.1.0",
            "revision",
        )?;
        let mut archive = RtwArchive::open(path, RtwLimits::default())?;
        assert_eq!(
            archive.read(&rintawa_artifacts::ArtifactPath::parse(
                "package-presentation.json"
            )?)?,
            ordinary
        );
        assert_eq!(
            archive.read(&rintawa_artifacts::ArtifactPath::parse("logo.png")?)?,
            logo
        );
        assert_eq!(
            archive.read(&rintawa_artifacts::ArtifactPath::parse("README.md")?)?,
            b"# Presentation"
        );
        Ok(())
    }

    #[test]
    fn test_should_build_release_from_static_rtw_root() -> Result<()> {
        let root = TempDir::new()?;
        let package = root.path().join("packages/example");
        let artifact_root = package.join("build/rtw");
        fs::create_dir_all(&artifact_root)?;
        fs::write(
            package.join("rtwkit.toml"),
            concat!(
                "schema = 2\n",
                "[package]\n",
                "id = \"rintawa.example\"\n",
                "name = \"Example\"\n",
                "version = \"0.1.0\"\n",
                "description = \"Example package\"\n",
                "license = \"GPL-3.0-only\"\n",
                "[build]\n",
                "artifact-root = \"build/rtw\"\n"
            ),
        )?;
        fs::write(
            artifact_root.join("rtw.toml"),
            "format = 1\ncontent = \"rintawa.extension@1\"\nentry = \"manifest.toml\"\n",
        )?;
        fs::write(artifact_root.join("manifest.toml"), "id = \"example\"\n")?;

        let output = root.path().join("dist");
        let (artifact, metadata_path) = build_package(
            root.path(),
            "example",
            &output,
            "martrtr/rtwKit",
            "pkg-example-v0.1.0",
            "abc123",
        )?;
        assert!(artifact.exists());
        assert_eq!(
            artifact.file_name().and_then(|name| name.to_str()),
            Some("example.rtw")
        );
        assert_eq!(
            metadata_path.file_name().and_then(|name| name.to_str()),
            Some("example.registry.json")
        );
        let metadata: ReleaseMetadata = serde_json::from_slice(&fs::read(&metadata_path)?)?;
        assert_eq!(metadata.package.version, Version::parse("0.1.0")?);
        assert_eq!(metadata.content, "rintawa.extension@1");
        assert_eq!(metadata.artifact.file, "example.rtw");
        assert_eq!(metadata.source.commit, "abc123");
        assert_eq!(
            metadata.artifact.url,
            "https://github.com/martrtr/rtwKit/releases/download/pkg-example-v0.1.0/example.rtw"
        );
        assert!(metadata.artifact.sha256.starts_with("sha256:"));

        // Feed actual writer output into the retained manager's parser and solver.
        let releases = root.path().join("release-metadata");
        fs::create_dir(&releases)?;
        fs::copy(&metadata_path, releases.join("example.registry.json"))?;
        let index = root.path().join("site/index.json");
        crate::registry::build_index(&releases, &index)?;
        use rintawa_package_manager::model::{merge_catalog, parse_registry, solve_install_plan};
        let registry = parse_registry(&fs::read(index)?).map_err(anyhow::Error::msg)?;
        let catalog = merge_catalog([("https://example.invalid/index.json".into(), registry)]);
        let plan = solve_install_plan(&catalog, &Default::default(), "rintawa.example", None)
            .map_err(anyhow::Error::msg)?;
        assert!(catalog.warnings.is_empty());
        assert_eq!(plan.selections.len(), 1);
        assert_eq!(
            plan.selections[0].version.artifact.sha256,
            metadata.artifact.sha256
        );
        assert_eq!(plan.selections[0].version.source.commit, "abc123");

        let manifest_path = package.join("rtwkit.toml");
        let manifest = fs::read_to_string(&manifest_path)?;
        fs::write(&manifest_path, manifest.replace("schema = 2", "schema = 1"))?;
        let error = load_package(root.path(), "example")
            .err()
            .expect("retired schema must fail");
        assert!(error.to_string().contains("unsupported rtwkit.toml schema"));
        Ok(())
    }
}
