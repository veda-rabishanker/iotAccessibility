# Veer detection and crossing announcement with phone inertial sensors and GPS (non-vision)

Research date: 2026-12-01. Budget-limited pass (about 18 tool calls). Some sources were only seen as abstracts or snippets; these are flagged "(abstract only)" or "(unverified)".

## 1. User-supplied sources (summaries)

### Takeaway
Of the three supplied sources, only Guth et al. 2017 measures veer in blind pedestrians. It is the best source of "how far off after N metres" numbers. Son & Weiland 2021/22 is a vision+IMU crossing aid, but its cue thresholds and timings can be reused. Werner et al. 2023 (HFES) is a 12-person blindfolded lab study in which most participants preferred vibrotactile alerts.

### Cited Findings
**Son & Weiland, "Wearable Crosswalk Navigation System for People With Visual Impairment", Frontiers in Electronics 2 (published 3 Mar 2022)** — [Frontiers](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)
- Hardware: head-mounted RealSense D435i, BNO055 IMU, Jetson Xavier, bone-conduction headphones; about 5.5 lb in total. Uses vision plus a prior LiDAR map, not GPS. GPS/compass alignment was *not* tested with blind users: "compass calibration was judged too demanding", and an AprilTag stood in for GPS.
- Alignment while waiting: "stay" if within **±13°** of the crosswalk direction, otherwise "rotate body left/right".
- Veer trigger: deviation **> 18°** (the threshold "varies with distance to the texture plate") **or** leaving the crosswalk stripes. Veer commands repeat every **5 s** until corrected. "Forward" repeats every 5 s. General cue spacing is about **4 s** to limit repetition.
- Verbal-cue pipeline latency was **1.5 s**, the largest item in the processing-time table after global pose (3.67 s).
- Crossing length was 14.57 m. With 3 legally blind participants, walking speed was 86–104% of preferred speed. Initial alignment was wrong in **5, 4 and 3 trials** for the three participants (out of 8, 6 and 6). One failure came from a user turning **right on "veer left"**, a left/right confusion of the verbal cue.
- Authors: noisy streets may mask cues, and they suggest adding vibrotactile feedback.

