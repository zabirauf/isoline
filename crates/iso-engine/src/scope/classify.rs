//! What a file is to a reader of the design: code, a test, or something else.

use iso_core::Language;

/// The order matters: a view that finds no code shows tests, and then everything.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Class {
    Code = 0,
    /// Tests, fixtures, mocks, and the helpers only tests use.
    Test = 1,
    /// Data, styles, docs, build config, declarations and generated code.
    Other = 2,
}

/// Folders that hold only tests or what tests read.
const TEST_DIRS: &[&str] = &[
    "test",
    "tests",
    "__tests__",
    "__mocks__",
    "__fixtures__",
    "__snapshots__",
    "e2e",
    "fixture",
    "fixtures",
    "mock",
    "mocks",
    "testdata",
    "testutil",
    "testutils",
    "androidtest",
    "cypress",
    "benches",
];

/// Folders that hold code nobody here wrote.
const OTHER_DIRS: &[&str] = &[
    "node_modules",
    "vendor",
    "third_party",
    "dist",
    "generated",
    "__generated__",
];

/// What follows `test-` in the name of a helper: `test-utils`, `chat.test-support.ts`.
const TEST_HELPERS: &[&str] = &[
    "case", "cases", "data", "fixture", "fixtures", "harness", "helper", "helpers", "kit", "lib",
    "mock", "mocks", "runtime", "setup", "shared", "support", "util", "utils",
];

/// Build and tool configuration that happens to be code.
const CONFIG_FILES: &[&str] = &[
    "build.rs",
    "setup.py",
    "noxfile.py",
    "gulpfile.js",
    "gruntfile.js",
    "dockerfile",
    "makefile",
];

/// Classify a repo-relative path. Only whole words count, so `latest.ts`, `contest/` and
/// `testing-library/` stay code.
pub(crate) fn classify(path: &str, lang: Language) -> Class {
    use Language::*;
    let (dirs, name) = path.rsplit_once('/').unwrap_or(("", path));
    let lower = name.to_ascii_lowercase();
    for d in dirs.split('/').filter(|d| !d.is_empty()) {
        if is_test_dir(d, lang) {
            return Class::Test;
        }
    }
    if is_test_file(name, &lower, lang) {
        return Class::Test;
    }
    let code = !matches!(
        lang,
        Html | Css | Scss | Json | Markdown | Yaml | Toml | Sql | Xml | Other
    );
    if !code
        || is_generated(&lower)
        || is_config(&lower)
        || dirs
            .split('/')
            .any(|d| d.starts_with('.') || OTHER_DIRS.contains(&d.to_ascii_lowercase().as_str()))
    {
        return Class::Other;
    }
    Class::Code
}

fn is_test_dir(dir: &str, lang: Language) -> bool {
    let d = dir.to_ascii_lowercase();
    if TEST_DIRS.contains(&d.as_str()) || d.ends_with("-tests") || d.ends_with("_tests") {
        return true;
    }
    // Ruby keeps its tests in `spec`; elsewhere that is as often a specification.
    if (d == "spec" || d == "specs") && lang == Language::Ruby {
        return true;
    }
    // `Shop.Tests`, `Shop.UnitTests`, `AppTests` (C#, Swift).
    if ends_with_word(dir, "Tests") {
        return true;
    }
    is_helper(&d)
}

/// `test-utils`, `test_helpers`: the word `test` and then a word for a helper.
fn is_helper(stem: &str) -> bool {
    let mut words = stem.split(['-', '_']).peekable();
    while let Some(w) = words.next() {
        if w == "test"
            && let Some(next) = words.peek()
            && TEST_HELPERS.contains(next)
        {
            return true;
        }
    }
    false
}

/// `FooTests` ends with the word `Tests`; `Contests` does not.
fn ends_with_word(name: &str, word: &str) -> bool {
    name.strip_suffix(word).is_some_and(|head| {
        head.chars()
            .last()
            .is_none_or(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || ".-_".contains(c))
    })
}

