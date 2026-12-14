# Third-party sources

## Graph layout

`graph-layout-wasm-0.2.0.tgz` comes from the official Qdrant repository at commit `25ac7c69e1549c0dd2ff9b9b3b1c2d285a34df0f`, the revision pinned by Qdrant Web UI v0.2.21.

Source: https://github.com/qdrant/graph-layout-wasm/tree/25ac7c69e1549c0dd2ff9b9b3b1c2d285a34df0f

License: Apache-2.0, included in the archive. The committed prebuilt WASM runs locally in a worker; installation needs no Git SSH credentials or WASM compiler. npm's lock file records the archive integrity. No source changes were made to the upstream library.

## Qdrant API catalog

The desktop client extracts operation metadata and referenced schemas from the Qdrant 1.20.2 OpenAPI document for its offline editor and request validation. The reduced catalog is stored in [src/qdrant-api-1.20.2.json](../src/qdrant-api-1.20.2.json).

Upstream copyright 2026 Qdrant Solutions GmbH, licensed under Apache-2.0. [OpenAPI source](https://github.com/qdrant/qdrant/blob/v1.20.2/docs/redoc/master/openapi.json) · [Upstream license](https://github.com/qdrant/qdrant/blob/v1.20.2/LICENSE)

## Application icon

The desktop build uses the maintainer-supplied `favicon.ico` and its PNG variant in [src-tauri/icons](../src-tauri/icons/). An upstream author and redistribution license for the artwork have yet to be documented.
