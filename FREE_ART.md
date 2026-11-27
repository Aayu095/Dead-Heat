# FREE_ART.md — Free horse sprite assets for DEAD HEAT

Checked: 2026-11-21. Rule applied: **$0 only** — nothing paid is recommended as an option.
"Downloaded" = files are in hand under `~/workspace/dead-heat/assets-candidates/` and were opened and verified.
"Link only" = the pack is free, but its download sits behind itch.io's interactive download flow, which cannot be completed by a text fetch; it needs one manual click-through in a browser (no account or payment needed for the free / name-your-price ones).

## Verdict up front

- **Best same-day Phaser test: [LPC] Horses (candidate 2).** It is the only candidate whose files are downloaded *and* whose gallop was verified frame-by-frame: a real **11-frame gallop**, 5 coat colours, transparent RGBA sheets. License is CC-BY 3.0 — one attribution line, recorded below.
- **Best quality upgrade: Onfe (candidate 1)** — 9 coats, gallop, and a rider version, now free. But its gallop frame count is not published anywhere and the files could not be pulled without the itch download click, so its gallop smoothness is unverified.
- **Smoothest motion of all: the CC0 Muybridge silhouette (candidate 3)** — 12 photographic frames — but it is a black silhouette with the rider baked in. Usable as a deliberate art style, or as the motion reference for self-drawn sprites.

No free pack matches a paid pack's full package (smooth gallop + many coats + rider) in one download. Each free candidate trades something off — see the fallback section at the end.

---

## Ranked candidates

### 1. Onfe — "Horse Sprite With Rider Asset Pack" (quality pick, link only)
- **Page:** https://onfe.itch.io/horse-sprite-with-rider-asset-pack
- **Price: $0 — confirmed free.** Older devlogs priced it $3 (horse-only) / $5 (full), but the devlog dated 2024-03-23, "Horse Sprite With Rider Asset Pack is now free!", says the author made it free. The earlier ART_SHORTLIST's "paid" status is outdated.
- **License (page terms):** personal and commercial game use OK; edits allowed; **credit to Onfe is required** ("please remember to give me credit"). Credit line to ship: `Horse sprites by Onfe — https://onfe.itch.io/horse-sprite-with-rider-asset-pack`
- **Sprite size:** horse & riding 80×64 px; leading 100×96; jump 80×82; rearing 88×66.
- **Animations:** grazing (left/right only), idle (eye-blink), walk, trot, **gallop**, jump — in 4 directions; riding variants with the same set (grazing, idle, walk, trot, gallop) plus jump and rearing packs.
- **Frame counts: NOT STATED anywhere on the page — unresolved.** This is the one real unknown.
- **Coats: 9** — full black, full brown, full white, paint black / brown / beige, black / brown / beige with white socks. Saddle/bridle variants included.
- **Style:** clean pixel art, RPG-mount look.
- **Racing quality note:** on paper the best fit for DEAD HEAT (gallop + rider + enough coats for a full field). Risk: unknown gallop frame count — if it is 4 frames it will look steppy at race speed; the 4-direction RPG framing also means the side view is one row of a larger sheet. Grab it first when a browser is available and judge the gallop directly.
- **Download:** not completed (itch interactive flow). Link only.

### 2. [LPC] Horses by bluecarrot16 — OpenGameArt (BEST IN-HAND PICK — downloaded & verified)
- **Page:** https://opengameart.org/content/lpc-horses
- **Price: $0.**
- **License:** offered under CC-BY 3.0 / CC-BY-SA 3.0 / GPL 3.0 / GPL 2.0 / OGA-BY 3.0 — **we elect CC-BY 3.0**. Exact attribution notice from the page, to ship in the game's credits:
  `"[LPC] Horses" Artist: bluecarrot16 License: CC-BY 3.0 / GPL 3.0 / GPL 2.0 / OGA-BY 3.0. Please link to opengameart: http://opengameart.org/content/lpc-horses`
- **Sprite size:** sheets are 512×2560 px, **128×128 px cells** (4 cols × 20 rows), RGBA with real transparency.
- **Animations (verified in the downloaded sheets):** walk 4f, eating 4f, **gallop 4f** (both side directions; e.g. row index 1 = west), and an **11-frame gallop** in the bottom block of the sheet (east verified frame-by-frame across rows 16–18; west in the rows just above). Author's stated timings: 4f gallop 100 ms/frame, 11f gallop 50 ms/frame. Animations exist in all 4 directions; only the side rows matter for DEAD HEAT.
- **Coats: 5** — brown, black, gray, golden, white (one sheet each; all 5 downloaded).
- **Style:** Liberated Pixel Cup pixel art — tidy, slightly RPG-ish, riderless.
- **Racing quality note:** the 11-frame gallop has proper extended and gathered poses and is the smoothest *pixel* gallop available free. Two honest caveats: (a) no rider/jockey — Dead Heat either races riderless or adds a simple jockey sprite on top; (b) the LPC look reads "cozy RPG", not "racecourse" — palette/saddle edits may be needed to sell racing.
- **Downloaded:** `assets-candidates/lpc-horses-ccby/horse-{brown,black,gray,golden,white}.png` — each 512×2560 RGBA, ~37.9 KB, matching the size stated on the page. (An earlier 192×340 partial sheet sits in `assets-candidates/_downloads/lpc-horses-cc-by.png` — superseded, do not use.)