fn is_test_file(name: &str, lower: &str, lang: Language) -> bool {
    use Language::*;
    let stem = name.split('.').next().unwrap_or(name);
    let low = lower.split('.').next().unwrap_or(lower);
    match lang {
        TypeScript | Tsx | JavaScript | Jsx => {
            // `a.test.ts`, `a.e2e.spec.ts`, `a.test-support.ts`, `a.stories.tsx`.
            let mut parts: Vec<&str> = lower.split('.').collect();
            parts.pop();
            let marked = parts.iter().skip(1).any(|p| {
                matches!(
                    *p,
                    "test"
                        | "tests"
                        | "spec"
                        | "e2e"
                        | "e2e-spec"
                        | "test-d"
                        | "mock"
                        | "mocks"
                        | "fixture"
                        | "fixtures"
                        | "stories"
                        | "bench"
                        | "suite"
                        | "cases"
                        | "cy"
                ) || is_helper(p)
            });
            marked
                || matches!(
                    low,
                    "test" | "tests" | "mock" | "mocks" | "setuptests" | "setup-tests"
                )
                || (matches!(low, "jest" | "vitest") && lower.contains("setup"))
                || is_helper(low)
        }
        Python => {
            low.starts_with("test_")
                || low.ends_with("_test")
                || matches!(low, "conftest" | "tests" | "test")
        }
        Go => low.ends_with("_test") || low.starts_with("mock_"),
        Rust => {
            matches!(low, "test" | "tests" | "mock" | "mocks")
                || low.ends_with("_test")
                || low.ends_with("_tests")
                || is_helper(low)
        }
        Java | Kotlin | CSharp | Swift | Php => {
            ends_with_word(stem, "Test")
                || ends_with_word(stem, "Tests")
                || ends_with_word(stem, "TestCase")
        }
        Ruby => low.ends_with("_spec") || low.ends_with("_test"),
        C | Cpp => low.ends_with("_test") || low.ends_with("_unittest"),
        _ => false,
    }
}

fn is_generated(lower: &str) -> bool {
    let mut parts: Vec<&str> = lower.split('.').collect();
    parts.pop();
    let stem = parts.first().copied().unwrap_or("");
    // `a.d.ts`, `a.d.mts`: declarations, usually written by a compiler.
    parts.iter().skip(1).any(|p| {
        matches!(
            *p,
            "generated" | "gen" | "g" | "designer" | "pb" | "min" | "d"
        )
    }) || ["-generated", "_generated", "_pb2", "_pb2_grpc"]
        .iter()
        .any(|s| stem.ends_with(s))
        || stem.starts_with("zz_generated")
}

fn is_config(lower: &str) -> bool {
    let mut parts = lower.split('.').skip(1).peekable();
    let mut middle_config = false;
    while let Some(p) = parts.next() {
        middle_config |= p == "config" && parts.peek().is_some();
    }
    lower.starts_with('.')
        || CONFIG_FILES.contains(&lower)
        // `vite.config.ts` is build config; `auth.config.ts` in a source folder looks the same
        // and is rare.
        || middle_config
}

/// Folders whose programs serve the project itself, not its users.
const TOOLING_DIRS: &[&str] = &[
    "bench",
    "benchmark",
    "benchmarks",
    "build",
    "ci",
    "demo",
    "demos",
    "dev",
    "example",
    "examples",
    "hack",
    "qa",
    "samples",
    "script",
    "scripts",
    "tool",
    "tools",
    "xtask",
];

