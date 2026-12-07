<p align="center"><img src=".github/assets/banner.jpg" alt="UAI Premiere panels for the edit team" width="100%"></p>

<p align="center">
  <img src="https://img.shields.io/badge/Luma%20Cut-1.12.3-fa914f?style=flat-square" alt="Luma Cut 1.12.3">
  <img src="https://img.shields.io/badge/Smart%20Export-1.12.0-fa914f?style=flat-square" alt="Smart Export 1.12.0">
  <img src="https://img.shields.io/badge/Arena%20Hub-0.7.0-4f8cff?style=flat-square" alt="Arena Hub 0.7.0">
  <img src="https://img.shields.io/badge/Premiere%20MCP-1.31.0-3a3a3f?style=flat-square" alt="Premiere MCP 1.31.0">
  <img src="https://img.shields.io/badge/Premiere%20Pro-2020%2B-1c1c1e?style=flat-square" alt="Premiere Pro 2020+">
  <img src="https://img.shields.io/badge/macOS-only-1c1c1e?style=flat-square" alt="macOS">
</p>

<p align="center">
  Premiere Pro tools for the <b>UGENTIC × Soaring Media</b> edit team · macOS · Premiere Pro 2020+ (built and tested on 2027)
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#whats-new">What's new</a> ·
  <a href="#uai-luma-cut">Luma Cut</a> ·
  <a href="#uai-smart-export">Smart Export</a> ·
  <a href="#agentix-arena-hub">Arena Hub</a> ·
  <a href="#mcp-for-adobe-premiere-pro">Premiere MCP</a> ·
  <a href="../../issues/new/choose">Report a problem</a>
</p>

---

## The toolkit

