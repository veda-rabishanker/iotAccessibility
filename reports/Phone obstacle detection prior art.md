# Phone-based obstacle detection: what already exists, and what it means for Strider (2026-12-02)

The question: are there apps that detect obstacles for blind walkers on a phone, work reliably, and fit Strider? Short answer: **nothing is proven reliable in everyday outdoor use**, but the best-evidenced systems share two design choices that Strider currently doesn't make.

1. **The phone is worn on the chest, and its own camera and sensors are used.** There is no separate camera.
2. **They measure geometry (distance, walkable ground) rather than relying on naming objects.**

## What exists

| System | How it works | Evidence | Fit for Strider |
|---|---|---|---|
| **Mobilio** (Harvard, *Nature Biomedical Engineering*, Aug 2026) | iPhone **worn on the chest**: camera, motion sensors, GPS and LiDAR. A segmentation model finds **walkable surfaces** (sidewalk, crosswalk, road, curb); directional audio through open-ear headphones; used **with a cane** | 14 participants (9 blind, 5 low vision): **~41% fewer obstacle contacts** than Google Maps + cane on an indoor course, but **~17% slower** there; the outdoor route was reported 13% faster. Fails on road-like sidewalks, worn crosswalk paint, snow and motion blur. Code reportedly public (`Harvard-Slade-Lab/Mobilio`) | Closest match to Strider's goal, and the only one with a controlled trial. Read the code before building more |
| **iPhone LiDAR apps** (Lidar Eyes, Obstacle Detector – For Blind, LiDAR Cane, Blind Radar, White Cane) | Phone on a chest mount or lanyard; LiDAR distance (up to ~3–5 m) turned into vibration or spatial audio. No object names | App-store descriptions and user reviews only. Pro iPhones only (12 Pro or later) | Shows the simplest thing that works: "something within X m, here." All say they don't replace the cane |
| **Apple Magnifier Detection Mode** | Camera + LiDAR + on-device ML: people (with distance), doors, furniture | Apple says **not to rely on it for navigation** or in risky situations | Situational awareness, not avoidance |
| **NOA by Biped** | Shoulder harness: ultra-wide cameras (170°, head to floor), its own computer and battery, spatial audio through bone-conduction headphones | One indoor study: users rated it more precise and safer than BuzzClip (ratings, not measured miss rates). Drops only from **30 cm**; Biped says to use the cane for smaller ones | Proof that a dedicated chest/shoulder device can work, with its own computer. Wide-angle view is a theme |
| **Seeing AI, Lookout, Envision** | Recognition: text, objects, scenes | Reviews and surveys: strong at recognition, **weak at real-time obstacle avoidance** while walking | Not the problem Strider solves |

## What it means for Strider

1. **Lead with geometry, add names second.** In our replay of two outdoor walks (10 min of ADVIO footage, this repo's live chain), the detector produced only **75 static-obstacle boxes** at the live threshold. The **5 depth cues** were all real obstacles the detector had missed. Mobilio and the LiDAR apps don't rely on naming things at all. Strider's order should be: "something is in your path at this height", then "it's a pole" when the detector is sure.
2. **A chest-worn iPhone could replace the ESP32 collar camera.** (Considered and rejected on 2026-12-02: the collar camera stays because it is lighter. Kept here for the record.) It would remove:
   - Wi-Fi, the hotspot, the setup page and the BLE setup spec, and the one-viewer stream limit
   - the camera's 10 fps at 640×480
   - guessing the camera tilt from walking (the phone's accelerometer gives it directly)
   - the tracker's camera-sway problem: the phone's gyroscope measures exactly how the camera turned between frames

   On a Pro iPhone it also adds **LiDAR metric depth** in place of relative-depth guesswork, and an **ultra-wide lens** that sees head-height overhangs the collar camera misses within 1.5 m. Costs:
   - veer detection is tuned for a trouser pocket and needs re-testing on the chest
   - the phone's battery and heat with the camera and models running
   - a chest mount the user must wear
   - LiDAR only on Pro models, so a camera-only fallback is still needed
   - the course may require the ESP32 hardware
3. **Expect help, not safety.** The best trial cut contacts by about 41% with a cane, and walkers were slower. Measure Strider the same way: obstacle contacts and walking time, **with the cane, with and without Strider**, on a fixed course.

## Sources

- [Mobilio, *Nature Biomedical Engineering* (2026)](https://www.nature.com/articles/s41551-026-01772-x); [Harvard SEAS news](https://seas.harvard.edu/news/smartphone-navigation-app-people-blindness-and-low-vision); [Nature Asia press release](https://www.natureasia.com/en/info/press-releases/detail/9426)
- [Apple: Magnifier Detection Mode](https://support.apple.com/en-mn/guide/iphone/iph32deb9296/ios); [Detect furniture with Magnifier](https://support.apple.com/en-za/guide/iphone/iph5eb95da53/ios)
- LiDAR apps: [Lidar Eyes](https://apps.apple.com/app/id1667147843), [Obstacle Detector – For Blind (AppleVis)](https://www.applevis.com/apps/ios/navigation/obstacle-detector-professional), [LiDAR Cane](https://apps.apple.com/app/id6787440489), [Blind Radar](https://apps.apple.com/mx/app/blind-radar/id6746631543), [White Cane – Obstacle Detector](https://apps.apple.com/app/id6461118479)
- NOA: [Biped FAQ](https://www.biped.ai/au/faq/); [AppleVis discussion](https://www.applevis.com/forum/assistive-technology/bipedai-smart-copilot-blind-visually-impaired); [Dezeen (2022)](https://www.dezeen.com/2022/01/14/biped-smart-harness-visually-impaired-obstacles-ces-2022/amp/); [BuzzClip vs NOA study (medRxiv 2025)](https://www.medrxiv.org/content/10.1101/2025.02.20.25322389.full.pdf)
- Recognition apps' limits: [survey, arXiv 2611.00671](https://arxiv.org/pdf/2611.00671); [arXiv 2504.20976](https://ar5iv.labs.arxiv.org/html/2504.20976)
- Chest-worn phone, earlier work: [Tapu et al., ICCV workshops 2013](https://openaccess.thecvf.com/content_iccv_workshops_2013/W16/papers/Tapu_A_Smartphone-Based_Obstacle_2013_ICCV_paper.pdf); [sensor-based assistive devices review (2017)](https://pmc.ncbi.nlm.nih.gov/articles/PMC5375851/)
