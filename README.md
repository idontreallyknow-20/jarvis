# JARVIS

A holographic AI voice assistant with a memory you can see. Talk to it, hear it answer, and watch every exchange become a glowing node in a live memory graph.

**Live:** https://idontreallyknow-20.github.io/jarvis · **About:** https://idontreallyknow-20.github.io/jarvis/about

- **Demo:** with no bridge, no key and no saved memories, the page opens on made-up sample memories. What you say is added and linked by the real rules, and answers come from a word search. No AI model is used and nothing is saved.
- **Talk mode:** speak or type, JARVIS answers out loud. It thinks with your Claude Pro/Max subscription through a small local bridge (no API key), or with an Anthropic API key if you have one.
- **Build mode:** say a change and the bridge runs Claude Code headless to edit files in a project on your machine.
- **Memory:** messages are saved in your browser and drawn as a 3D graph. Memories that share topic words are joined. Tap one to read it and see why it's linked. Press **M** to search, read or delete them.

No build step, no frameworks, no dependencies. The 3D view is hand-written WebGL2, with a still 2D version for browsers without it.

```
public/          static site (deploys as-is)
  index.html     the app page
  memory.js      topic words and linking rules, used by the demo and the real thing
  graph.js       draws the graph (the comment at the top says what each mark means)
  demo.js        sample memories and the word search
  app.js         voice, bridge, API key, saving, panels
  site.css       colours and type; app.css is the app screen
  about.html     project page
  404.html
  fonts/         Archivo, SIL Open Font License
bridge/
  server.mjs     local bridge for Talk and Build (run on your machine)
```

## Run it

Needs Node 18+ and [Claude Code](https://claude.com/claude-code) logged in with your Claude subscription.

```bash
node bridge/server.mjs                     # start JARVIS's brain on http://127.0.0.1:8787
npx serve public                           # or: cd public && python3 -m http.server 5173
```

Open the page, press **Connect Claude**, then **Connect**. Press **Space** (or tap the dial) and talk. Chrome and Edge have the best speech support; other browsers can type.

Bridge options (all optional environment variables):

| Variable | Default | What it does |
| --- | --- | --- |
| `PROJECT_DIR` | current directory | Folder Build mode edits. Keep it in git. |
| `PORT` | `8787` | Bridge port |
| `JARVIS_MODEL` | `claude-opus-5-6` | Model for Build mode (falls back to `opus`) |
| `ALLOWED_ORIGINS` | none | Extra sites allowed to call the bridge, comma separated, e.g. your own hosted copy |

Prefer an API key? Press **Connect Claude** and paste one. Talk mode then calls the API straight from your browser and doesn't need the bridge.

## Deploy

`public/` is a static site. On Vercel, set the project **Root Directory** to `public` (no build command). `public/vercel.json` adds clean URLs and security headers.

The hosted page can still reach your local bridge because the request comes from your own browser on your own machine.

## Security

- The bridge binds to `127.0.0.1`, rejects any Host that isn't localhost, and only answers pages from localhost, the hosted site, or `ALLOWED_ORIGINS`. Other websites can't drive it through your browser. Never expose it to the internet.
- Build mode can only Read/Edit/Write files. To allow shell commands, flip the marked `ALLOWED_TOOLS` line in `bridge/server.mjs`, and only for a trusted repo.
- An API key (if you use one) lives only in your browser's localStorage. Use a scoped key.

## Keys

| Action | Key |
| --- | --- |
| Start / stop listening | Space, or tap the dial |
| Memory panel | M |
| Close / stop speaking | Esc |
| Turn the graph (when focused) | Arrow keys, + and - to zoom, 0 to reset |

---

Built by [Joseph Leung](https://idontreallyknow-20.github.io/).