**Guth, Long, Kim et al., "Beaconing Signalization Substantially Reduces Blind Pedestrians' Veer on Snow-Covered Pavement", Transportation Research Record 2661:43–50 (2017)** — [PMC5753772](https://pmc.ncbi.nlm.nih.gov/articles/PMC5753772/)
- n=11 long-cane users (7 totally blind). Each aligned by putting their back against a table edge, then walked 72 ft (22 m, the width of a six-lane road). Deviation was measured at 12/36/72 ft.
- Absolute error **without beacon: 8.4 / 41.3 / 140.7** and **with beacon: 7.9 / 21.0 / 28.2** at 12 / 36 / 72 ft. The fetched summary labelled these values "ft", but they must be **inches**: the text says recordings were to the nearest inch, and 140.7 ft would exceed the walk length. In metres: **without beacon ≈ 0.21 m at 3.7 m, 1.05 m at 11 m, 3.6 m at 22 m; with beacon ≈ 0.72 m at 22 m.** (Unit conversion is my inference; verify against the paper's Table.)
- Variable error (SD of signed offset), no beacon: 7.8 / 34.0 / 109.4 (in). There was no significant left/right bias, so veer direction is not predictable per person per trial.
- Background synthesis of pre-1990 studies: the average blind or blindfolded walker is **≈5.0 m off at 22 m**. Barlow et al. 2013, 9 real intersections: outside the crosswalk on **59.7%** of measurements with standard APS vs **26.1%** with beaconing APS. Measurements **≥6 ft (1.8 m) outside** fell from **48.5% to 16.5%**.
- Snow added about 20% more steps (42.4 vs 35.2 over 22 m) but did not increase veer.
- The reference crosswalk in the figure was **6 ft (1.8 m) wide**. The text says "26-ft", which appears to be a typo.
- The beacon started 4 s after walking began, the minimum US Walk interval.

**Werner, Islam, Nachiappan, Bafna, Movassagh, Jeon, "See You on the Other Side: A Crosswalk Navigation System with Multimodal Alert System…", Proc. HFES Annual Meeting 67(1):1894–1899 (Oct 2023)** — [VTechWorks record](https://vtechworks.lib.vt.edu/items/42176534-6e27-49e8-8e5a-36f47e4edf4d/full) (abstract only; SAGE returned 403)
- 12 **blindfolded** (not blind) participants, in-lab mock crosswalk. Conditions: none, auditory whistle, vibrotactile, combined.
- Combined auditory+vibrotactile significantly improved crossing success over baseline. The abstract gives no success-rate numbers.
- **83.3% (10/12) preferred vibrotactile**; 75% (9/12) found it most intuitive.

### Inferences
- Guth's numbers are for walkers who aligned carefully against a physical edge in a quiet lot. Real crossings, with worse initial alignment, are likely worse.
- Son & Weiland's 18° threshold with 5 s repeats was workable only because vision also detected "left the stripes". A heading-only 12–18° rule has no such backstop.

### Gaps
- Could not read the full HFES 2023 paper (403). Its success rates, cue timing and how "veer" was defined are unknown.

## 2. How much and how fast blind pedestrians veer

### Takeaway
Without external cues, a carefully aligned blind walker is typically **~0.8–1 m off after ~9–11 m and ~2–5 m off after ~22–25 m**. Most of this is random per-step direction noise of about **1.3° per step**, plus initial alignment error (SD about **2.2°**). Veer paths curve, so lateral error grows faster than linearly with distance. A 1.8–3 m wide crosswalk is usually exited partway across.

### Cited Findings
- Kallie, Schrater & Legge 2007 (J Exp Psych HPP 33:183–200) — [PMC2259118](https://pmc.ncbi.nlm.nih.gov/articles/PMC2259118):
  - At **9.14 m**, the mean absolute lateral offset was **0.82 m**. Per-participant means ranged from −0.67 m to +1.74 m signed and 0.45–1.74 m unsigned.
  - Model breakdown at 9.14 m: about **0.50 m** from random step-direction error, **0.18 m** from initial orientation, **0.13 m** from step bias.
  - Step-direction variability was **≈1.33°**. The paper is ambiguous about whether this is an SD or a variance. Initial-orientation mean was −1.15° with **SD 2.18°** after careful alignment.
  - Mean step length was **0.62 m** (SD ≈ 0.10 m), about 15 steps per 9 m. Shorter steps increased endpoint SD: 0.50 m with 0.61 m steps vs 0.42 m with 0.91 m steps.
  - The linear trajectory component tracked initial orientation (R²=.96). The quadratic (curving) component tracked stepping bias (R²=.91).
  - Blind and blindfolded walkers did not differ (p=.71). Explicit cues to the initial direction did **not** reduce veering.
  - Curvature-detection threshold averaged **≈24.5 m radius** (range 11.5–36.5 m). Walkers cannot feel gentle curves, so they will not self-correct.
  - Cited from Guth & LaDuke 1995 at **25 m**: absolute error **1.84–5.75 m**, variable error 1.97–3.70 m.
- Guth et al. 2017, no-beacon absolute error (see §1): ≈1.05 m at 11 m and ≈3.6 m at 22 m. The pre-1990 synthesis gives ≈5 m at 22 m — [PMC5753772](https://pmc.ncbi.nlm.nih.gov/articles/PMC5753772/)
- Stride length used for blind walkers in inertial odometry: **0.55 m (long cane), 0.62 m (dog guide), 0.74 m (sighted)**. These were fixed values regressed from the WeAllWalk dataset — [Ren, Elyasi, Manduchi 2021, Sensors 21:4033](https://pmc.ncbi.nlm.nih.gov/articles/PMC8230905/)

### Inferences
- **Equivalent mean angle:** 0.82 m at 9.14 m is about 5° average heading error, and 3.6 m at 22 m is about 9°. A user can leave a 1.8 m crosswalk (0.9 m half-width) while the *instantaneous* heading error is still under 12°. **A 12° threshold with a 1 s hold is structurally late.** This matches Strider's field feedback.
- If heading error grows roughly linearly along a curving path, then by the time it reaches 12° the walker has averaged about 6°. Over 10 m that is already **≈1 m of lateral offset**, before the 1 s hold and speech latency add about 1–1.5 m more of walking.
- At about 1.0–1.2 m/s, a 15 m crossing takes about 12–15 s, roughly 25–30 cane-user steps. Each extra second of cue latency costs about 1 m of forward travel. At 6° that is about 0.1 m of extra lateral drift per second, so the latency itself matters less than the threshold.
- Veer direction is not predictable per person (no significant constant error in Guth 2017), so cue logic must be symmetric.

### Gaps
- No reliable source found on veer *speed in time* (m/s lateral). It must be derived from distance and walking speed as above.
- Kallie's step-direction value (1.33°) has an ambiguous unit (SD vs variance).

## 3. Pedestrian dead reckoning with a phone in a trouser pocket

### Takeaway
Step counting is a solved problem (about 1% error even for cane users). Absolute heading from a pocketed phone is the hard part: the phone's yaw is not the walking direction, and gyro-only integration accumulates error. Over the short window of one crossing (≤30 s), **relative** heading change from the gyro, measured from a locked start heading, is the most reliable signal. An absolute magnetometer heading compared with a map bearing is less reliable.

### Cited Findings
- Ren et al. 2021 (iPhone 6s worn at self-chosen garment locations; WeAllWalk dataset) — [PMC8230905](https://pmc.ncbi.nlm.nih.gov/articles/PMC8230905/):
  - Step detection: a 2-layer LSTM with 6 hidden units on user acceleration plus rotation rate in a heading-agnostic frame. Step-count error for cane users was **0.91% undercount / 0.96% overcount**.
  - Heading came from phone azimuth, with drift modelled as a slowly varying bias. Blind walkers' veering, cane swings and re-orientation stops caused **false turn detections**, so they added a "straight-walking" detector.
  - Map-less path error for cane users: RMSE **3.46 m** at waypoints over long indoor routes. Map-assisted error: 2.73 m.
  - Models trained on sighted walkers did badly on blind walkers (RMSE 9.43 m). **Train and tune on blind gait.**
- PedHat (Yang, Li, Fawaz, arXiv 2410.06400, Oct 2024) — [arXiv HTML](https://arxiv.org/html/2410.06400v1):
  - Tested placements: hand, **trouser pocket**, swinging hand. Gyro-integration heading error is higher in the pocket because leg motion swings the phone, and it "suffers from uncontrollable cumulative errors over longer periods".
  - Their Orientation-Heading Alignment learns a phone-to-body rotation indexed by quantised roll/pitch. It is fused with **~1 Hz GPS course** via a complementary-filter-style weighted average. Heading error was **3.4× smaller** than gyro integration.
  - Absolute degree errors were not given in the text I read. IMU sampled at 50 Hz, magnetometer at 10 Hz. Magnetometer readings were "empirically range-constrained" to handle disturbances, with no numbers given.
- PedHat road-crossing prediction from 755 h of walking data from 60 people: precision **86.9%**, recall **93.6%**, alerts on average **0.35 s before** entering the road range — [arXiv](https://arxiv.org/html/2410.06400v1)
- CrossNavi (Tsinghua, 2014) used phone inertial sensors to track heading as veering until the user reached the far side, and reminded users to rectify heading — [PDF](https://tns.thss.tsinghua.edu.cn/sun/publications/2014.8.pdf) (search snippet only; the PDF could not be parsed, so its parameters are unverified).

### Inferences
- For Strider (iPhone in pocket):
  - Use CoreMotion `attitude` with the gyro-dominant reference frame (xArbitraryCorrectedZVertical, or similar without magnetometer) to get **relative yaw**.
  - Over 15–30 s, iPhone-class gyro bias drift is small. Typically well under 1° per 30 s after sensor fusion (unverified: no source fetched).
  - The larger error is the stride-to-stride yaw oscillation of a pocketed phone, about ±10–20° within a gait cycle (unverified magnitude). Strider's existing ~2-stride smoothing is right: average yaw per full stride (left+right step) to cancel it.
- The **phone-yaw vs walking-direction offset** in a pocket is roughly constant while the phone does not move in the pocket. A relative-change approach (lock at walk-off) cancels this offset. An absolute approach (compare with the mapped crosswalk bearing) needs that offset estimated, e.g. from GPS course or PCA of horizontal acceleration, which is noisy at walking speed.
- Lateral offset estimate: y = Σ L_step · sin(ψ_i − ψ_ref), with L ≈ 0.55–0.62 m for cane users. A 2° reference error over 15 m gives about 0.5 m of false offset, and 5° gives about 1.3 m. **The reference choice dominates lateral-offset accuracy.**
- Magnetometer near cars, steel poles and buried utilities can be off by tens of degrees (general knowledge; no source fetched in this pass, so unverified). Avoid it as the primary signal during the crossing.

### Gaps
- No fetched source quantified iPhone gyro drift over 15–30 s or pocket yaw oscillation amplitude. Measure both on the user's own phone with logged walks.
- No source gave achievable *lateral* offset accuracy specifically. The nearest are path RMSE numbers of several metres over long routes, which mix in turn and scale errors.

## 4. Lateral-offset vs heading-threshold cueing: thresholds, hold times, hysteresis

### Takeaway
Published systems use either a **heading threshold of 13–18°** with long repeat intervals (Son & Weiland) or a **lateral-deviation threshold of about 1 m** (Ziat et al. 2024, where 1 m and 2.5 m deviation limits worked best). Given the veer data, a lateral-offset trigger of about 0.6–1.0 m on a 1.8–3 m crosswalk is better justified than a 12° heading trigger.

### Cited Findings
- Ziat, Batjargal, Hojatmadani, Xiao, "Determining the Minimal Deviation Limit for Haptic Feedback in Veering Correction during Blindfolded Walking", IEEE HAPTICS 2024: deviations from a straight line triggered haptic feedback, and the **1 m and 2.5 m** deviation limits were most effective — [Bentley experts page](https://experts.bentley.edu/en/publications/determining-the-minimal-deviation-limit-for-haptic-feedback-in-ve-5/) (abstract/snippet only; blindfolded sighted participants; protocol details unverified)
- Son & Weiland: alignment tolerance **±13°**; veer **>18°** or off-stripes; repeat every **5 s**; about **4 s** minimum between cues; **1.5 s** cue latency — [Frontiers](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)
- A crosswalk reference width of **1.8 m (6 ft)** was used as the "inside the crosswalk" criterion in Guth 2017, and **≥1.8 m outside** was the "far outside" metric in Barlow 2013 — [PMC5753772](https://pmc.ncbi.nlm.nih.gov/articles/PMC5753772/)

### Inferences (proposed parameters for Strider, not from a single source)
- **Trigger:** estimated lateral offset |y| ≥ **0.75 m**, measured from the walk-off line. Optionally add an early trigger when the heading error, averaged over the last 2 strides, is ≥ 8° *and* growing.
- **Hold:** about 1 stride (≈1 s), or none if |y| > 1.2 m. Lateral offset is already an integral, so it is naturally smoothed and needs much less hold than an instantaneous heading.
- **Hysteresis:** clear the cue state when |y| < 0.4 m **or** when the heading has turned back toward the line by ≥ 5°. The second condition matters because once the walker corrects, y shrinks slowly.
- **Repeat:** at most once every 3–4 s while uncorrected, matching Son & Weiland's 4–5 s.
- **Disarm:** at about the mapped crosswalk length plus 2 m, or when walking stops after crossing, so cues don't fire on the far sidewalk.
- **Partial reset after a correction cue:** keep the integrated y. Do not re-lock the reference to the corrected heading, or the existing offset is forgotten.
- A heading-only rule cannot tell a walker who veered and already partly corrected from one who is still diverging. Lateral offset plus heading sign distinguishes them, and the cue can say "veering left" vs "drift right to return".

### Gaps
- No published study found that compares heading-threshold and lateral-offset cueing head-to-head with blind users.
- No found source states an acceptable cue-latency number for crossings beyond Son & Weiland's 1.5 s pipeline.

## 5. Reference direction: locked initial heading vs mapped crosswalk bearing

### Takeaway
Initial alignment is often wrong: 12 of 20 trials in Son & Weiland, and 52–77% correct alignment in the TRB raised-bar study. But the phone cannot reliably tell the walking direction from the crosswalk bearing to better than several degrees without vision. Best practice: **lock relative heading at walk-off** for veer tracking, and use the mapped bearing only for a coarse pre-crossing alignment check with a wide tolerance.

### Cited Findings
- Initial alignment errors: wrong in 5, 4 and 3 trials for three blind users even with a vision system and experimenter guidance to the tactile plate — [Son & Weiland](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)
- Initial-orientation SD was **2.18°** even with careful alignment against a physical edge — [Kallie et al. 2007](https://pmc.ncbi.nlm.nih.gov/articles/PMC2259118)
- In a TRB 2017 study, a 24-in raised-bar alignment surface beside the detectable warning gave **77.3%** correct alignment vs **52.1%** without — [TRID 1438121](https://trid.trb.org/View/1438121) (abstract via search snippet)
- A practitioner guide says the detectable warning surface is *not* a reliable alignment cue, and recommends tactile direction indicators instead — [TSBVI TWSI terminology slides](https://www.tsbvi.edu/wp-content/uploads/assets/documents/statewide-resources/40787_thurs1230_domes-bars-trapezoids_01_twsi-terminology_scott_myers.pdf) (snippet only)
- Crosswatch (Coughlan/Smith-Kettlewell) argued that crosswalk alignment needs localization about an order of magnitude finer than urban GPS (≈10 m). It used camera vision plus IMU for this, not GPS/compass alone — [PMC4293520 / search snippet](https://pmc.ncbi.nlm.nih.gov/articles/PMC4293520) (degree accuracy not obtained)
- MUTCD guidance suggests beaconing APS for crosswalks longer than 70 ft, skewed crosswalks and irregular geometry — [PMC5753772](https://pmc.ncbi.nlm.nih.gov/articles/PMC5753772/)

### Inferences
- **Hybrid reference (recommended):**
  1. At the stop near the curb, compute the walk-off heading in an absolute frame (magnetometer-referenced, best effort).
  2. If |walk-off heading − mapped crosswalk bearing| > about **20°**, say "check alignment" or "crossing is to your left/right" *before or at step 1–2*. The tolerance is wide because compass error plus pocket offset is probably about 10°+ (unverified).
  3. Otherwise trust the user's O&M alignment (traffic sounds, curb, APS) and lock the relative heading for veer tracking.
  - Using the map bearing as the veer reference directly would turn every compass or pocket-offset error into a steady false lateral drift (about 0.26 m per 3 m walked at 5°).
- Valhalla's crosswalk bearing comes from the OSM way geometry. Crosswalk ways in OSM are often drawn approximately (unverified), which is another reason to keep the tolerance wide.
- Locking should use the average yaw over strides 2–3 after walk-off, not the first step: the first step often includes a turn-in and different gait. Strider already waits for walk-off after a 1.5 s stand. A shorter stand (about 1 s) may suffice, since standing still at a curb is typical.

### Gaps
- No source quantified the error between OSM/Valhalla crosswalk bearings and the true crosswalk direction.
- No source quantified iPhone pocket compass heading error at intersections near vehicles.

## 6. GPS: accuracy and deciding "you are at the crossing"

### Takeaway
Phone GPS in urban canyons is about 5–20 m (≈10 m typical), so a 30 m distance trigger gives early and jittery "Crossing ahead" announcements. Better: announce with distance measured along the route, only when GPS accuracy is good enough, and gate the final "at crossing" cue on a **stop event** near the predicted curb plus the route-progress estimate.

### Cited Findings
- Fully blocked or poor GPS gave about **7.3 m** accuracy, occasionally up to **20 m**, in pedestrian traces. GPS lag of about **2 s** and severe drift produced 23 false alarms. PedHat goes idle beyond **10 m** from a road — [PedHat arXiv](https://arxiv.org/html/2410.06400v1)
- Urban GPS is limited to about **10 m**, an order of magnitude too coarse for crosswalk alignment — [Crosswatch, PMC4293520](https://pmc.ncbi.nlm.nih.gov/articles/PMC4293520)
- Dual-frequency (L1+L5) smartphone measurements with 3D-mapping-aided GNSS in Hong Kong urban canyons reached about **10 m average** accuracy. L5 helps mitigate multipath — [Ng et al. 2021, PolyU](https://www.polyu.edu.hk/aae/ipn-lab/us/publications/Fullpaper/Urban%20Positioning_3D%20Mapping%20Aided%20GNSS%20using%20Dual-Frequency%20Pseudorange%20Measurements%20from%20Smartphones.pdf) (search snippet)
- Smartphone PPP and RTK reach decimetres only in static, open-sky conditions. Urban RTK fails in canyons and under overpasses — [PMC6679541](https://pmc.ncbi.nlm.nih.gov/articles/PMC6679541); [PMC8577807](https://pmc.ncbi.nlm.nih.gov/articles/PMC8577807) (search snippets)
- A 2026 preprint found environment, more than device, drives smartphone GNSS error. Samsung pedestrians outdoors had median *self-reported* accuracy < 5 m, which is not ground-truth error — [arXiv 2603.26706](https://arxiv.org/html/2603.26706v1) (preprint; unverified)

### Inferences (proposed)
- **Two-stage announcement:**
  - (a) "Crossing in about N steps" when the route-progress distance to the crossing node is ≤ **25 m** *and* `horizontalAccuracy` ≤ 15 m. Otherwise fall back to "Crossing coming up" with no number.
  - (b) "At the crossing" only when **the user stops** (step cadence → 0 for ≥ 1 s) **and** the route-progress distance is ≤ max(10 m, 1.5 × horizontalAccuracy). The user stopping at the curb is the strongest non-vision cue that they are at the edge. Blind travelers stop at the curb by O&M practice (general O&M knowledge; no source fetched).
- **Map-match** the position along the route polyline instead of using raw Euclidean distance to the crossing node. Lateral GPS error then does not shorten the distance. Advance the along-route position between fixes with step count × 0.55–0.62 m, a pedometer-aided dead-reckoning update. This also removes the about 2 s GPS lag.
- If GPS course-over-ground is used, use it only when speed is above about 0.8 m/s and accuracy is good. Course is very noisy at walking speed in canyons (PedHat saw GPS bearing degrade in some walking patterns).
- RTK/PPP is not available through iOS Core Location. Apple's fused location does not expose raw dual-frequency processing to apps (general platform knowledge; unverified here). Don't plan on sub-metre GNSS.

### Gaps
- No found study on announcement-distance preferences for blind users at crossings.
- No ground-truth measurement of iPhone horizontalAccuracy vs true error downtown was found in this pass.

## 7. Cue design: verbal vs tones vs haptic; corrective vs continuous

### Takeaway
Evidence is thin but consistent:
- Verbal left/right cues risk left/right confusion and have about 1.5 s latency.
- Vibrotactile cues are preferred by most users in crossing studies (83% in a 12-person blindfolded study) and survive traffic noise.
- Auditory beacons, continuous and far-end, dramatically reduce veer (outside the crosswalk 59.7% → 26.1% at real intersections).

Corrective-only cues, plus an optional continuous "on course" tone or beacon, fit the evidence.

### Cited Findings
- Beaconing (continuous far-end 1 Hz 880 Hz tone) cut absolute error at 22 m from about 3.6 m to about 0.7 m (unit inference in §1) — [Guth et al. 2017](https://pmc.ncbi.nlm.nih.gov/articles/PMC5753772/). At 9 real intersections, the share of measurements outside the crosswalk fell from 59.7% to 26.1% (Barlow et al. 2013, cited there).
- 10/12 participants preferred vibrotactile and 9/12 found it most intuitive. Combined audio+vibration significantly improved crossing success — [Werner et al. 2023](https://vtechworks.lib.vt.edu/items/42176534-6e27-49e8-8e5a-36f47e4edf4d/full) (blindfolded sighted participants)
- Bharadwaj, Shaw & Goldreich 2019, 12 blind participants: in silence, participants were somewhat slower with a tactile belt than with auditory turn commands. With simulated street noise the difference diminished — [Frontiers Hum Neurosci 2019, PMC6930908](https://pmc.ncbi.nlm.nih.gov/articles/PMC6930908) (search snippet)
- Haptic deviation cues at 1 m / 2.5 m reduced veering — [Ziat et al. 2024](https://experts.bentley.edu/en/publications/determining-the-minimal-deviation-limit-for-haptic-feedback-in-ve-5/) (abstract)
- One participant turned the wrong way on "veer left", and the authors recommend adding vibrotactile cues for noisy streets — [Son & Weiland](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)
- MAPS (Minnesota): an O&M specialist had to cue only a few participants who veered out of the crosswalk when using a smartphone APS app — [CTS 12-25](https://cts-d10resmod-prd.oit.umn.edu/pdf/cts-12-25.pdf) (snippet only)
- Prior work includes a 2013 "Walking Straight" smartphone app (ICAD 2013) that sonified veering — [ICAD 2013 Panëels et al.](https://elektronicy.p.lodz.pl/projekty_i23/icad2013/paper/03_S1-2_Paneels.pdf) (not read in full)

### Inferences (proposed for Strider)
- The phone is in a trouser pocket, and pocket vibration is felt poorly while walking (unverified). Use **short spatialized or stereo earcons** on the matching side if the user wears headphones or bone conduction. Otherwise use short words ("left", "right") rather than "Veering left". Shorter speech means lower latency, and naming the *correction direction* vs the *veer direction* must be unambiguous. Pick one convention and train it.
- Corrective-only cues by default. Speech on a curb-to-curb crossing should be minimal, because traffic sound is the user's primary safety information. Offer an optional quiet "on-track" tick as a virtual beacon, given beacons' strong evidence.
- If a watch is available later, wrist haptics are a better tactile channel than a pocketed phone.

### Gaps
- I found no published O&M-specialist survey on what blind travelers want from apps *during* crossings. The NCHRP/APS literature focuses on infrastructure.
- I found no head-to-head study of tones vs speech vs haptics for veer correction with blind users in real traffic.
