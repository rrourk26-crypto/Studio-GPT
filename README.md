# Studio GPT

> **Renamed: Aperture is now Studio GPT.** Nothing else changed. When an installed copy starts for the first time under the new name it moves its old profile folder (`%APPDATA%\Aperture`: chats, settings, attachments, theme) to `%APPDATA%\Studio GPT`, and if that is not possible it keeps using the old one, so nothing is lost. Engines installed from the manager, old backups and the saved theme keep working. Installers are now named `Studio GPT Setup x.y.z.exe` and `Studio-GPT-portable-x.y.z.exe` (the installer keeps its internal ID, so it upgrades the old install in place).

A local chat app for llama.cpp with an LM Studio-style layout. Works with local .gguf models or any OpenAI-compatible URL.

## Run it
1. Install Node.js (LTS, free, one time): https://nodejs.org  (not needed once Studio is packaged as an Electron app)
2. Double-click `start-studio.bat`. Your browser opens at http://127.0.0.1:7860/
3. Press Ctrl+L, pick a model. Close the console window to stop Studio and the loaded model.

From a terminal you can also run `npm start` (there is nothing to `npm install`, Studio has no dependencies).

## Folder layout (everything is relative, so the folder can be moved or shared)
```
studio\
  start-studio.bat
  studio-server.js
  web\                 the interface
  runtimes\gpu\        llama.cpp GPU build (llama-server.exe + dlls)
  runtimes\cpu\        llama.cpp CPU build
  models\              your .gguf files
```
Studio finds `llama-server.exe` automatically: inside `runtimes`, and also in sibling folders next to the Studio folder whose names contain llama / ggml / cuda / gpu / cpu (so an existing `D:\studio\llama-cpu` next to `D:\studio\studio` works without moving anything). A build that contains `ggml-cuda.dll` counts as GPU, anything else as CPU.

