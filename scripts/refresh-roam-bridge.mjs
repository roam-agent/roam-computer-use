#!/usr/bin/env node

/**
 * Refresh `roam/bridge/` — the fork-owned set of macOS helper binaries — from
 * the current `prebuilt/macos/<arch>/bridge` builds, and rewrite its manifest.
 *
 * `node scripts/build-native.mjs --arch all` already does this after each build;
 * run this script directly to re-sync after an upstream prebuilt update.
 */

import { ARCHES, refreshRoamBridgeSet, ROAM_BRIDGE_MANIFEST } from "./lib/roam-bridge.mjs";

const manifest = await refreshRoamBridgeSet();
const summary = manifest.artifacts.map((a) => `${a.arch} ${a.bytes}B ${a.sha256.slice(0, 12)}`).join(", ");
console.log(`Refreshed ${ROAM_BRIDGE_MANIFEST} (protocol ${manifest.protocolVersion}): ${summary}`);