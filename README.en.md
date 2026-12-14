# Qdrant Desktop

[简体中文](README.md) · English

Qdrant Desktop is a community-built Windows client for Qdrant, available in English and Simplified Chinese. Connect to a local, self-hosted or cloud database to browse points, inspect payloads and vectors, run similarity searches and explore their results on a vector map or neighbor graph.

The **Rust client core** connects to Qdrant, executes database requests and handles imports, exports and snapshots. The **TypeScript and React interface** provides the data tables, query editor and vector visualizations. Tauri hosts the interface in a Windows desktop window and lets it call Rust through desktop commands.

![Workspace details in Chinese showing the collection size, vector configuration and connection status](docs/images/workspace.png)

## Install and start

- **Windows installer.** In this repository’s **Releases**, choose a version with a Windows x64 installer, download `*-setup.exe` and run it. Until an installer is published, use the source instructions below.
- **Run from source.** On Windows x64, install Node.js 26, the Rust MSVC toolchain (the project has used 1.100.0), Visual Studio C++ Build Tools with the **Desktop development with C++** workload and Windows SDK, and the WebView2 Runtime. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

Clone or download the repository and run these commands in the directory containing `package.json`.

```powershell
npm ci
npm run tauri -- dev
```

The second command opens the desktop app. To build the Windows installer, run `npm run tauri -- build`. The default output directory is `src-tauri/target/release/bundle/nsis/`.

## Connect and inspect your first point

1. **Prepare a database.** Use an existing Qdrant instance or start Docker and run the following command. It stores data in a named volume and binds both ports to the local machine.

   ```powershell
   docker run -d --name qdrant-desktop-demo -p 127.0.0.1:6333:6333 -p 127.0.0.1:6334:6334 -v qdrant-desktop-data:/qdrant/storage qdrant/qdrant:v1.20.2
   ```

2. **Add a connection.** Click **New connection** and give it a name such as `Local dev`. For the container above, keep the default REST URL `http://127.0.0.1:6333` and gRPC URL `http://127.0.0.1:6334`, and leave the API key empty. For a remote deployment, enter its endpoints and database API key. Click **Test connection**, then **Save**.
3. **Select a collection.** Use the collection selector in the sidebar. For an empty database, open **Manage → Examples → Synthetic datasets**, keep the default name `desktop_sample`, click **Create** and confirm. When generation finishes, click **Open collection**.
4. **Inspect a point.** Open **Collection query → Points**. For the synthetic dataset, enter `1` in **Find by Point ID** and click **Find** to inspect its payload. Click its vector cell to load the vector on demand. For an existing collection, use one of its own point IDs.

## Where to find things

| Task | Location |
| --- | --- |
| Inspect counts, dimensions, distance metrics, memory and indexes | **Workspace details** |
| Find points by ID or payload, inspect or edit a point | **Collection query → Points** |
| Run vector queries, save templates and compare results by point ID | **Collection query → Query** |
| Explore vector distributions and neighborhoods or measure Recall@K | **Collection query → Vector map / Neighbor graph / ANN recall** |
| Create collections, load examples, inspect shards or send REST requests | **Manage / Cluster / API Console** |
| Import or export JSONL, CSV or Parquet, or copy data between connections | **Tasks** |
| Create, restore, download or delete collection snapshots | **System → Snapshots**, with downloads in **Snapshot list** |
| Inspect optimization jobs and instance quotas or manage database access tokens | **System** |
| Manage cloud accounts, clusters, database keys and billing | **Cloud → Cloud management** using an account ID and Cloud management key |

**Connections and permissions.** Use a database API key to browse a collection and a Cloud management key to manage account resources. The app stores the two credentials separately in Windows Credential Manager. For browsing, you can enable **Read-only connection** and use a server-issued read-only key. The bundled REST catalog targets Qdrant 1.20.2. Available operations depend on the server version, deployment and key permissions.

## Where is local data stored?

Open **Settings → Client data directory** to see the active path. Choose **Change folder** to move existing data and start using the new location immediately. On Windows, paste `%APPDATA%\app.qdrant-desktop.workbench` into File Explorer to open the default folder.

| File | Contents |
| --- | --- |
| `connections.json` | Saved connection names, endpoints, icons and options. Created when you first save a connection. |
| `preferences.json` | Query templates, the last 30 API requests per connection, API workspace documents and display preferences such as language, theme and column widths. |

On the first launch after upgrading, the client imports preferences and templates previously stored in the WebView. If the destination already contains either data file, the client asks you to choose another folder. **Restore default** moves your current data back. The default folder holds the location record (`data-directory.json`) and the file used to coordinate writes (`storage.lock`).

Windows Credential Manager stores database API keys and Cloud management keys. Re-enter these keys when moving to another computer. Collections, points, vectors and payloads live on the connected Qdrant server.

## Development and feedback

The frontend lives in `src/`, desktop commands and system credential access in `src-tauri/`, and database connections and transfers in `crates/qdrant-core/`. When opening an issue, include the client and server versions, reproduction steps and a redacted error message. [Contribution and testing guide](CONTRIBUTING.md)

Qdrant Desktop is licensed under the [Apache License 2.0](LICENSE). Bundled third-party code and API definitions retain their respective licenses and notices. [Third-party sources](vendor/README.md)