| Tool | What it does | Where |
|---|---|---|
| **UAI Luma Cut** | Sets up an S-Log client: trims each clip's pauses, applies the house grade, builds the 8K / 4K, horizontal / vertical timelines, live grading and review. | this repo |
| **UAI Smart Export** | Exports every clip (colour grading) or every sequence / cut / marker range (normal edits) as its own H.264 file, checks each file automatically when Media Encoder finishes, and hands passed files off to Drive. | this repo |
| **Agentix Arena Hub** | Drop any file or link, offline auto captions you can edit, CapCut-style effects, smart adjustment layers and mattes. | [agentix-arena-hub](https://github.com/agentixclaude/agentix-arena-hub) |
| **Premiere MCP** | Lets Claude read and drive Premiere (timelines, clips, effects, exports). Team-tested version, one installer. | [`mcp/`](mcp/) |

## What's new
**Smart Export 1.12.0** · 2026-12-07 12:45
- **Export type picked from the folder** — AC#N = Agency Client, AI#/AS# = Normal + 1.2x, a #NNN client folder on a Studio drive = Clone Client, else Normal (change it per project; a warning shows when it differs)
- **Master + 1.2x** — Social and Review pack chips are gone. Normal exports of AI#/AS# series also get `Speed/<name>_1.2x.mp4` (voice pitch kept, checked). Clients never get 1.2x
- **Named after the raw file** — every export type: `C0020.mp4`; Normal uses the main video on the timeline
- **Simpler Settings** — 4 sections, only the current type's rules; one *If the file exists* choice; Reset all
- **Frame.io in Deliver** — same name = next version on top (link and comments kept); share links copied and added to the Asana hand-off. One-time setup: [Frame.io setup](docs/frameio-setup.md)

**Luma Cut 1.12.3** · 2026-12-04 12:30
- **No leftover engine runs** — when the watchdog or Stop ends a Claude run, the engine it started is stopped too (only that client's), so the fallback never works on the same clips twice
- **Clip files never half-written** — a stopped run can't leave a broken clip analysis that counts as done

**Luma Cut 1.12.2** · 2026-12-04 11:55
- **Claude Auto watchdog** — a hung Claude run stops by itself (10 min + 3 min a clip, or 15 min with no clip analysed) and the engine finishes the plan, so Start never stalls
- **Safer Auto** — Claude can only run the engine's Python on this Mac, plus read and write the plan file

**Luma Cut 1.12.1** · 2026-12-03 17:35
- **Phone verticals** — iPhone .MOV clips rotate +90 and come in right side up (Sony verticals unchanged)
- **Rec.709 / HDR and A001 clips** — no S-Log LUT or house grade: neutral Lumetri, flagged for Check light & colour

**Luma Cut 1.12.0** · 2026-12-03 14:00
- **Client folder follows the open project** — no more old client showing on a new client's project (#177)
- **Claude is the default** — Auto (Claude Code plans in the background, sequences build by themselves) or Manual (paste the prompt, press Build); Standalone is its own choice
- **One Start** — opens the project, checks duplicates, imports every RAW clip, starts proxies and Claude together
- **Tidy Project panel** — the RAW bin from Start is removed after Build when the sequences use the build's own clips
- **Client names** — `177_BrianHoughton` (sequences `177_BrianHoughton_8K_HZ` …)

**Smart Export 1.11.0** · 2026-12-02 11:30
- **AC rule** — every file 4K, same orientation, under **1.9 GB** (was 2 GB; a custom cap under 2 GB is kept)
- **Hardware encoding everywhere** — every preset is H.264 VBR 1-pass, the mode Media Encoder hardware-encodes. Fixes Normal export, whose CBR presets fell back to software encoding
- **QC: encoding check** — reads the Media Encoder log; a file encoded in software fails, hardware shows (HW)
- **Auto 1.96** (on by default) — a project that opens with another Viewer Gamma and no edits is set to 1.96 straight away: saved, backed up, rewritten, reopened (~10 s). Edited projects still get the banner. Works even though Premiere 27 unloads panels when the last project closes (a small helper finishes the job)

**Luma Cut 1.11.0** · 2026-11-27 15:20
- **Proxies, 3 at a time** — about 2.3× real time on the M1 Max (18 clips of 2.5 min: ~48 min → ~20 min)
- **When proxies start** — the moment you choose the client folder (Auto on): read straight from the Raw folder, before New project, Ask Claude or Build
- **Plan and Build while proxies run** — encoding keeps going in the background; the trim engine picks up each proxy that is ready (proxy ~2.5x faster to analyse than 8K) and uses the original for the rest
- **Attaching** — one quick pass by media path whenever Premiere is idle (never during Build or a grade), so every ready proxy lands on every clip that uses the file, then proxies on + project saved
- **Proxies status** — Proxies 5 of 18 made · 3 encoding (C0004 42%, CAM1-3956 10%, VG4108 77%); after: Proxies 18 of 18 ready · all attached

**Smart Export 1.10.0** · 2026-11-27 15:00
- **Compact layout** — tabs Export · QC · Deliver · About; Project type and What to export are two dropdowns in one row; size, naming, QC and review settings sit behind one Output line + the settings button
- **Client rule** — colour-grading folders without “AC”: 8K → 4K at 4.5–4.8 GB (≤ 200 Mbps), 4K stays 4K (≤ 90 Mbps, under 2 GB). AC folders keep every file under 2 GB
- **Auto QC** — each file is checked when Media Encoder finishes it: black/still frames at start and end, loudness (−14 ±1 LUFS on Normal export), duration = timeline, codec/frame/fps/size band; Go to problem; Mac notification
- **Naming + versions** — `{Project}_{Sequence}_{Clip}_{Ratio}_v{NN}`, next free version, never overwrites (colour grading keeps the clip name)
- **Outputs** — Master + Social (1080 wide, 8 Mbps, −14 LUFS) + Review pack (720p under 16 MB, contact sheet, cover PNG)
- **Export by markers** · **Preview gamma guard** (Viewer Gamma 1.96) · **Deliver** (passed files to Drive, QC report, Asana/Slack prompt for Claude)

**Luma Cut 1.9.1 · Smart Export 1.8.2** · 2026-11-25 18:40
- **Originals in every output** — stills, grade references and Check light & colour switch proxies off for the capture; Smart Export renders the original files (tested with a marked proxy). About › Proxies & output lists what uses which

**Luma Cut 1.9.0** · 2026-11-25 17:45
- **Proxies** — Build › Proxies: 1080p ProRes Proxy for every 4K–8K clip, attached and switched on. **Auto** (on by default) starts them the moment you choose the client folder, 3 at a time, alongside Ask Claude and Build. Exports still use the originals

**Luma Cut 1.8.2** · 2026-11-25 16:20
- **How to use** — About › How to use: the 8 steps from client folder to verified export. Same steps on GitHub: [Start a client](docs/how-to-start.md)

**Luma Cut 1.8.1** · 2026-11-25 13:45 — trim engine ignores spoken count-ins · **1.8.0** — face trim in Standalone, learned grade priors · **1.7.0** — Check light & colour

**Luma Cut 1.6.0** · 2026-11-24 15:08
- **About** — New updates: every version with its date, time and what changed
- **Undo / Redo** — Undo and Redo buttons in the header; Cmd+Z / Shift+Cmd+Z work inside the panel too (Premiere's own undo)

**Smart Export 1.8.1** · 2026-11-24 15:08
- **About** — New updates: every version with its date, time and what changed
- **Undo / Redo** — Undo and Redo buttons in the header; Cmd+Z / Shift+Cmd+Z work inside the panel too

Full history: About → New updates in each panel.

Arena Hub: see its [What's new](https://github.com/agentixclaude/agentix-arena-hub#whats-new).

## Install

Quit Premiere Pro, open **Terminal**, paste a line, press Return.

**Luma Cut + Smart Export + Arena Hub** (one line installs all three)
```bash
curl -fsSL https://raw.githubusercontent.com/agentixclaude/uai-premiere-panels/main/install.sh | bash
```
Only one of them: add `-s lumacut`, `-s export` or `-s arenahub` after `bash`.

**Premiere MCP (for Claude)**
```bash
curl -fsSL https://raw.githubusercontent.com/agentixclaude/uai-premiere-panels/main/mcp/install-mcp.sh | bash
```

Then open Premiere › **Window › Extensions** and pick the panel. Every panel updates itself: when a new version is out it shows **Update now**, then restart Premiere.

Needs a Mac, Premiere Pro 2020 or newer, Adobe Media Encoder (for Smart Export). ffmpeg is added automatically when Homebrew is installed.

---

## UAI Luma Cut

<table><tr>
<td width="34%" valign="top"><img src=".github/assets/luma-cut-grade.jpg" alt="UAI Luma Cut, Grade tab" width="100%"></td>
<td valign="top">

**Client setup in one press.** Choose the client folder (the one holding *Raw Data* and *Project File*), pick **Standalone** or **Claude**, press **Analyse and build**.

- **Build**: trims from the audio, applies the S-Log grade, makes `<Client>_8K_HZ / 8K_VER / 4K_HZ / 4K_VER` with IN/OUT markers; content-based duplicate check.
- **Grade**: all live, ⌘Z undoes. Over / under-exposure presets, Overall Lumetri, one-click green-screen removal, copy & paste a look. Scope: selected, sequence or all.
- **Review**: flagged clips, re-sync markers, save grade references, final check that feeds the learning.
- **About**: what changed in each version.

**New here? [Start a client in 13 steps →](docs/how-to-start.md)** · [Full Luma Cut guide →](docs/luma-cut.md)

</td></tr></table>

## UAI Smart Export

<table><tr>
<td width="34%" valign="top"><img src=".github/assets/smart-export.jpg" alt="UAI Smart Export" width="100%"></td>
<td valign="top">

**Every clip out as its own file, checked before it leaves.**

- **Export type** is picked from the folder: **Agency Client** (AC#N, every file under 1.9 GB), **Clone Client** (#NNN on a Studio drive, 8K → 4K at 4.5–4.8 GB, 4K under 2 GB) — one 4K file per enabled V1 clip, named after the clip, into **Final Output** — or **Normal**.
- **Normal export:** whole sequence, clips by cuts or markers named “Clip …”; match source, medium bitrate, versioned names.
- **QC** checks every file as soon as Media Encoder finishes. **1.2x** (Normal, AI#/AS# series): a pitch-kept copy made from the passed master.
- **Deliver** sends only passed files to Google Drive and/or **Frame.io** (same name = new version on top, share links copied) and prepares the Asana QC 1 / Slack hand-off for Claude.

[Full Smart Export guide →](docs/smart-export.md)

</td></tr></table>

## Agentix Arena Hub

<table><tr>
<td width="34%" valign="top"><img src=".github/assets/arena-hub.jpg" alt="Agentix Arena Hub, Text tab with Auto captions" width="100%"></td>
<td valign="top">

**The creative panel.** Lives in its own repo with its own guide: **[agentixclaude/agentix-arena-hub](https://github.com/agentixclaude/agentix-arena-hub)**.

- **Drop**: images, video, audio, folders, Drive / Dropbox links, YouTube, Instagram, TikTok… into `Assets/Drops`, converted so Premiere always plays them.
- **Text**: **Auto captions** transcribed on your Mac, offline; unsure words flagged to check, brand-word spelling fixes, placed as editable Graphics text or a caption track.
- **Effects**: 31 CapCut-style effects on Premiere 2027's new effects, with previews.
- **Tools**: adjustment layers and mattes over a section, never overwriting.

</td></tr></table>

## MCP for Adobe Premiere Pro

Lets Claude (Desktop or Code) work inside Premiere. It is the open-source [premiere-pro-mcp](https://github.com/leancoderkavy/premiere-pro-mcp) (MIT) at the version the team has tested; the installer sets up the server, its Premiere connector and Claude Desktop in one go. First prompt after installing: **"verify my Premiere connection"**. Rules and troubleshooting: [`mcp/README.md`](mcp/README.md).

---

## Help

- Something broke or looks wrong → **[Report a problem](../../issues/new/choose)** (pick the panel, add the version from its header and a screenshot).
- Idea for a tool → same page, **Request a feature**.
- Maintainers: [how updates, versions and new panels work](docs/maintainers.md).

<sub>Internal tools for the UGENTIC × Soaring Media team. The repo is public: never commit client footage, exports, project files, keys or passwords.</sub>