## Settings
- **Engine:** Auto (uses GPU if an NVIDIA GPU is detected, otherwise CPU), GPU, or CPU. "Use a different llama-server" lets you point at any other build.
- **Model folders:** found automatically in `models\`, next to each engine, and in LM Studio's folder (`%USERPROFILE%\.lmstudio\models`). Add any other folder with the folder browser. Folders inside the Studio folder are stored relatively.
- **Thinking:** Settings > Thinking turns reasoning on or off per message (sent as chat_template_kwargs.enable_thinking), and can hide the thought-process box. For remote URLs pick how the switch is sent.
- **OpenAI-compatible URL:** use OpenAI, OpenRouter, Ollama, another LM Studio, or another computer running Studio.

## Features
Chat with typing effect, reasoning display, folders, presets, all sampling settings, structured output, speculative decoding. Attachments (+ button, drag and drop, paste): images, video (frames sampled), text/code of any size, PDF, docx, pptx, xlsx, with a click-to-open preview. Info / Load / Inference side panel. Server tab with live logs, local-network access and API key.

## Chat editing (roadmap phase 2)
- **Edit a sent message:** hover your message > Edit. *Save* changes the text in place. *Save & regenerate* keeps the old version and answers the edited one (Ctrl+Enter also saves & regenerates, Esc cancels).
- **Versions:** every regenerated answer and every regenerated edit is kept. Use the `< 2 / 3 >` arrows under a message to flip between them; the conversation after that message switches with it. *Delete* on a message that has versions deletes just that version.
- **Continue:** a cut-off reply (length limit, Stop button, or an error) shows a *Continue* button; the last reply also has Continue in its hover actions. Local models use llama.cpp's assistant prefill, so the text carries on in the same message. Remote providers get a "continue" instruction instead.
- **Per-chat settings:** the gear next to **+** (or the chat's ... menu > Chat settings) sets a system prompt, temperature, top P/K, min P, repeat penalty, max tokens and thinking for that chat only. Ticked items override the global settings; the gear shows a dot when a chat has overrides. Reset to global clears them.
- Versions and per-chat settings are saved in `chats.json`, included in chat export/import, and searched by the sidebar search.

## Reply quality (roadmap phase 3)

- **Code highlighting**: fenced blocks are colored by language (about 40 common languages plus PowerShell, batch and Dockerfile), in both light and dark themes. Copy code still copies the plain code.
- **Tables, quotes, nested lists, task lists, strikethrough, horizontal rules** render properly.
- **LaTeX**: `$...$`, `$$...$$`, `\(...\)` and `\[...\]` render with KaTeX. Prices like "$5 and $10" are left alone.
- **Images in replies**: embedded (data:) images show right away. Images from the web show a "load" button and nothing is fetched until you click; Settings > Replies can turn automatic loading on.
- **Time to first token** is shown under each reply next to tokens and tok/s (tok/s now measures generation only, not the wait).
- **Per-model defaults**: in the right panel (under Info / Load / Inference) press "Save as model defaults" while a model is loaded. Load settings, sampling, system prompt and the thinking switch are stored for that model and applied whenever it loads. Loading a model without defaults puts your previous settings back (unless you changed them meanwhile). "Reload with these settings" never overwrites what you just changed.

Everything is bundled in `web/vendor/` (highlight.js and KaTeX, with their licenses), so it works offline.

## Model downloader (roadmap phase 4)

Open the **Discover** tab to find models without leaving the app.

- Search Hugging Face for GGUF models (most downloaded, trending, most liked, recently updated). The tab opens on the most downloaded.
- Click a model to see every quantization with its size and a **fit hint**: "Fits in GPU memory", "Partly on GPU, rest in RAM", "Fits in RAM (CPU)" or "Too large for this PC". It is an estimate from the file size, your GPU memory and RAM; the best quant that fits is marked Recommended.
- **Download** saves into the folder you pick (default: the `models` folder next to the app) as `owner/repo/file.gguf`, then rescans, so the model is ready in the model picker. Split models download all parts; the vision file (mmproj) can be included.
- Downloads are queued one at a time, with speed and time left, and can be **paused, resumed or cancelled**. Pausing keeps the partial file, and resuming continues from the same byte, even after closing the app. Connection drops retry automatically. The finished file is size-checked and verified to be a GGUF.
- Gated models (ones that ask you to accept a license on huggingface.co) need an access token: Settings > Model downloads. The token is only sent to huggingface.co.
- The app checks free disk space before starting.

## Hardware and engines (roadmap phase 5)

- **Live monitor:** the bar at the bottom shows CPU, RAM and (NVIDIA) GPU load and video memory, refreshed every 2 seconds, with the loaded model and engine on the right. Hover for details. The Server tab has a **Resource usage** card with the last three minutes as charts. Settings > Hardware can hide the bar. GPU numbers come from `nvidia-smi`; CPU and RAM work everywhere.
- **Fit estimate:** the Load tab (right panel) has a **Fit estimate** box. It reads the model's header (layers, embedding size, attention heads) and works out the weights, the context cache for your context length and cache type, and overhead, then compares that with free GPU memory and RAM. If it will not fit it offers one-click fixes (fewer GPU layers, lower context). The Models tab has a **Fit** column for every model using the current Load settings.
- **Check before loading:** loading a model that is too big shows a warning with the same fixes, plus Load anyway / Cancel. Turn it off in Settings > Hardware. Estimates are usually within a few hundred MB; memory sizes use Task Manager units (1 GB = 1024 MB).
- **Engine manager** (Settings > Engine manager): lists every llama.cpp build Studio GPT finds with its version and shows which is **In use**. *Check for new builds* reads the official releases at github.com/ggml-org/llama.cpp and lists the builds that run on this computer (Windows: CUDA 12/13, Vulkan, CPU, HIP...; Linux: CPU, Vulkan, ROCm; macOS). It recommends one for your hardware and blocks CUDA builds your NVIDIA driver is too old for. *Install* downloads (CUDA builds include the CUDA runtime zip), checks the SHA-256 checksum GitHub publishes, unpacks safely into `runtimes\llama.cpp-<release>-<build>` and selects it. *Update* does the same for a newer release, *Use this* switches between builds, *Remove* deletes builds Studio GPT installed. Older releases can be picked if the newest misbehaves. GitHub is only contacted when you press Check or Install; without an account GitHub allows a limited number of checks per hour.

## Server upgrades (roadmap phase 6)

Studio GPT now serves the API port itself and keeps llama-server on a private port that only this PC can reach. That is what makes the three features below possible; clients still use the same address as before (Server tab > Reachable at). Remote access, the API key and the port work as before, but Windows will now ask to allow **Studio GPT** (not llama-server.exe) through the firewall.

- **Load models on demand** (Server > Server Settings): when an API request has a `model` that matches a model on this PC, Studio GPT loads it first (with that model's saved defaults and your Load settings), waits until it is ready, then answers. Requests for different models are queued so only one load happens at a time, and a running answer is finished before the models are swapped. A request with an unknown model name is answered by the loaded model; a request with no model name loads the last used model (not after you pressed Eject). Give API clients a long timeout, because the first request waits for the load. `GET /v1/models` then lists every model on the PC with `meta.loaded`.
- **Unload after N minutes idle** (same dialog, 0 = never): requests and chat messages count as use; a running answer is never cut off. The Server tab shows the countdown and then "Sleeping (idle)". With on-demand on, the next request or chat message loads the model again; with it off the model stays unloaded until you load it.
- **Model identifiers** (Server tab): every model with the name API clients use in the `model` field, with Copy and Load buttons and a Loaded / Sleeping badge. Click an identifier to rename it (letters, numbers, `- _ .`); it applies the next time the model loads. The Server tab and model picker also follow loads and unloads done by API clients or the idle timer.
- **Safety:** the API key is checked by Studio GPT before anything loads. Without an API key, web pages from other sites cannot trigger a model load (apps running on this PC, such as a page at localhost, still can). Turn on an API key if a web app on another machine needs on-demand loading.

## Power features (roadmap phase 7)

- **Tools and MCP** (Settings > Tools; wrench button under the message box turns them on per chat): the model can call built-in tools (date/time, calculator, web search, read web pages, list/read/write files inside one shared folder, save notes, search your library), your own scripts, and any MCP server (local stdio or remote streamable HTTP). **You approve each call** (Allow once / in this chat / always / deny); tools that can write files or run programs cannot be "always allowed" from the dialog. Calls and results show as collapsible blocks in the reply and are sent back to the model on later turns. The model must support tool calling (llama-server runs with `--jinja`). Web pages on your own network are blocked unless you allow them; file tools cannot leave the shared folder (symlinks included); scripts get arguments as JSON on stdin, never in the command line. Tool output is untrusted text: keep Ask on for anything that sends or changes data.
- **Chat with documents** (Library tab; book button under the message box): add PDF, Word, Excel, PowerPoint, text or code files. They are cut into passages and stored in `library/` in the data folder. Each question searches by keywords (BM25) and, if you pick an embedding model, by meaning too (a small second llama-server runs only while needed); the best passages are added to the request and listed as Sources under the reply. "Try a search" shows what would be found.
- **Voice**: the microphone button records, converts to 16 kHz WAV and transcribes on your PC with whisper.cpp (Settings > Voice downloads the Windows engine from the official releases, checksum verified, plus a model from Hugging Face; elsewhere point it at your own `whisper-cli`). "Read aloud" on each reply and an auto-read option use your system voices. A browser speech-recognition option exists for Chrome/Edge but does not work in the desktop app, so local is the default.
- **Compare** tab: one prompt, two models, answered one after the other with first-token time, speed and total time for each.
- **Memory and notes** (Settings): short notes added to every chat's system prompt. Add them yourself or let the model save them with the "Remember notes" tool (you approve each).

Not included: image generation hook-up (it was marked optional).

## Packaging and polish (roadmap phase 8)

- **First-run setup:** on a fresh install a short wizard asks where your models are (the default folder, extra folders, or LM Studio's), then checks your computer and the engine. If no llama.cpp engine is found it downloads the right build from the official releases (checksum verified); if one is found you choose Automatic / Graphics card / Processor. People who already use the app are never interrupted. Run it again from Settings > App or File > Run first-time setup again.
- **Tray, start minimized, start at sign-in** (desktop app, Settings > App): a tray icon with Open / current model / Eject model / Quit; "closing the window keeps Studio GPT running in the tray" (so the API server and loaded model stay up; Quit in the tray menu really quits); start minimized; start when you sign in (Windows and macOS, installed or portable build). Starting a second copy just brings the first window back.
- **Keyboard shortcuts:** press **Ctrl+/** (or **?** when not typing) for the list, also under Help in the desktop app and in Settings > App. Main ones: Ctrl+N new chat, Ctrl+K search chats, Ctrl+L model picker, Ctrl+I message box, Ctrl+B / Ctrl+. side panels, Ctrl+, settings, Alt+1...7 switch tab, Esc stop, Up edit last message, Ctrl+Shift+Enter regenerate, Ctrl+Shift+C copy reply, Ctrl+Shift+Space dictate, Ctrl+Shift+E eject. (A web browser keeps a few for itself.)

### Updates
The installed app can update itself (Settings > App > Check for updates, plus an optional automatic check shortly after start and every 12 hours). It never installs without your click: **Download update**, then **Restart and install**. Updating needs the installer build (not the portable exe) and an update address baked in at build time:

    .\build.ps1 -UpdateUrl https://example.com/aperture/          # any web folder you control
    .\build.ps1 -GithubRepo yourname/aperture                     # or the releases of a public GitHub repository

To publish a version: raise `version` in `package.json`, run the build, and upload `Studio GPT Setup x.y.z.exe`, its `.blockmap` and `latest.yml` (from `dist`) to that folder or attach them to a GitHub release. Without an address the app says so and does not check.

### Code signing
Unsigned builds work but Windows SmartScreen warns about them. To sign, you need your own certificate (an OV/EV code-signing certificate, or Azure Trusted Signing); I could not sign here, so this part is **untested**. Use one of:

    $env:CSC_LINK = 'C:\keys\cert.pfx'; $env:CSC_KEY_PASSWORD = '...'
    .\build.ps1 -Sign -Publisher "Your Company Ltd"                                   # certificate file
    .\build.ps1 -Sign -Publisher "Your Company Ltd" -CertSubject "Your Company Ltd"    # certificate in the Windows store / hardware token
    .\build.ps1 -Sign -Publisher "Your Company Ltd" -AzureEndpoint https://eus.codesigning.azure.net -AzureAccount <account> -AzureProfile <profile>

`-Publisher` must match the certificate's name; installed copies then only accept updates signed by you. The script fails the build if anything ends up unsigned, and prints each file's signature status at the end. Signing makes electron-builder fetch its `winCodeSign` tools; if that stops with a symbolic-link error, turn on Windows Developer Mode or run the build once from an Administrator PowerShell.

## Security, backup and long chats (round 9)

- **Private session token.** The app's own API now refuses requests that do not carry a token. The desktop app opens its window with a token that lives only in memory; in command-line mode the printed link contains it (and is kept in `session-token` so a second start can reopen it). Web pages from other sites and programs that never saw the token get "401 unauthorized". Note: in command-line mode any program running as you can read `session-token`; the desktop app does not write it anywhere.
- **Network API keys.** Server Settings > Per-device API keys: make a named key per device or app, see when each was last used, revoke one without touching the others (only a hash is stored; the key is shown once). The single shared key still works. Studio GPT's own chat uses a private internal credential, so keys never have to be typed into the app.
- **HTTPS for the network API.** Server Settings > Encrypt the network API: a certificate made for this PC (valid for its names and addresses, SHA-256 fingerprint shown, certificate downloadable to trust on other devices) or your own certificate files. Self-signed means clients warn until they trust the certificate.
- **What leaves this PC.** Settings > Privacy lists every outside connection Studio GPT made for you (web search text, pages fetched, remote MCP calls, downloads, chat sent to a remote model) with address and bytes. The tool approval dialog now says in plain words whether the call leaves this PC and where it goes.
- **Backup and restore.** Settings > Backup and restore: one zip with settings, chats, notes and (optionally) the document library and API keys. A small automatic backup is made daily (last 7 kept). Restore makes a safety backup first so it can be undone, ignores anything in the file that is not your data, and refuses damaged files.
- **Copy diagnostics** (Settings > App): versions, hardware, engines, model server state and recent log, with keys, prompts, chat text and script commands removed.
- **Long chats** draw only the newest 40 messages and offer "Show earlier messages"; hidden messages stay in the chat and in memory. (This is windowed drawing, not full virtualization.) A typing indicator shows while waiting for the first words.
- **Code structure.** `studio-server.js` is split into `lib/hardware.js`, `lib/engines.js`, `lib/gateway.js`, `lib/zip.js`, `lib/keys.js`, `lib/cert.js`, `lib/activity.js`, `lib/backup.js`; `generate()` is now `web/generate.js` in small steps (collect history, add context, build request, typewriter, read stream, finish).

## Public chat page (optional, off by default)
Server > Server Settings > **Public chat page**. When switched on, Studio opens a second, separate web server (default port **8080**) that shows a simple ChatGPT-style chat page for other people. Your private Studio page (7860) and your API port (8081) are unchanged and keep working exactly as before.
- Visitors only get a chat box. They cannot see settings, models, files, tools, keys or logs, and cannot load, switch or unload models: they talk to whatever model is loaded right now. If no model is loaded they see "offline".
- Visitors cannot choose the system prompt, the model, the reply length or tools. Your optional instructions are added on the server, the reply length is capped, and anything extra in a request is dropped.
- Optional access code, per-visitor message limit per minute, and a cap on how many answers run at once. Requests from other web sites are refused.
- Visitors' chats stay in their own browser (Studio does not store them). Their messages count as use for the idle-unload timer.
- It is plain HTTP. To reach it from the internet, forward the port on your router and ideally put a tunnel or reverse proxy with HTTPS in front (tick "I use a reverse proxy" so per-visitor limits use the real address).
- Files: `lib/publicchat.js` (server) and `web-public/index.html` (the page, which you can restyle freely).

### Attachments on the public chat
Visitors get a paperclip button, drag and drop and paste, like the private chat. Server Settings > Public chat page > "Let visitors attach pictures and files" turns it on or off (on by default).
- **Pictures** are shrunk in the visitor's browser to a JPEG and sent to the model, but only when the loaded model has vision (a model with its `mmproj` file). Studio asks llama-server what the model can do; with a text-only model the page tells the visitor "this assistant can't see pictures" and the server never sends one. **Video** is sampled into up to 4 frames (no sound).
- **Files** (text, code, PDF, Word, Excel, PowerPoint, zip listings) are read in the visitor's browser and only their text reaches Studio. The PDF reader is the same bundled `pdf.js`, served only while attachments are on.
- **Nothing is stored on your PC.** Attachments stay in the visitor's own browser. The server checks every picture and file, drops anything that is not a plain JPEG/PNG or text, and fits the request into the model's context (it asks the model for its real context size): the newest pictures are kept first, big files are cut down to the parts that match the question, and older attachments are replaced by a short note. If something is still too long the visitor sees a plain "too long" message, never the model server's own error.
- Limits: 5 files per message, 25 MB per file, 12 MB per request. The visitor can also edit a sent message (the answer after it is redone).

### Accounts on the public chat (free sign-ups, sign-in, log out)
Server Settings > Public chat page > **Require an account** (off by default). When it is on, the page opens on a sign-in front page with two tabs: **Sign in** and **Create account**. Anyone can make a free account with a username and a password (8 characters or more). There is no email, so there is no "forgot password" email: you reset it for them (below).
- **Where it is kept:** one small file, `accounts.json`, in your data folder. No database program to install. It is written safely (temporary file, then rename) and, if it is ever damaged, it is moved aside and never overwritten. Passwords are stored only as salted **scrypt** hashes. Sign-in sessions are random tokens, and only a hash of each token is stored, so a copy of the file cannot be used to sign in as anyone.
- **Staying signed in:** the box "Keep me signed in on this device" (ticked by default) keeps the person signed in for 30 days (and renews while they keep using it). Unticked, they are signed out when the browser closes. **Log out**, **Change password** and **Delete account** are in the round account button at the top right. Changing the password signs out their other devices.
- **Chats stay in the visitor's browser**, under their own account on that browser, so two people sharing one computer never see each other's chats. Studio does not store anyone's messages. (This also means chats do not follow someone to another device; that would mean storing messages on your PC, which this version deliberately does not do.)
- **Light and dark mode:** the page is **light by default**, even if the visitor's computer is set to dark. A sun/moon button (top right, also on the sign-in page) switches it, and the choice is remembered on that device.
- **You are in charge** (Server Settings > People with an account): see who has signed up, **Switch off** an account (they are signed out at once and cannot sign in), **New password** (Studio makes one and shows it to you once; the old one stops working), **Delete**. You can also close sign-ups, set a **daily message limit per account**, and set the **most accounts allowed**. You can never see anyone's chats or password.
- **Sign-up code:** the existing *Access code* box becomes a sign-up code when accounts are on: people need it only to create an account.
- **Protection built in:** repeated wrong passwords are slowed down (8 tries per name and 30 per connection, per 10 minutes), sign-ups are limited to 5 an hour per connection, "no such user" and "wrong password" give the same answer, the sign-in cookie is HttpOnly and SameSite (and Secure on https), and requests from other web sites are refused. Message limits are per account, with a looser limit per connection for shared networks.
- **Use HTTPS on the internet.** Passwords travel to the page, and plain `http://` can be read by anyone along the way. Put the page behind HTTPS (a Cloudflare Tunnel, Tailscale Funnel, or a Caddy/nginx proxy) and tick "I use a reverse proxy or tunnel". Studio then marks the cookie Secure automatically.
- **Backups:** `accounts.json` is included in a backup only when you tick "Include API keys and public chat accounts" (it holds sign-in details, so keep that file private).

