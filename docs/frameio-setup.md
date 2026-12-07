# Frame.io setup (once per team)

[← Smart Export guide](smart-export.md)

Smart Export uploads with the **Frame.io V4 API** (the legacy V2 API was switched off on 1 Dec 2026). V4 signs in with Adobe, so it needs one Adobe Developer Console project. Do this once with the Adobe ID that owns or belongs to the Frame.io account (today: **PURVAK's Account** on next.frame.io).

1. Open **developer.adobe.com/console** with that Adobe ID → **Create new project** → name it `UAI Smart Export`.
2. **Add API** → **Frame.io API** → choose **OAuth Web App** (user authentication).
3. Redirect fields:
   - Default redirect URI: `http://localhost:47321/frameio/callback`
   - Redirect URI pattern: `http://localhost:47321/.*`
4. Save. Open the credential and copy the **Client ID** and **Client secret**.
5. Premiere → **Window › Extensions › UAI Smart Export** → **Deliver** → **Frame.io**: paste both → **Connect** → sign in with Adobe in the browser → back in the panel, pick the **Project** and **Folder**.

The Client ID, secret and sign-in are kept only on that Mac (`~/Library/Application Support/UAI Smart Export/frameio.json`, readable by you only), never in GitHub. Each editor's Mac connects once with the same Client ID + secret; uploads then appear in Frame.io under the Adobe ID that signed in. The sign-in renews itself; if it ever expires the panel says **Connect again**.

**If the console refuses the `http://localhost` redirect:** tell Claude; the panel can switch to an HTTPS redirect.

## What a hand-off does
- Uploads each passed video (Master, 1.2x, Social) into the chosen folder.
- Same name already in that folder (file or version stack) → the upload goes **on top as the next version**; comments on older versions stay.
- Makes a **public share link** per video (comments + download on). A replaced video keeps its old link: the link now shows the version stack, latest on top.
- Copies all links (`name: link`, with `(v2)` etc. for new versions) to the clipboard, shows them per file with **Copy**, and adds them to the Asana hand-off prompt.
