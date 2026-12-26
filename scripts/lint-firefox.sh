#!/usr/bin/env bash
# Lints the Firefox zip with Mozilla's own linter and fails on any error or warning, as the store
# would show them. Build the zip first: scripts/package.sh && scripts/lint-firefox.sh
set -euo pipefail

cd "$(dirname "$0")/.."

# The extension declares no Firefox for Android support (no gecko_android in manifest.json), so the
# Android minimum version doesn't matter. Remove this if Android support is ever declared.
ALLOWED='KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION'

# The linter exits with an error of its own when it finds errors; the report says what they are
report=$(npx --yes addons-linter@10.18.0 --output json calories-filter-firefox.zip || true)
found=$(jq -r --arg allowed "$ALLOWED" \
    '(.errors + .warnings)[] | select(.code != $allowed) | "\(._type) \(.code): \(.message) (\(.file // "-"))"' <<< "$report")

if [ -n "$found" ]; then
    echo "$found"
    exit 1
fi
jq -e 'has("errors")' <<< "$report" > /dev/null # no report at all is a failure too
echo "No problems found by addons-linter"