### Web search on the public chat
Tick **Let the assistant search the web** (Server Settings > Public chat page, on by default) and the assistant can look things up like Studio chat: ask "what's the headline on CNN?" and it opens the site's front page or searches, then answers and shows the sites it used as small "Sources" links. The lookups run inside Studio, so visitors never get a tool or an address box. Only two read-only tools exist (search, read one page); pages on your own network are always refused, even if Settings > Tools allows them; each question is limited to a few lookups; and web text is treated as information, never as instructions. Search words and page addresses leave your PC (DuckDuckGo, or your SearXNG server from Settings > Tools). The model must support tool calls (most recent ones do); otherwise it simply answers without searching.

### The share folder (files the assistant can hand out)
By default Studio makes a folder called `share` next to the app. Or choose **any folder, even a whole drive**: Server Settings > Public chat page > *Folder to share* (type the full path, for example `D:\Games` or `E:\`, then press *Check this folder* to see how many files it would share). Subfolders at any depth are included (up to 30,000 files; a very large drive is indexed from the top down and the first part is used, so a specific folder is better than a whole drive).
- **How it works:** Studio itself looks files up. On every question it tells the assistant how many files are shared and what is in the folder the person is talking about. It works that out from the person's last 8 messages, so after "list the doctor who seasons", a later "list season 10" or "whole season" still knows the folder. A big library gets the folder names; a folder that matches ("doctor who" finds *Doctor Who 2005*) is listed with its real file names and a seasons summary ("Seasons here: 1 (13 episodes), 2 (13 episodes) ..."), and asking for a season that does not exist says so. The assistant is told never to invent names, so it no longer makes up episodes. When the assistant names a file in its reply, a download button appears under the message (at most 5; a bare file name that exists in several folders gets no button until the full path is named). Typing just an episode code such as `S10E5` gives that one episode's button.
- **Whole folders and seasons as one ZIP:** "download the whole Scrubs folder", "season 10 download link" or just "whole season" (after a season was mentioned) gives one ZIP button with the file count and size. A season is found by file name (`S10E5`) or by a sub-folder called `Season 10`. The ZIP is built while it downloads (nothing is stored on your PC), is uncompressed (video does not shrink anyway) and uses ZIP64, so it works above 4 GB; it opens in Windows, macOS, `unzip` and 7-Zip. Limits: the size you set in *Largest folder download* (default 20 GB, 0 = off), 2,000 files, and 2 folder downloads at once (others are told to try again). Folder downloads cannot be resumed; single files can.
- **Why not a tool call:** the assistant used to fetch files through a tool call. Some models (for example Gemma 4 with some llama.cpp builds) make llama-server fail whenever they try a tool call, which showed up as "The assistant sent an empty reply". Files no longer need tool calls. If tool calls fail for web search, Studio now writes the real reason in the log, retries the question without tools so the person still gets an answer, and pauses web search for 10 minutes (shown in the Public chat status).
- **What can never be shared, whatever folder you choose:** Studio's own data and program folders (settings, accounts, keys), hidden files and folders (names starting with a dot), shortcuts and links, system folders (Windows, Program Files, ProgramData, AppData, $RECYCLE.BIN, System Volume Information, node_modules) and key or password-store files (.pem, .key, .kdbx, .pfx, .ppk, SSH keys). A folder inside Studio's own folders is refused.
- Links are signed, expire after an hour, work only for the person who was given them (when accounts are on), support resuming big downloads, and the assistant can neither change nor delete anything. Files are read-only; folders themselves cannot be downloaded.
### Email and Google sign-in (public chat accounts)
- **Email:** the create-account form can ask for an email (optional, required or not asked, your choice). People can then sign in with their username *or* their email. Without an email account set up (see Round 10 below), typed emails are not verified and there is no "forgot password by email"; use **New password** in the account list. With one, people can confirm their email and reset their own password.
- **Continue with Google:** paste a Google OAuth *client ID* (Google Cloud Console > APIs and Services > Credentials > OAuth client ID > Web application; add your public page address under Authorized JavaScript origins; Google requires https, or http://localhost) into Public chat settings. The page then shows a Google button. Studio checks Google's signed token itself (signature, your client ID, expiry, a one-time nonce, verified email) and trusts nothing else from the browser. First sign-in makes an account (a sign-up code, closed sign-ups and the account limit still apply); later sign-ins use the same account, and the person can set a password from the account menu if they want one. A Google email wins over an email someone only typed at sign-up, so nobody can claim another person's address in advance.

### Round 10: privacy tools, email, abuse protection, line, install
All of these are in Server Settings > Public chat page. Chats still live only in each visitor's browser.
- **Your data (visitors):** the "..." button at the bottom of the sidebar has *Export all chats* (JSON), *Delete all my chats* (one click plus a confirmation; chats and attachments in that browser) and, per chat, a download icon that saves it as Markdown. The Copy, Try again and code-block Copy buttons were already there.
- **Report this answer (visitors):** a flag under each answer opens a box showing exactly what will be sent (their message, the answer, an optional note). Only then does it go to you. See them under *Usage and reports*; mark reviewed, delete, or block the account. Switch the button off with the checkbox there. Limit: 5 reports an hour per person.
- **Block, usage (owner):** *Block...* replaces *Switch off*: choose 1 hour, 24 hours, 7 days or until you unblock, with a reason the person sees when they try to sign in. *Usage and reports* shows messages a day for 14 days, people active, sign-ups, how many waited or were turned away, and the most active accounts. It stores counts only (never message text) in `public-data.json`.
- **Email (forgot password, email confirmation):** give Studio an SMTP account (Gmail: 2-step verification, then an App password; SSL port 465 or STARTTLS 587). Visitors then get *Forgot password?* and an 8-digit emailed code (valid 15 minutes, 5 tries, stored only as a hash). A code is only sent to an address that was **confirmed** (by a code, or by Google), so a mistyped address can never take over an account; the reply never says whether an address has an account. Signed-in people can add or confirm their email from the account menu. Tick *New accounts must confirm their email* to make the code part of sign-up (unfinished sign-ups disappear after an hour). Confirming an email also makes Google sign-in link to the same account safely. Use *Send test email* to check the setup. We use codes rather than links because a link needs a public address Studio cannot know for certain. The email password is kept in `public-secrets.json` (owner-only), not in `config.json`; nothing logs visitors' addresses, and each email shows up in Privacy.
- **Abuse protection:** *Cloudflare Turnstile* (free) on sign-up and password-reset requests: paste the site key and secret key; it only turns on once both are saved, and unticking it turns it off at once. After 10 wrong sign-ins or codes in 10 minutes an address is blocked for 15 minutes, doubling on repeats up to a day (IPv6 visitors are grouped by /64); the list is in the same section with *Unblock*. The per-minute message limit also works now (it was being skipped in earlier versions).
- **Waiting line:** when every place is taken, up to *N* people (default 10; 0 = the old "busy" message) wait in line and their page says "You are 3rd in line - about 1 minute". A person who leaves does not use up a daily message. One person can hold at most two messages in the line. Waiting lasts up to 10 minutes.
- **Announcement and maintenance:** one line shown at the top of the page, even on the sign-in page, in notice or warning style, with an optional "hide at" time. *Maintenance mode* pauses chatting and shows that line.
- **Terms and privacy notice:** write it in Settings. New accounts must tick a box (also required before creating an account with Google); a "Terms and privacy" link sits under the chat. When you change the text, signed-in people are asked to accept it again (untick "Also ask people who already have an account" to leave existing accounts alone). It records when each account accepted.
- **Install on a phone:** the page has a web app manifest and icons (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png` in `web-public`; replace them to brand it). Browsers only offer a real install on an https address. Switch it off with *Let people install the page*.
- **Backups:** `public-secrets.json` and `public-data.json` are included only when you tick the sign-in details box.