### 3. "Galloping horse" by scl — OpenGameArt (smoothest motion, silhouette only — downloaded & verified)
- **Page:** https://opengameart.org/content/galloping-horse
- **Price: $0. License: CC0** — no attribution required. (Traced from Eadweard Muybridge's 1878 "Sallie Gardner" photo sequence, itself public domain.)
- **Format:** 12 individual frames, `horse1.png`–`horse12.png`, each ~182×116 px, RGBA with real transparency.
- **Animations:** the 12-frame gallop cycle only. **Coats: 1** — black silhouette (horse + rider as one silhouette).
- **Style:** photographic silhouette — anatomically true motion, zero colour/detail.
- **Racing quality note:** frame-for-frame the truest gallop in this whole list — nothing else moves this well. But every horse is the same black silhouette with a 19th-century rider posture; it only works if DEAD HEAT leans into a silhouette art direction (which could actually look striking: coloured silks painted over the silhouette per horse is a cheap fix — tinting silhouettes by team colour is trivial in Phaser).
- **Downloaded:** `assets-candidates/galloping-horse-cc0/horse1..12.png` (from runninghorse.zip, 26,789 bytes).

### 4. Admurin — "Pixel Character - Rider" (link only)
- **Page:** https://admurin.itch.io/pixel-character-horse-rider
- **Price: $0** — the author's own Legacy pack page says "download the Rider class for free"; no minimum price on the page.
- **License (page terms):** use in any game project, personal or commercial; modify allowed; **credit not required** (appreciated — link the itch profile if given); do NOT resell/redistribute as a game asset; no NFT use; no AI training.
- **Sprite size:** 64×64 px cells, PNG, 80 frames total. Layers are separate: rider / horse / leash.
- **Animations:** idle 6f, **run 6f**, stop 6f, raise 10f, mount on 6f, mount off 6f (×2 directions).
- **Coats/variants: 2 horse types** — one plain, one fully armoured (the previews show red barding/armour). Note the author states the horse run cycle itself was not drawn by him (sourced), though it ships under the pack's terms above.
- **Style:** chunky fantasy pixel art, armoured-warhorse look.
- **Racing quality note:** 6-frame run is serviceable, and separate rider/horse layers are handy, but the look is medieval armour, not racing silks — would need recolour/edit work. Middle of the pack.
- **Download:** not completed (itch flow). Link only.

### 5. "Animated Horse" by ScratchIO — OpenGameArt (downloaded & verified)
- **Page:** https://opengameart.org/content/animated-horse
- **Price: $0. License: CC0** — no attribution needed.
- **Format:** 4 strips of **60×33 px frames**: `Horse_Run.png` 360×33 = **run 6f**, `Horse_Walk.png` 480×33 = walk 8f, `Horse_Idle.png` 780×33 = idle 13f, `Horse_Eat.png` 720×33 = eat 12f.
- **Coats: 1** (brown). **Style:** small, chunky, cute pixel art.
- **Racing quality note:** honest assessment — the 6-frame run reads fine at small size, but 60×33 is tiny and the style is "cozy farm", not racing. Fine for a same-day prototype or a placeholder while the art direction is decided; not a final-race look.
- **Tech caveat:** the PNGs are palette (P-mode); transparency rides on a palette index — verify alpha in Phaser on first load (worst case, one conversion pass fixes it).
- **Downloaded:** `assets-candidates/animated-horse-cc0/Horse/Horse_{Run,Walk,Idle,Eat}.png` (from Horse.zip, 5,910 bytes).

### 6. Backups (all $0, all verified or page-checked)

- **"pixel horse" by alizard — OpenGameArt, CC0** (no attribution needed). https://opengameart.org/content/pixel-horse
  Run cycle **5 frames at 82×66**, idle 7f, idle-smack 4f; 1 brown coat; simple pixel style. **Downloaded:** `assets-candidates/pixel-horse-alizard-cc0/` — run cycle is RGBA/transparent (verified, decent run poses); note the two idle strips are RGB with **no alpha channel**, so only the run cycle is drop-in ready.
- **"Medieval Pixel knight and horse" by AnGav — itch, name-your-own-price ($0 allowed)**. https://kiendko.itch.io/medieval-pixel-knight
  48×48 sprites; horse idle 5f, walk 8f, **gallop 5f**, standing 10f. License on page: free and commercial projects OK, adaptation allowed, **credit not required** (appreciated), no resale of the assets. Only the knight + horse are the downloadable asset. Knight-on-horse look — thematically medieval, 5-frame gallop is on the steppy side. Link only (itch flow).
- **Gridwright Farm RPG — free version — itch, $0 file** (full pack is $9.99; only the free file is in scope). https://gridwrightstudio.itch.io/farm-rpg-asset-pack-16x16-pixel-art-all-in-one
  Free version includes a saddled bay horse with 2 rider characters and matched ride idle / walk / **run** animations (per-animation frame count not stated; the animals share an 18-frame set across idle/walk/run/eat/sleep). 16×16-tile art style, horse in ~32×32 cells, exports at 1x/2x/3x. **License: commercial games OK, do not resell the files, credit REQUIRED — `Art by Gridwright` with a link.** Honest note: tiny chibi farm horse; the "run" is a farm run, not a racing gallop. Last-resort backup. Link only (itch flow).
- **"Horse Pixel Art Animation" by Liza_and_Lemon — OpenGameArt, CC0** (page also shows an optional attribution notice naming "liza and lemon indie games"). https://opengameart.org/content/horse-pixel-art-animation
  15 horse frames at 32×32 RGBA + ~25 horseman frames. **Downloaded:** `assets-candidates/horse-pixel-art-animation-cc0/`. Honest note: 32×32 and minimal — too small/crude for the race view; listed only for completeness.

## Checked and rejected

- **PixSol "Pixel Art Horse Pack"** — PAID ($9.00, seen on sale at $5.40). Out under the free-only rule.
- **Seliel "Hardy Horse"** — PAID ($19.99). Out.
- **Kithfell Sampler (itch, free, commercial, no attribution)** — horse has only a 9-frame **walk**, no gallop/run. Not viable as the race animation.
- **whtdragon's RPG Maker running horses** — 4 frames, but the terms require owning RPG Maker MV (they are edits of MV stock sprites). Licensing not clean for a Phaser web game. Avoid.
- **CraftPix freebies** — no animated horse pack found. **Kenney.nl** — no suitable animated side-view horse/gallop pack found (only static or unrelated art).

## Download inventory (all verified by opening the files)

| Folder | Contents | Gallop/run verified |
|---|---|---|
| `assets-candidates/lpc-horses-ccby/` | 5 sheets (brown/black/gray/golden/white), 512×2560 RGBA | Yes — 4f gallop + 11f gallop in-sheet |
| `assets-candidates/galloping-horse-cc0/` | horse1–12.png, ~182×116 RGBA | Yes — 12f photographic gallop |
| `assets-candidates/animated-horse-cc0/Horse/` | Run/Walk/Idle/Eat strips, 60×33 frames | Yes — run 6f |
| `assets-candidates/pixel-horse-alizard-cc0/` | run (RGBA), idle + idle-smack (RGB, no alpha) | Yes — run 5f |
| `assets-candidates/horse-pixel-art-animation-cc0/` | 15 horse frames 32×32 + horseman frames | Frames present; quality minimal |
| `assets-candidates/_downloads/` | source zips + the superseded LPC partial sheet | — |

Not downloaded (itch interactive download flow; free, no account needed, one manual click-through): Onfe, Admurin Rider, Medieval Pixel knight and horse, Gridwright free version.

## Fallback — if no free gallop passes the visual bar

Plainly: **the free ceiling is LPC's 11-frame pixel gallop.** Nothing free combines a smooth gallop, many coats, *and* a rider in one pack — Onfe comes closest on features but its frame count is unpublished, and the smoothest motion (Muybridge) is a silhouette. If the visual gate rejects all of these, the remaining option is a **self-generated AI sprite sheet**.

Known risk, stated honestly: **frame-to-frame consistency.** AI generation drifts — coat colour, anatomy, leg counts and saddle position wander between frames, and a gallop cycle exposes every drift because the eye tracks the legs. Mitigations that actually help: (1) generate ONE strong side-view keyframe, then derive the cycle from the Muybridge CC0 frames (candidate 3) as pose reference / rotoscope base; (2) keep the horse at small on-screen size with motion (parallax track, dust, speed lines) doing the heavy lifting; (3) lock a limited palette and re-quantise every frame to it; (4) budget a manual cleanup pass on legs/hooves. Even with all four, expect the generated route to cost more hours than slicing LPC — which is why LPC is the test-first pick and generation is the fallback, not the plan.