/// Scripts, examples and tools: code, but not where a newcomer starts.
pub(crate) fn is_tooling(path: &str) -> bool {
    path.rsplit_once('/').is_some_and(|(dirs, _)| {
        dirs.split('/')
            .any(|d| TOOLING_DIRS.contains(&d) || d.starts_with("qa-"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn class(path: &str) -> Class {
        classify(path, Language::detect(path, None))
    }

    #[test]
    fn tests_in_every_language() {
        for p in [
            "src/a.test.ts",
            "src/a.spec.tsx",
            "src/a.e2e.test.ts",
            "src/call.runtime.test-support.ts",
            "src/test-utils.ts",
            "src/gateway/chat-test-helpers.ts",
            "src/test-helpers/env.ts",
            "src/__tests__/a.js",
            "src/__mocks__/fs.js",
            "ui/Button.stories.tsx",
            "app.e2e-spec.ts",
            "types.test-d.ts",
            "src/gateway/server.cron-repair.cases.ts",
            "src/gateway/server.auth.modes.suite.ts",
            "vitest.setup.ts",
            "test/run.mjs",
            "fixtures/ts/app/main.ts",
            "pkg/test_views.py",
            "pkg/views_test.py",
            "pkg/conftest.py",
            "shop/tests.py",
            "crates/a/tests/pipeline.rs",
            "crates/a/src/tests.rs",
            "crates/a/src/parser_tests.rs",
            "crates/a/benches/b.rs",
            "server/http_test.go",
            "server/testdata/a.go",
            "server/mock_store.go",
            "src/test/java/com/a/Shop.java",
            "com/a/ShopTest.java",
            "com/a/ShopTests.java",
            "Shop.Tests/Cart.cs",
            "Shop.UnitTests/Cart.cs",
            "src/CartTests.cs",
            "apps/ios/OpenAppTests/Model.swift",
            "app/src/androidTest/kotlin/A.kt",
            "spec/models/user.rb",
        ] {
            assert_eq!(class(p), Class::Test, "{p}");
        }
    }

    #[test]
    fn names_that_only_look_like_tests_are_code() {
        for p in [
            "src/latest.ts",
            "src/contest/rank.ts",
            "src/contests/rank.ts",
            "src/testing-library/render.ts",
            "src/attestation.ts",
            "src/protest_map.py",
            "src/testimonials.tsx",
            "src/spec/parser.ts",
            "src/greatest.rs",
            "src/speed-test.ts",
            "src/test-runner.ts",
            "com/a/Contest.java",
            "com/a/Latest.java",
            "com/a/Contests.cs",
            "server/manifest.go",
            "src/fixture-price.ts",
            "src/cases.ts",
            "src/suite/run.ts",
            "src/mocking.py",
            "src/inspector.ts",
        ] {
            assert_eq!(class(p), Class::Code, "{p}");
        }
    }

    #[test]
    fn data_config_and_generated_files_are_other() {
        for p in [
            "README.md",
            "package.json",
            "ui/app.css",
            "db/schema.sql",
            "vite.config.ts",
            "tsdown.ai.config.ts",
            ".eslintrc.js",
            ".github/scripts/label.js",
            "crates/a/build.rs",
            "setup.py",
            "Dockerfile",
            "src/types.d.ts",
            "node-version.d.mts",
            "src/api.generated.ts",
            "src/schema-generated.ts",
            "api/v1/service.pb.go",
            "api/service_pb2.py",
            "src/generated/client.ts",
            "vendor/lib/a.go",
            "Forms/Main.Designer.cs",
        ] {
            assert_eq!(class(p), Class::Other, "{p}");
        }
        assert_eq!(class("src/config.ts"), Class::Code);
        assert_eq!(class("src/config.schema.ts"), Class::Code);
        assert_eq!(class("src/generator.ts"), Class::Code);
        assert_eq!(class("apps/ios/Chat.swift"), Class::Code);
    }

    #[test]
    fn tooling_is_code_but_marked() {
        assert!(is_tooling("scripts/release.ts"));
        assert!(is_tooling("extensions/slack/scripts/check.mjs"));
        assert!(is_tooling("examples/hello/main.rs"));
        assert!(!is_tooling("scripts.ts"));
        assert!(!is_tooling("src/scripting/run.ts"));
    }
}