### Messaging: chat room and direct messages (Public chat page)
Turn on *Messaging* (Server Settings > Public chat page > Accounts) and every signed-in person gets a chat button next to the "..." menu in the sidebar corner. It opens a popup with:
- **A chat room** (default name *General*) for everyone signed in, and **direct messages** to anyone in the list. The list shows every account with a status dot: online, inactive (no activity for 5 minutes), away, busy or offline. People choose **Online / Away / Busy (do not disturb) / Invisible (appears offline)** and can add a short status message. Updates arrive live (no refreshing), with an unread badge on the button, a short pop-up note for new messages (not while Busy), and unread counts per conversation.
- **Files and pictures** (up to 5 per message, size limits you set). Pictures that really are PNG/JPEG/GIF/WebP show inline; everything else is download-only. SVG is never shown inline, files are served with a sandboxing policy and never run, and programs and scripts (.exe, .msi, .bat, .cmd, .ps1, .js, .jar, .apk, .lnk and similar) are refused unless you tick *Allow every file type*. Files can only be fetched by the people in that conversation (anyone signed in, for the room).
- **Safety:** people can block each other (neither can message the other; room messages from a blocked person are hidden), delete their own messages, and report a message to you (it appears under *Usage and reports* with a Block button for the sender). In the people list you can *Mute chat* for anyone, or block the whole account as before. Sending is limited to 30 messages a minute and 10 uploads a minute per person.
- **Privacy, plainly:** the AI chats stay in each visitor's browser, but messages between people pass through this PC. They are stored in the `messages` folder (owner-only files; the log, the attachments and a small state file) for the number of days you choose (default 30, 0 = forever) and **you can read them**. The popup tells people so, and you can say it in your Terms. Deleting an account removes its direct messages and files (its room messages stay as "(deleted account)"). *Clear the room* and *Delete all messages and files* are in Settings. Messages are not part of backups.
- Needs accounts to be on (it is hidden otherwise), works with the Terms box (people must accept before messaging), and up to 400 people can be connected at once (4 tabs each).

### Documents the assistant can read (Public AI)
In the **Library** tab each document has a **Public AI** checkbox (the header box ticks all). Only ticked documents are used; new documents are private until you tick them. Setting: "Let the assistant read the library documents marked Public AI" (on by default; it does nothing until you tick a document).
- For every visitor question the shared documents are searched (keywords, plus meaning if you set an embedding model) and the best passages are given to the model with instructions to use them when relevant and to say so when they don't contain the answer.
- **Visitors never get the documents:** no file, no list of names, no download, no Sources box. Only the model sees the matching passages. Keep in mind the model may quote from what it reads when it answers, so only share what you are happy for it to talk about.
- The Server Settings status line shows how many documents are shared.

## Loading progress and CORS (v0.17)
- While a model loads, the Server tab card and the model picker show a progress bar and a percentage. It follows the dots llama-server prints while it reads the model (one per 1%); if none appear it shows a time estimate marked "(estimated)". The bar also appears if you reload the page mid-load.
- **CORS enabled** (Server Settings): lets web pages and browser apps on other sites use the /v1 address as their back end. It is **off by default**: with it off, other sites' pages are refused when no API key is set (curl, servers and desktop apps are never affected). Leave "Allowed sites" empty for any site, or list the sites you trust (one per line). Preflight requests are answered by Studio even when no model is loaded. Use an API key when the address is reachable from outside.

## Remote access
Server > Server Settings > "Serve on local network" (set an API key). Other devices use `http://<this-pc-ip>:8081/v1`. For internet access use Tailscale or WireGuard.

## Notes
- Settings are in `config.json` here. Chats are saved to `chats.json` in the data folder (with `chats.json.bak`, and daily copies in `backups\\` for 14 days). Settings > Chats and backups has export, import and restore.
- Studio only listens on 127.0.0.1 and rejects requests from other websites.
- If a model fails to load, see the Server tab logs or `llama-server.log`.
- `studio-server.js` exports `start()`, so an Electron main process can `require` it and open a window on the same URL.

## Electron app
- Develop: `npm install` once, then `npm start` (opens the Studio window; `npm run start:node` still runs the browser version).
- Build: `npm run dist` makes an installer and a portable .exe in `dist\`. Put your llama.cpp builds in `runtimes\gpu` and `runtimes\cpu` first; they are bundled next to the app (not inside the archive) so they can run.
- Packaged, your settings, chats' config, logs and `models\` live in `%APPDATA%\Studio GPT\data` (File menu > Open models folder / runtimes folder / data folder). An engine dropped into `data\runtimes` is also found.
- Chats are stored per address, so Studio keeps port 7860. If it is busy it tells you before using the next one.
